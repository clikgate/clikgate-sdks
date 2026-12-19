package com.clikgate.spring;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.clikgate.Clikgate;
import com.clikgate.messages.ContactFunction;
import com.clikgate.messages.EmailMessage;
import com.clikgate.messages.Message;
import com.clikgate.messages.MessagesRoute;
import com.clikgate.messages.SendFunction;
import com.clikgate.messages.SendOutcome;
import com.clikgate.messages.SmsMessage;
import com.clikgate.messages.ValuesFunction;
import com.clikgate.model.WebhookEvent;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.test.context.FilteredClassLoader;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.test.context.runner.WebApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ClikgateMessagesAutoConfigurationTest {
  private static final String SECRET = "whsec_spring";

  /** Clikgate's side: every call it got, and one answer to the first poll. */
  private final List<String> calls = new CopyOnWriteArrayList<>();
  private final AtomicInteger polls = new AtomicInteger();
  private final CountDownLatch closed = new CountDownLatch(1);
  private volatile String offered = "{\"requests\":[]}";
  private HttpServer api;

  @BeforeEach
  void clikgate() throws IOException {
    api = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    api.setExecutor(
        Executors.newCachedThreadPool(
            r -> {
              Thread t = new Thread(r, "fake-clikgate");
              t.setDaemon(true);
              return t;
            }));
    api.createContext(
        "/",
        exchange -> {
          String path = exchange.getRequestURI().getPath();
          calls.add(path + " " + new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
          String answer = "{}";
          if (path.endsWith("/lease")) {
            if (polls.getAndIncrement() > 0) {
              try {
                closed.await();
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
              exchange.close();
              return;
            }
            answer = offered;
          }
          byte[] bytes = answer.getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().set("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, bytes.length);
          exchange.getResponseBody().write(bytes);
          exchange.close();
        });
    api.start();
  }

  @AfterEach
  void stop() {
    closed.countDown();
    api.stop(0);
  }

  private String[] base() {
    return new String[] {"clikgate.api-key=cg_test_spring000", "clikgate.private-mode=false", "clikgate.max-retries=0", "clikgate.base-url=http://127.0.0.1:" + api.getAddress().getPort()};
  }

  private ApplicationContextRunner app() {
    return new ApplicationContextRunner().withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class)).withPropertyValues(base());
  }

  private String call(String part) {
    return calls.stream().filter(c -> c.contains(part)).findFirst().orElse(null);
  }

  private void until(String part) throws InterruptedException {
    long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
    while (call(part) == null) {
      assertThat(System.nanoTime()).as("%s in %s", part, calls).isLessThan(end);
      Thread.sleep(5);
    }
  }

  private static String request(String id, String channel, String content) {
    return "{\"id\":\"" + id + "\",\"lease_id\":\"lease_1\",\"protocol\":1,\"livemode\":false,\"channel\":\"" + channel + "\",\"customer_id\":\"user_1\",\"expires_at\":\"2099-01-01T00:00:00Z\","
        + "\"variable_style\":\"{{ }}\",\"variables\":[{\"name\":\"first_name\",\"source\":\"server\",\"kind\":\"text\",\"fallback\":\"there\"},"
        + "{\"name\":\"unsubscribe_url\",\"source\":\"clikgate\",\"kind\":\"link\",\"value\":\"https://shop.example/u/1\"}],\"" + channel + "\":" + content + "}";
  }

  private static final String EMAIL = "{\"subject\":\"Héllo {{first_name}}\",\"from_name\":\"Shop\",\"html\":\"<p>Hi {{first_name}}</p>\",\"text\":\"Hi {{first_name}}\"}";

  @Configuration
  static class Functions {
    static final List<String> SENT = new CopyOnWriteArrayList<>();

    @Bean
    ValuesFunction values() {
      return request -> Map.of("first_name", "Ada");
    }

    @Bean
    ContactFunction contact() {
      return request -> "ada@shop.example";
    }

    @Bean
    SendFunction<EmailMessage> email(Clikgate clikgate) { // the client can be injected
      return message -> {
        SENT.add(message.getContactText() + " " + message.getEmail().getText());
        Thread.sleep(300);
        return null;
      };
    }
  }

  @Test
  void theFunctionsAreBeansAndTheContextConnects() {
    Functions.SENT.clear();
    offered = "{\"requests\":[{\"lease_id\":\"lease_1\",\"request\":" + request("srq_1", "email", EMAIL) + "}]}";
    app()
        .withUserConfiguration(Functions.class)
        .withPropertyValues("clikgate.messages.variables.first_name=The customer's first name", "clikgate.messages.variables.orderTotal=The total", "clikgate.messages.variable-style=% %", "clikgate.messages.concurrency=3")
        .run(
            ctx -> {
              until("/start");
              ctx.close(); // the email in hand is sent and answered first
              assertThat(Functions.SENT).containsExactly("ada@shop.example Hi Ada");
              assertThat(call("/srq_1/result")).contains("\"status\":\"accepted\"");
            });
    assertThat(call("/server"))
        .contains("\"channels\":[\"email\"]")
        .contains("\"variable_style\":\"% %\"")
        .contains("{\"name\":\"first_name\",\"description\":\"The customer's first name\"}")
        .contains("\"name\":\"orderTotal\"");
    assertThat(call("/lease")).contains("\"max_requests\":3");
  }

  @Test
  void theContextConnectsWithLazyBeansToo() {
    app()
        .withUserConfiguration(Functions.class)
        .withInitializer(ctx -> ctx.addBeanFactoryPostProcessor(new org.springframework.boot.LazyInitializationBeanFactoryPostProcessor()))
        .run(ctx -> until("/lease"));
  }

  @Configuration
  static class OneForAll {
    @Bean
    SendFunction<Message> all() {
      return message -> SendOutcome.accepted();
    }
  }

  @Test
  void oneFunctionCanSendEveryChannel() {
    app().withUserConfiguration(OneForAll.class).run(ctx -> until("/server"));
    assertThat(call("/server")).contains("\"channels\":[\"email\",\"sms\",\"push\"]");
  }

  @Configuration
  static class Sms {
    @Bean
    SendFunction<SmsMessage> sms() {
      return message -> null;
    }
  }

  @Test
  void itConnectsOnlyWhenItShould() {
    app().run(ctx -> assertThat(ctx).hasNotFailed()); // nothing to send with
    app().withUserConfiguration(Sms.class).withPropertyValues("clikgate.messages.connect=false").run(ctx -> assertThat(ctx).hasNotFailed());
    app().withUserConfiguration(Sms.class).withPropertyValues("clikgate.messages.path=/clikgate/messages").run(ctx -> assertThat(ctx).hasNotFailed());
    assertThat(calls).isEmpty();
    app().withPropertyValues("clikgate.messages.connect=true").run(ctx -> assertThat(ctx).hasFailed().getFailure().rootCause().hasMessageContaining("Nothing to send with"));
    app().withUserConfiguration(Sms.class).withPropertyValues("clikgate.messages.connect=true", "clikgate.messages.path=/clikgate/messages").run(ctx -> until("/lease"));
  }

  @Test
  void optionsThatMakeNoSenseStopTheStart() {
    app().withPropertyValues("clikgate.messages.variable-style=<>").run(ctx -> assertThat(ctx).hasFailed());
    app().withPropertyValues("clikgate.messages.concurrency=21").run(ctx -> assertThat(ctx).hasFailed());
  }

  @Configuration
  static class Mail {
    @Bean
    JavaMailSender mailSender(org.springframework.core.env.Environment env) {
      JavaMailSenderImpl out = new JavaMailSenderImpl();
      out.setHost("127.0.0.1");
      out.setPort(env.getRequiredProperty("smtp.port", Integer.class));
      out.getJavaMailProperties().setProperty("mail.smtp.timeout", "5000");
      if (env.containsProperty("smtp.user")) {
        out.setUsername(env.getProperty("smtp.user"));
        out.setPassword("x");
        out.getJavaMailProperties().setProperty("mail.smtp.auth", "true");
      }
      return out;
    }

    @Bean
    ContactFunction contact() {
      return request -> "ada@shop.example";
    }

    @Bean
    ValuesFunction values() {
      return request -> Map.of("first_name", "Ada");
    }
  }

  private static Map<String, Object> event(String request) throws IOException {
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("type", "send_request.created");
    out.put("data", Map.of("object", com.clikgate.internal.Json.parse(request)));
    return out;
  }

  /** The answer without its {@code attempt_id}, which every one has. */
  private static String said(MessagesRoute.Response answer) {
    assertThat(answer.getBody()).matches("\\{.*,\"attempt_id\":\"[0-9a-f]{32}\"\\}");
    return answer.getBody().replaceFirst(",\"attempt_id\":\"[0-9a-f]{32}\"", "");
  }

  private ApplicationContextRunner mail(int port, String... more) {
    return app().withUserConfiguration(Mail.class).withPropertyValues("smtp.port=" + port, "clikgate.messages.mail.from=hello@shop.example", "clikgate.messages.mail.from-name=The shop", "clikgate.messages.connect=false").withPropertyValues(more);
  }

  @Test
  void aFlowsEmailGoesOutWithTheJavaMailSender() throws Exception {
    try (FakeSmtpServer smtp = new FakeSmtpServer()) {
      mail(smtp.port())
          .run(
              ctx -> {
                MessagesRoute.Response answer = ctx.getBean(Clikgate.class).messages().handleEvent(new WebhookEvent(event(request("srq_1", "email", EMAIL))));
                assertThat(said(answer)).isEqualTo("{\"status\":\"accepted\"}");
                assertThat(smtp.commands).anyMatch(c -> c.startsWith("MAIL FROM:<hello@shop.example>")).anyMatch(c -> c.startsWith("RCPT TO:<ada@shop.example>"));
                assertThat(smtp.emails).hasSize(1);
                assertThat(smtp.emails.get(0))
                    .contains("From: Shop <hello@shop.example>")
                    .contains("To: ada@shop.example")
                    .contains("Subject: =?UTF-8?Q?H=C3=A9llo_Ada?=")
                    .contains("Message-ID: <srq_1@shop.example>")
                    .contains("List-Unsubscribe: <https://shop.example/u/1>")
                    .contains("multipart/alternative")
                    .contains("<p>Hi Ada</p>")
                    .contains("\nHi Ada\n");
                assertThat(smtp.emails.get(0).indexOf("text/plain")).isLessThan(smtp.emails.get(0).indexOf("text/html"));

                String own = request("srq_2", "email", "{\"subject\":\"Hi\",\"html\":\"<p>Only HTML</p>\",\"text\":null}");
                ctx.getBean(Clikgate.class).messages().handleEvent(new WebhookEvent(event(own)));
                assertThat(smtp.emails.get(1)).contains("From: The shop <hello@shop.example>").contains("Content-Type: text/html; charset=UTF-8").doesNotContain("multipart");

                String template = request("srq_3", "email", "{\"subject\":\"Hi\",\"provider_template_id\":\"tpl_1\",\"template_data\":{}}");
                assertThat(said(ctx.getBean(Clikgate.class).messages().handleEvent(new WebhookEvent(event(template))))).isEqualTo("{\"status\":\"failed\",\"code\":\"not_configured\"}");
              });
    }
  }

  private String sent(int port, String... more) {
    String[] out = new String[1];
    mail(port, more)
        .run(ctx -> out[0] = said(ctx.getBean(Clikgate.class).messages().handleEvent(new WebhookEvent(event(request("srq_1", "email", EMAIL))))));
    return out[0];
  }

  @Test
  void onlyAnEmailThatCertainlyWasNotTakenIsTriedAgain() throws Exception {
    String again = "{\"status\":\"retry\",\"code\":\"provider_unavailable\"}";
    String refused = "{\"status\":\"failed\",\"code\":\"provider_rejected\"}";
    String unknown = "{\"status\":\"failed\",\"code\":\"internal\"}";
    Object[][] cases = {
      {"MAIL", "451 try later", again}, {"MAIL", "550 no", refused}, {"MAIL", "530 5.7.0 sign in first", "{\"status\":\"failed\",\"code\":\"not_configured\"}"}, {"RCPT", "450 busy", again}, {"RCPT", "550 nobody here", refused}, {"DATA", "421 closing", again}, {"DATA", "554 no", refused},
      {".", "451 try later", again}, {".", "552 too big", refused}, {".", "drop", unknown}, {"RCPT", "drop", unknown}, {"QUIT", "drop", "{\"status\":\"accepted\"}"}, {"QUIT", "451 what", "{\"status\":\"accepted\"}"}
    };
    for (Object[] item : cases) {
      try (FakeSmtpServer smtp = new FakeSmtpServer()) {
        smtp.answers.put((String) item[0], (String) item[1]);
        assertThat(sent(smtp.port())).as("%s at %s", item[1], item[0]).isEqualTo(item[2]);
      }
    }
    int nobody;
    try (FakeSmtpServer smtp = new FakeSmtpServer()) {
      nobody = smtp.port();
    }
    assertThat(sent(nobody)).as("no connection").isEqualTo(again);
    try (FakeSmtpServer smtp = new FakeSmtpServer()) {
      smtp.answers.put("AUTH", "535 5.7.8 no");
      assertThat(sent(smtp.port(), "smtp.user=shop")).isEqualTo("{\"status\":\"failed\",\"code\":\"not_configured\"}");
      smtp.answers.put("AUTH", "454 4.7.0 Temporary authentication failure");
      assertThat(sent(smtp.port(), "smtp.user=shop")).isEqualTo(again);
      assertThat(smtp.emails).isEmpty();
    }
  }

  @Test
  void aSendFunctionOfYourOwnComesBeforeTheMailSender() {
    Functions.SENT.clear();
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(base())
        .withUserConfiguration(Functions.class)
        .withBean(JavaMailSender.class, JavaMailSenderImpl::new)
        .withPropertyValues("clikgate.messages.mail.from=hello@shop.example", "clikgate.messages.connect=false")
        .run(ctx -> ctx.getBean(Clikgate.class).messages().handleEvent(new WebhookEvent(event(request("srq_1", "email", EMAIL)))));
    assertThat(Functions.SENT).hasSize(1);
  }

  @Test
  void aMailSenderThatIsNotThereOrAnAddressThatIsNoneStopsTheStart() {
    app().withPropertyValues("clikgate.messages.mail.from=hello@shop.example").run(ctx -> assertThat(ctx).hasFailed().getFailure().rootCause().hasMessageContaining("there is no JavaMailSender"));
    app()
        .withClassLoader(new FilteredClassLoader("org.springframework.mail", "jakarta.mail"))
        .withPropertyValues("clikgate.messages.mail.from=hello@shop.example")
        .run(ctx -> assertThat(ctx).hasFailed().getFailure().rootCause().hasMessageContaining("there is no JavaMailSender"));
    app().withClassLoader(new FilteredClassLoader("org.springframework.mail", "jakarta.mail")).run(ctx -> assertThat(ctx).hasNotFailed().doesNotHaveBean(ClikgateMailSender.class));
    for (String wrong : List.of("hello", "Shop <hello@shop.example>", "a@shop.example, b@shop.example")) {
      mail(25, "clikgate.messages.mail.from=" + wrong).run(ctx -> assertThat(ctx).hasFailed().getFailure().rootCause().hasMessageContaining("must be an email address"));
    }
  }

  private static String signature(String body) throws Exception {
    long at = System.currentTimeMillis() / 1000;
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    return "t=" + at + ",v1=" + HexFormat.of().formatHex(mac.doFinal((at + "." + body).getBytes(StandardCharsets.UTF_8)));
  }

  @Test
  void theRouteAtItsPath() {
    new WebApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(base())
        .withUserConfiguration(Sms.class)
        .withPropertyValues("clikgate.messages.path=/clikgate/messages", "clikgate.messages.webhook-secret=whsec_old," + SECRET)
        .run(
            ctx -> {
              MockMvc mvc = MockMvcBuilders.standaloneSetup(ctx.getBean(ClikgateMessagesController.class)).addPlaceholderValue("clikgate.messages.path", "/clikgate/messages").build();
              String body = "{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"send_request.created\",\"livemode\":false,\"data\":{\"object\":" + request("srq_1", "sms", "{\"text\":\"Hi\"}") + "}}";
              mvc.perform(post("/clikgate/messages").content(body).header("Clikgate-Signature", signature(body))).andExpect(status().isOk()).andExpect(content().string(org.hamcrest.Matchers.matchesPattern("\\{\"status\":\"accepted\",\"attempt_id\":\"[0-9a-f]{32}\"\\}")));
              mvc.perform(post("/clikgate/messages").content(body).header("Clikgate-Signature", signature(body + " "))).andExpect(status().isUnauthorized());
              List<String> paths = new ArrayList<>(calls);
              assertThat(paths).noneMatch(c -> c.contains("/lease")).anyMatch(c -> c.contains("/srq_1/start"));
            });
  }
}
