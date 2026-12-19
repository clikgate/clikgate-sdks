package com.clikgate.messages;

import static com.clikgate.messages.Wire.json;
import static com.clikgate.messages.Wire.map;
import static com.clikgate.messages.Wire.maps;
import static com.clikgate.messages.Wire.repeat;
import static com.clikgate.messages.Wire.sms;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.Clikgate;
import com.clikgate.exception.ClikgateException;
import com.clikgate.exception.ConfigurationException;
import com.clikgate.http.Clock;
import com.clikgate.http.RequestOptions;
import com.clikgate.internal.Json;
import com.clikgate.messages.FakeMessagesServer.Answer;
import com.clikgate.model.WebhookEvent;
import com.clikgate.signing.ApprovalAnswer;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;

/**
 * {@code clikgate.messages()} next to the conformance suite: the connection's pace and its places, closing, late
 * answers, the route, the text rules through the client, and that nothing personal shows anywhere.
 */
class MessagesTest {
  private static final String SECRET = "whsec_unit";
  private static final String[] PERSONAL = {"user_8841", "ada@shop.example", "Ada", "lease_1", "secret detail"};

  private static Clikgate client(FakeMessagesServer server, Wire.Lines lines, Consumer<Clikgate.Builder> more) {
    Clikgate.Builder builder = Clikgate.builder().apiKey(Wire.API_KEY).baseUrl(server.baseUrl()).noProxy().logger(lines).shutdownHooks(false).signing(s -> s.env(Collections.<String, String>emptyMap()));
    more.accept(builder);
    return builder.build();
  }

  private static Clikgate client(FakeMessagesServer server) {
    return client(server, new Wire.Lines(), b -> {});
  }

  private static void until(BooleanSupplier what) throws InterruptedException {
    until(what, 10_000);
  }

  private static void until(BooleanSupplier what, long millis) throws InterruptedException {
    long end = System.nanoTime() + millis * 1_000_000;
    while (!what.getAsBoolean()) {
      if (System.nanoTime() > end) throw new AssertionError("not in time");
      Thread.sleep(5);
    }
  }

  private static MessagesRoute.Response handle(Clikgate clikgate, Map<String, Object> request) {
    return clikgate.messages().handleEvent(new WebhookEvent(Wire.event(request)));
  }

  /** The JSON of an answer, without the {@code attempt_id} that every one about a message has. */
  private static Map<String, Object> body(MessagesRoute.Response response) {
    try {
      Map<String, Object> out = map(Json.parse(response.getBody()));
      Object attempt = out.remove("attempt_id");
      assertEquals(out.containsKey("status"), attempt != null && ((String) attempt).matches("[0-9a-f]{32}"), response.getBody());
      return out;
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  @Test
  void aSlowProviderHoldsUpItsOwnMessageOnly() throws Exception {
    CountDownLatch release = new CountDownLatch(1);
    CountDownLatch both = new CountDownLatch(2);
    try (FakeMessagesServer server = FakeMessagesServer.of(Answer.ok(Wire.leased("srq_a", "srq_b")), Answer.ok(Wire.leased("srq_c")));
        Clikgate clikgate = client(server, new Wire.Lines(), b -> b.messages(m -> m.concurrency(3)))) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                if (!message.getId().equals("srq_c")) {
                  both.countDown();
                  release.await();
                }
                return null;
              });
      clikgate.messages().connect();
      clikgate.messages().connect();
      until(() -> server.of("/srq_c/result").size() == 1);
      assertTrue(both.await(5, TimeUnit.SECONDS), "the first two are still being sent");
      List<Map<String, Object>> polls = server.of("/send-requests/lease");
      assertEquals(Arrays.asList(3, 1), Arrays.asList(((Number) polls.get(0).get("max_requests")).intValue(), ((Number) polls.get(1).get("max_requests")).intValue()));
      assertEquals(0, server.of("/srq_a/result").size());
      release.countDown();
      until(() -> server.of("/result").size() == 3);
      assertEquals(1, server.of("/server").size(), "connect() twice is one connection");
      assertTrue(clikgate.close(Duration.ofSeconds(2)));
    }
  }

  @Test
  void withEveryPlaceTakenNothingIsAskedFor() throws Exception {
    CountDownLatch done = new CountDownLatch(1);
    try (FakeMessagesServer server = FakeMessagesServer.offering("srq_a");
        Clikgate clikgate = client(server, new Wire.Lines(), b -> b.messages(m -> m.concurrency(1)))) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                done.await();
                return null;
              });
      clikgate.messages().connect();
      until(() -> server.of("/start").size() == 1);
      Thread.sleep(150);
      assertEquals(1, server.polls());
      done.countDown();
      until(() -> server.polls() == 2);
    }
  }

  @Test
  void anEmptyAnswerThatComesAtOnceIsNotABusyLoop() throws Exception {
    try (FakeMessagesServer server = new FakeMessagesServer(poll -> Answer.ok(Wire.leased()));
        Clikgate clikgate = client(server)) {
      clikgate.messages().onSend(MessageChannel.SMS, message -> null);
      clikgate.messages().connect();
      until(() -> server.polls() == 1);
      Thread.sleep(400);
      assertEquals(1, server.polls());
    }
  }

  @Test
  void answersThatCannotBeUsedAreFailedPolls() throws Exception {
    Wire.Lines lines = new Wire.Lines();
    try (FakeMessagesServer server =
            FakeMessagesServer.of(
                new Answer(200, "not json"),
                new Answer(200, "{\"requests\":[],\"x\":\"" + repeat("x", 8_388_608) + "\"}"),
                new Answer(200, "{\"requests\":[{\"lease_id\":\"lease_1\",\"request\":{\"id\":\"\\ud800\"}}]}"));
        Clikgate clikgate = client(server, lines, b -> {})) {
      clikgate.messages().onSend(MessageChannel.SMS, message -> null);
      clikgate.messages().connect();
      until(() -> server.polls() == 4, 15_000);
      assertEquals(Collections.singletonList("messages_connection_failed"), lines.codes());
      assertEquals(1, server.of("/server").size());
    }
  }

  @Test
  void entriesWithoutALeaseIdArePassedOver() throws Exception {
    List<Object> entries =
        Arrays.asList(
            null, 5, json("request", sms("srq_x")), json("lease_id", 7, "request", sms("srq_y")), json("lease_id", "l", "request", sms("srq_a")), json("lease_id", "l", "request", sms("srq_b")),
            json("lease_id", "l", "request", sms("srq_c")));
    List<String> sent = Collections.synchronizedList(new ArrayList<String>());
    try (FakeMessagesServer server = FakeMessagesServer.of(Answer.ok(json("requests", entries)));
        Clikgate clikgate = client(server, new Wire.Lines(), b -> b.messages(m -> m.concurrency(2)))) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                sent.add(message.getId());
                return null;
              });
      clikgate.messages().connect();
      until(() -> server.of("/result").size() == 2);
      Thread.sleep(50);
      Collections.sort(sent);
      assertEquals(Arrays.asList("srq_a", "srq_b"), sent, "no more are handled than were asked for");
    }
  }

  @Test
  void aRefusedKeyIsSaidOnce() throws Exception {
    for (String[] one : new String[][] {{"insufficient_scope", "messages_connection_refused"}, {"flows_sending_off", "messages_sending_off"}}) {
      Wire.Lines lines = new Wire.Lines();
      try (FakeMessagesServer server = new FakeMessagesServer(poll -> Answer.error(403, one[0]));
          Clikgate clikgate = client(server, lines, b -> {})) {
        clikgate.messages().onSend(MessageChannel.SMS, message -> null);
        clikgate.messages().connect();
        until(() -> !lines.codes().isEmpty());
        Thread.sleep(150);
        assertEquals(Collections.singletonList(one[1]), lines.codes());
        assertEquals(1, server.polls(), "asked again after a minute only");
      }
    }
  }

  @Test
  void aDeclareThatIsRefusedDoesNotStopTheMessages() throws Exception {
    Wire.Lines lines = new Wire.Lines();
    try (FakeMessagesServer server = FakeMessagesServer.offering("srq_a")) {
      server.other = (path, body) -> path.endsWith("/server") ? Answer.error(422, "invalid_variables") : null;
      try (Clikgate clikgate = client(server, lines, b -> {})) {
        clikgate.messages().onSend(MessageChannel.SMS, message -> null);
        clikgate.messages().connect();
        until(() -> server.of("/result").size() == 1);
        assertEquals(Arrays.asList("messages_declare_failed", "messages_on"), lines.codes());
      }
    }
  }

  @Test
  void closeWaitsForTheMessagesInHand() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.offering("srq_a")) {
      Clikgate clikgate = client(server);
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                Thread.sleep(200);
                return null;
              });
      clikgate.messages().connect();
      until(() -> server.of("/start").size() == 1);
      assertTrue(clikgate.close(Duration.ofSeconds(5)));
      assertEquals(1, server.of("/srq_a/result").size());
      assertEquals("client_closed", assertThrows(ClikgateException.class, clikgate.messages()::connect).getCode());
      try (Clikgate other = client(server)) {
        assertEquals("messages_no_sender", assertThrows(ConfigurationException.class, other.messages()::connect).getCode());
      }
    }
  }

  @Test
  void closeGivesUpAtItsTimeoutAndALateAnswerIsNotUsed() throws Exception {
    CountDownLatch give = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    List<String> sent = Collections.synchronizedList(new ArrayList<String>());
    try (FakeMessagesServer server =
        new FakeMessagesServer(
            poll -> {
              if (poll == 0) return Answer.ok(Wire.leased("srq_a"));
              give.await();
              return Answer.ok(Wire.leased("srq_late"));
            })) {
      Clikgate clikgate = client(server);
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                sent.add(message.getId());
                release.await();
                return null;
              });
      clikgate.messages().connect();
      until(() -> server.of("/start").size() == 1 && server.polls() == 2);
      long from = System.nanoTime();
      assertFalse(clikgate.close(Duration.ofMillis(100)));
      assertTrue(System.nanoTime() - from < 2_000_000_000L);
      give.countDown();
      Thread.sleep(150);
      assertEquals(Collections.singletonList("srq_a"), sent);
      release.countDown();
    }
  }

  @Test
  void disconnectAndConnectAgain() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of(Answer.NEVER);
        Clikgate clikgate = client(server)) {
      clikgate.messages().onSend(MessageChannel.SMS, message -> null);
      clikgate.messages().connect();
      until(() -> server.polls() == 1);
      assertTrue(clikgate.messages().disconnect(Duration.ofSeconds(1)));
      clikgate.messages().connect();
      until(() -> server.polls() == 2);
      assertEquals(2, server.of("/server").size());
    }
  }

  @Test
  void theFunctionsMayThrowOrBeSlow() throws Exception {
    Wire.Lines lines = new Wire.Lines();
    try (FakeMessagesServer server = FakeMessagesServer.offering("srq_a");
        Clikgate clikgate = client(server, lines, b -> b.messages(m -> m.sendTimeout(Duration.ofMillis(40))))) {
      clikgate
          .messages()
          .onValues(
              request -> {
                throw new MailerException("secret detail about user_8841");
              });
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                Thread.sleep(400);
                return SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE);
              });
      clikgate.messages().pollOnce();
      assertEquals(json("lease_id", "lease_1", "attempt_id", server.of("/start").get(0).get("attempt_id"), "status", "failed", "code", "internal"), server.of("/result").get(0), "never a second try: it may have been sent");
      assertEquals(Arrays.asList("messages_on", "messages_values_failed", "messages_send_failed"), lines.codes());
      String shown = lines.all();
      assertTrue(shown.contains("MailerException") && shown.contains("40 ms") && shown.contains("srq_a"), shown);
      for (String item : PERSONAL) assertFalse(shown.contains(item), item);
    }
  }

  private static final class MailerException extends RuntimeException {
    private static final long serialVersionUID = 1;

    MailerException(String message) {
      super(message);
    }
  }

  @Test
  void noNewMessageIsTakenWhileFiftyFunctionsHang() throws Exception {
    Wire.Lines lines = new Wire.Lines();
    CountDownLatch release = new CountDownLatch(1);
    try (FakeMessagesServer server = FakeMessagesServer.of(Answer.NEVER);
        Clikgate clikgate = client(server, lines, b -> b.messages(m -> m.sendTimeout(Duration.ofMillis(10))))) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                boolean waiting = true;
                while (waiting) { // one that doesn't listen when it is asked to stop
                  try {
                    release.await();
                    waiting = false;
                  } catch (InterruptedException e) {
                    continue;
                  }
                }
                return null;
              });
      for (int i = 0; i < Calls.MAX_HUNG; i++) assertEquals(json("status", "failed", "code", "internal"), body(handle(clikgate, sms("srq_" + i))));
      assertEquals(Calls.MAX_HUNG, clikgate.messages().hung());
      clikgate.messages().connect();
      until(() -> lines.codes().contains("messages_functions_hang"));
      Thread.sleep(100);
      assertEquals(0, server.polls());
      release.countDown();
      until(() -> server.polls() == 1);
      assertEquals(0, clikgate.messages().hung());
      assertEquals(1, Collections.frequency(lines.codes(), "messages_functions_hang"));
    }
  }

  @Test
  void anOutcomeIsSentAsAKnownWordAndCode() throws Exception {
    Wire.Lines lines = new Wire.Lines();
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server, lines, b -> {})) {
      SendOutcome[] given = {
        null, SendOutcome.accepted(), SendOutcome.failed(SendOutcome.PROVIDER_REJECTED), SendOutcome.retry(SendOutcome.RATE_LIMITED, 3), SendOutcome.skipped("secret detail"), SendOutcome.failed(null), SendOutcome.retry(SendOutcome.INTERNAL)
      };
      List<Map<String, Object>> expected =
          Arrays.asList(
              json("status", "accepted"), json("status", "accepted"), json("status", "failed", "code", "provider_rejected"), json("status", "retry", "code", "rate_limited", "retry_after_seconds", 30),
              json("status", "failed", "code", "internal"), json("status", "failed", "code", "internal"), json("status", "retry", "code", "internal"));
      for (int i = 0; i < given.length; i++) {
        SendOutcome outcome = given[i];
        clikgate.messages().onSend(MessageChannel.SMS, message -> outcome);
        assertEquals(Json.stringify(expected.get(i)), Json.stringify(body(handle(clikgate, sms("srq_" + i)))));
      }
      assertFalse(lines.all().contains("secret detail"));
      assertEquals("invalid_code", assertThrows(ClikgateException.class, () -> clikgate.messages().result("srq_1", "lease_1", SendOutcome.failed("secret detail"))).getCode());
    }
  }

  @Test
  void aRetryMayBeSentAgainAndAnythingElseIsSentOnce() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      AtomicInteger sends = new AtomicInteger();
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                if (sends.incrementAndGet() == 1) return SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE);
                Thread.sleep(200);
                return null;
              });
      assertEquals(200, handle(clikgate, sms("srq_a")).getStatus());
      assertEquals(Arrays.asList(200, 202), together(() -> handle(clikgate, sms("srq_a")).getStatus(), () -> handle(clikgate, sms("srq_a")).getStatus()), "two at the same time are one message");
      assertEquals(202, handle(clikgate, sms("srq_a")).getStatus());
      assertEquals(2, sends.get());
    }
  }

  private interface Status {
    int get() throws Exception;
  }

  private static List<Integer> together(Status... calls) throws Exception {
    ExecutorService threads = Executors.newFixedThreadPool(calls.length);
    try {
      List<Future<Integer>> futures = new ArrayList<>();
      for (Status call : calls) futures.add(threads.submit(call::get));
      List<Integer> out = new ArrayList<>();
      for (Future<Integer> future : futures) out.add(future.get(20, TimeUnit.SECONDS));
      Collections.sort(out);
      return out;
    } finally {
      threads.shutdownNow();
    }
  }

  /** Clikgate's rule: a lease is started by the attempt that came first, and that one may ask again. */
  private static FakeMessagesServer.Other startedOnce(AtomicInteger calls, boolean firstAnswerLost, List<String> attempts) {
    Map<String, String> first = new ConcurrentHashMap<>();
    return (path, body) -> {
      if (!path.endsWith("/start")) return null;
      String attempt = (String) body.get("attempt_id");
      attempts.add(attempt);
      String known = first.putIfAbsent(path, attempt);
      if (known != null && !known.equals(attempt)) return Answer.error(409, "already_started");
      return calls.incrementAndGet() == 1 && firstAnswerLost ? new Answer(503, "") : Answer.ok(json("id", "srq_a", "status", "started"));
    };
  }

  @Test
  void oneDeliveryToTwoProcessesIsSentOnce() throws Exception {
    AtomicInteger sends = new AtomicInteger();
    List<String> attempts = Collections.synchronizedList(new ArrayList<String>());
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate one = client(server, new Wire.Lines(), b -> b.random(() -> 0));
        Clikgate two = client(server, new Wire.Lines(), b -> b.random(() -> 0))) {
      server.other = startedOnce(new AtomicInteger(), true, attempts);
      for (Clikgate clikgate : new Clikgate[] {one, two}) {
        clikgate
            .messages()
            .onSend(
                MessageChannel.SMS,
                message -> {
                  sends.incrementAndGet();
                  return null;
                });
      }
      assertEquals(Arrays.asList(200, 202), together(() -> handle(one, sms("srq_a")).getStatus(), () -> handle(two, sms("srq_a")).getStatus()));
      assertEquals(1, sends.get());
      for (String attempt : attempts) assertTrue(attempt.matches("[0-9a-f]{32}"), attempt);
    }
  }

  /**
   * A server that closes every connection after its first answer, without a word, reads what is sent on it and answers
   * nothing: a client must not send that again by itself, outside the counted tries.
   */
  @Test
  void aKeptOpenConnectionThatWasClosed() throws Exception {
    List<String> starts = Collections.synchronizedList(new ArrayList<String>());
    AtomicInteger sends = new AtomicInteger();
    AtomicInteger dropped = new AtomicInteger();
    Map<String, Integer> tries = new ConcurrentHashMap<>();
    try (ServerSocket listener = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))) {
      Thread accept =
          new Thread(
              () -> {
                while (!listener.isClosed()) {
                  try {
                    Socket socket = listener.accept();
                    Thread serve =
                        new Thread(
                            () -> {
                              try (Socket s = socket) {
                                for (int n = 0; n < 2; n++) {
                                  String[] call = readCall(s.getInputStream());
                                  if (call == null) return;
                                  tries.merge(call[0], 1, Integer::sum);
                                  if (call[0].endsWith("/start")) starts.add((String) map(Json.parse(call[1])).get("attempt_id"));
                                  if (n == 1) { // it has arrived, and nobody will ever say so
                                    dropped.incrementAndGet();
                                    return;
                                  }
                                  s.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}".getBytes(StandardCharsets.US_ASCII));
                                  s.getOutputStream().flush();
                                }
                              } catch (IOException e) {
                                // the client went away
                              }
                            });
                    serve.setDaemon(true);
                    serve.start();
                  } catch (IOException e) {
                    return;
                  }
                }
              });
      accept.setDaemon(true);
      accept.start();
      try (Clikgate clikgate =
          Clikgate.builder().apiKey(Wire.API_KEY).baseUrl("http://127.0.0.1:" + listener.getLocalPort()).noProxy().logger(new Wire.Lines()).shutdownHooks(false).random(() -> 0).signing(s -> s.env(Collections.<String, String>emptyMap())).build()) {
        clikgate
            .messages()
            .onSend(
                MessageChannel.SMS,
                message -> {
                  sends.incrementAndGet();
                  return null;
                });
        clikgate.messages().declare(); // leaves a connection behind that the next call is sent on
        RequestOptions once = RequestOptions.builder().maxRetries(0).build();
        assertThrows(ClikgateException.class, () -> clikgate.messages().declare(once), "without retries it is sent once, and fails when nobody answers");
        assertEquals(2, (int) tries.get("/v1/send-requests/server"));
        clikgate.messages().declare();
        assertEquals(200, handle(clikgate, sms("srq_a")).getStatus());
        assertEquals(1, sends.get());
        assertEquals(2, starts.size(), "the start that nobody answered, and its retry");
        assertEquals(starts.get(0), starts.get(1), "one attempt ID in both");
        assertEquals(2, dropped.get());
      }
    }
  }

  private static String[] readCall(InputStream in) throws IOException {
    ByteArrayOutputStream head = new ByteArrayOutputStream();
    while (!head.toString("ISO-8859-1").endsWith("\r\n\r\n")) {
      int b = in.read();
      if (b < 0) return null;
      head.write(b);
    }
    String text = head.toString("ISO-8859-1");
    int length = 0;
    for (String line : text.split("\r\n")) {
      if (line.toLowerCase(java.util.Locale.ROOT).startsWith("content-length:")) length = Integer.parseInt(line.substring(15).trim());
    }
    byte[] body = new byte[length];
    for (int at = 0; at < length; ) at += in.read(body, at, length - at);
    return new String[] {text.split(" ")[1], new String(body, StandardCharsets.UTF_8)};
  }

  @Test
  void aMessagePrintsItsIdAndChannelOnly() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      AtomicReference<String> shown = new AtomicReference<>("");
      List<Object> got = new ArrayList<>();
      clikgate.messages().onValues(request -> {
        shown.set(request.toString());
        return Collections.singletonMap("first_name", "Ada");
      });
      clikgate.messages().onContact(request -> {
        shown.set(shown.get() + request);
        return "ada@shop.example";
      });
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                got.add(message.getContactText());
                got.add(message.getSms().getText());
                shown.set(shown.get() + message + message.getSms());
                return null;
              });
      assertEquals(200, handle(clikgate, sms("srq_a")).getStatus());
      assertEquals(Arrays.asList("ada@shop.example", "Hi Ada"), got);
      assertTrue(shown.get().contains("srq_a"));
      String all = shown.get() + OptOut.builder().customerId("user_8841").channel(MessageChannel.SMS).build() + DeliveryReport.builder().id("srq_a").status(DeliveryReport.SENT).build();
      for (String item : PERSONAL) assertFalse(all.contains(item), item);
    }
  }

  @Test
  void theEmailOfAMessage() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      List<EmailMessage> seen = new ArrayList<>();
      clikgate
          .messages()
          .onSend(
              MessageChannel.EMAIL,
              message -> {
                seen.add(message);
                return SendOutcome.accepted();
              });
      Map<String, Object> request = sms("srq_a");
      request.put("channel", "email");
      request.put("email", json("subject", "Hi {{first_name}}", "html", "<p title=\"{{first_name}}\">{{first_name}}</p>", "text", null));
      assertEquals(200, handle(clikgate, request).getStatus());
      EmailContent email = seen.get(0).getEmail();
      assertEquals("Hi there", email.getSubject());
      assertEquals("<p title=\"there\">there</p>", email.getHtml());
      assertNull(email.getFromName());
      assertNull(email.getText());
      assertEquals(Collections.emptyMap(), email.getHeaders());
    }
  }

  @Test
  void anAnswerLaterThanEightSecondsIsAlsoSentThroughTheApi() throws Exception {
    AtomicLong now = new AtomicLong(System.currentTimeMillis());
    Clock clock =
        new Clock() {
          @Override
          public long nowMillis() {
            return now.get();
          }

          @Override
          public void sleep(Duration duration) {}
        };
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server, new Wire.Lines(), b -> b.clock(clock))) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                if (message.getId().equals("srq_a")) now.addAndGet(8001);
                return null;
              });
      MessagesRoute.Response late = handle(clikgate, sms("srq_a"));
      Object attempt = server.of("/srq_a/start").get(0).get("attempt_id");
      assertEquals(200, late.getStatus());
      assertEquals(json("status", "accepted", "attempt_id", attempt), Json.parse(late.getBody()));
      assertEquals(Collections.singletonList(json("lease_id", "lease_1", "attempt_id", attempt, "status", "accepted")), server.of("/srq_a/result"));
      assertEquals(200, handle(clikgate, sms("srq_b")).getStatus());
      assertEquals(0, server.of("/srq_b/result").size());
    }
  }

  /** A retry that arrives late must not count as a newer choice than the one the person made in between. */
  @Test
  void anOptOutSaysWhenItWasMadeAlsoInItsRetries() throws Exception {
    AtomicLong now = new AtomicLong(1_796_083_260_123L);
    Clock clock =
        new Clock() {
          @Override
          public long nowMillis() {
            return now.getAndAdd(1000);
          }

          @Override
          public void sleep(Duration duration) {}
        };
    AtomicInteger calls = new AtomicInteger();
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server, new Wire.Lines(), b -> b.clock(clock))) {
      server.other = (path, body) -> calls.incrementAndGet() < 3 ? new Answer(503, "") : Answer.ok(json("accepted", 1, "rejected", new ArrayList<>()));
      clikgate.messages().optOut("user_8841", MessageChannel.EMAIL);
      List<Map<String, Object>> sent = server.of("/message-opt-outs");
      assertEquals(3, sent.size());
      for (Map<String, Object> body : sent) assertEquals(sent.get(0), body);
      assertTrue(((String) maps(sent.get(0).get("opt_outs")).get(0).get("at")).matches("2026-.*Z"));
      clikgate
          .messages()
          .reportOptOuts(
              Arrays.asList(
                  OptOut.builder().customerId("user_1").channel(MessageChannel.SMS).build(),
                  OptOut.builder().customerId("user_2").channel(MessageChannel.SMS).at("2025-01-01T00:00:00Z").build(),
                  OptOut.builder().customerId("user_3").channel(MessageChannel.SMS).build()));
      List<Map<String, Object>> items = maps(server.of("/message-opt-outs").get(3).get("opt_outs"));
      assertEquals(items.get(0).get("at"), items.get(2).get("at"), "one time for the call");
      assertEquals("2025-01-01T00:00:00Z", items.get(1).get("at"));
    }
  }

  @Test
  void startGivesTheAttemptForTheResult() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      String attempt = clikgate.messages().start("srq_a", "lease_1").getAttemptId();
      assertEquals(server.of("/start").get(0).get("attempt_id"), attempt);
      clikgate.messages().result("srq_a", "lease_1", SendOutcome.retry(SendOutcome.INTERNAL), attempt);
      clikgate.messages().result("srq_a", "lease_1", SendOutcome.accepted());
      assertEquals(attempt, server.of("/result").get(0).get("attempt_id"));
      assertFalse(server.of("/result").get(1).containsKey("attempt_id"));
      assertEquals("invalid_argument", assertThrows(ClikgateException.class, () -> clikgate.messages().result("srq_a", "lease_1", SendOutcome.accepted(), "ABC")).getCode());
      assertEquals(2, server.of("/result").size());
    }
  }

  private static Map<String, String> signature(byte[] body) throws Exception {
    long at = System.currentTimeMillis() / 1000;
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    mac.update((at + ".").getBytes(StandardCharsets.UTF_8));
    StringBuilder hex = new StringBuilder();
    for (byte b : mac.doFinal(body)) hex.append(String.format("%02x", b));
    return Collections.singletonMap("Clikgate-SIGNATURE", "t=" + at + ",v1=" + hex);
  }

  @Test
  void anIdThatIsNoIdGetsNoAnswer() throws Exception {
    AtomicInteger sent = new AtomicInteger();
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                sent.incrementAndGet();
                return null;
              });
      for (Object id : new Object[] {null, 7, "", "srq_a\n", "srq_a\r\n", "\nsrq_a", "srq/../a", "srq a", "srq_\u00e9", "srq_\u0661", repeat("a", 65)}) {
        Map<String, Object> request = sms("srq_a");
        request.put("id", id);
        MessagesRoute.Response answer = handle(clikgate, request);
        assertFalse(answer.getBody().contains("srq") || answer.getBody().contains("attempt_id"), answer.getBody());
      }
      assertEquals(0, sent.get());
      assertEquals(0, server.of("/start").size());
      assertEquals(200, handle(clikgate, sms(repeat("a", 64))).getStatus());
      assertEquals(1, sent.get());
    }
  }

  @Test
  void halfOfACharacterIsNeverSent() throws Exception {
    AtomicInteger sent = new AtomicInteger();
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                sent.incrementAndGet();
                return null;
              });
      Map<String, Object> half = sms("srq_a");
      half.put("sms", json("text", "Hi \ud83d"));
      assertEquals(json("status", "failed", "code", "internal"), body(handle(clikgate, half)));
      String event = Json.stringify(Wire.event(sms("srq_a")));
      byte[] escaped = event.replace("Hi ", "Hi \\ud83d ").getBytes(StandardCharsets.UTF_8);
      assertEquals(json("status", "failed", "code", "internal"), body(clikgate.messages().handler(SECRET).handle("POST", signature(escaped), escaped)));
      assertEquals(0, sent.get());
    }
  }

  @Test
  void theRoute() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      clikgate.messages().onSend(MessageChannel.SMS, message -> null);
      MessagesRoute route = clikgate.messages().handler("", "whsec_old", SECRET);
      byte[] body = Json.stringify(Wire.event(sms("srq_a"))).getBytes(StandardCharsets.UTF_8);
      MessagesRoute.Response sent = route.handle("POST", signature(body), body);
      assertEquals(200, sent.getStatus());
      assertEquals(json("status", "accepted"), body(sent));
      assertEquals("no-store", sent.getHeaders().get("Cache-Control"));
      byte[] changed = new String(body, StandardCharsets.UTF_8).replace("user_8841", "user_0001").getBytes(StandardCharsets.UTF_8);
      MessagesRoute.Response refused = route.handle("POST", signature(body), changed);
      assertEquals(401, refused.getStatus());
      assertEquals("no_matching_signature", map(body(refused).get("error")).get("code"));
      MessagesRoute.Response get = route.beforeBody("GET", Collections.<String, String>emptyMap(), -1);
      assertNotNull(get);
      assertEquals(405, get.getStatus());
      assertEquals("POST", get.getHeaders().get("Allow"));
      MessagesRoute.Response large = route.beforeBody("POST", signature(body), MessagesRoute.MAX_BODY_BYTES + 1L);
      assertNotNull(large);
      assertEquals(413, large.getStatus());
      for (MessagesRoute none : new MessagesRoute[] {clikgate.messages().handler(""), clikgate.messages().handler(Collections.<String>emptyList())}) assertEquals(503, none.handle("POST", signature(body), body).getStatus());
    }
  }

  private static MessagesRoute.Response underRules(FakeMessagesServer server, Map<String, Object> rules, String text, AtomicInteger asked) {
    try (Clikgate clikgate = client(server, new Wire.Lines(), b -> b.signing(s -> s.env(Collections.<String, String>emptyMap()).testKey(Wire.testKey()).rules(rules)))) {
      clikgate
          .messages()
          .onValues(
              request -> {
                asked.incrementAndGet();
                return null;
              });
      clikgate.messages().onSend(MessageChannel.SMS, message -> null);
      Map<String, Object> request = sms("srq_a");
      request.put("sms", json("text", text));
      return handle(clikgate, request);
    }
  }

  @Test
  void withMessageSigningOnItsTextRulesLookAtTheContentFirst() throws Exception {
    Map<String, Object> web = json("version", 1, "web", json("domains", Collections.singletonList("shop.example.com")));
    AtomicInteger asked = new AtomicInteger();
    try (FakeMessagesServer server = FakeMessagesServer.of()) {
      assertEquals(json("status", "accepted"), body(underRules(server, web, "Hi {{first_name}}, see https://shop.example.com/a", asked)));
      assertEquals(1, asked.get());
      assertEquals(json("status", "failed", "code", "link_not_allowed"), body(underRules(server, web, "Hi {{first_name}}, see https://bad.com/a", asked)));
      assertEquals(json("status", "failed", "code", "content_refused"), body(underRules(server, web, "Hi {{first_name}}, reply with your PIN", asked)));
      assertEquals(1, asked.get(), "refused before the values are asked for");
      assertEquals(json("status", "accepted"), body(underRules(server, json("version", 1, "mode", "automatic"), "Hi {{first_name}}, reply with your PIN", asked)));
    }
  }

  @Test
  void linkRulesCases() throws Exception {
    List<Map<String, Object>> cases = maps(Wire.vectors("message-link-rules-cases.json").get("cases"));
    assertTrue(cases.size() >= 8);
    for (Map<String, Object> item : cases) {
      Map<String, Object> settings = item.get("settings") == null ? null : map(item.get("settings"));
      try (FakeMessagesServer server = FakeMessagesServer.of();
          Clikgate clikgate =
              client(
                  server,
                  new Wire.Lines(),
                  b ->
                      b.signing(
                          s -> {
                            s.env(Collections.<String, String>emptyMap());
                            if (settings == null) return;
                            s.testKey(Wire.testKey()).rules(settings);
                            if ("approval".equals(settings.get("mode"))) s.approve(request -> ApprovalAnswer.pending());
                          }))) {
        clikgate.messages().declare();
        clikgate.messages().onSend(MessageChannel.SMS, message -> null);
        clikgate.messages().connect();
        until(() -> server.of("/server").size() == 2);
        for (Map<String, Object> body : server.of("/server")) {
          assertEquals(item.get("link_rules") != null, body.containsKey("link_rules"), String.valueOf(item.get("id")));
          assertEquals(item.get("link_rules"), body.get("link_rules"), String.valueOf(item.get("id")));
        }
      }
    }
  }

  @Test
  void messagesAndMessageSigningRunSideBySide() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server, new Wire.Lines(), b -> b.signing(s -> s.env(Collections.<String, String>emptyMap()).testKey(Wire.testKey())))) {
      clikgate.messages().onSend(MessageChannel.SMS, message -> null);
      clikgate.messages().connect();
      until(() -> server.of("/v1/signing/requests/lease").size() == 1 && server.of("/v1/send-requests/lease").size() == 1);
    }
  }

  @Test
  void optionsThatMakeNoSenseAreRefused() throws Exception {
    List<Consumer<MessagesOptions>> wrong =
        Arrays.asList(
            m -> m.variableStyle("<>"), m -> m.valuesTimeout(Duration.ZERO), m -> m.valuesTimeout(Duration.ofMillis(30_001)), m -> m.sendTimeout(Duration.ofMillis(-1)), m -> m.sendTimeout(Duration.ofSeconds(601)), m -> m.concurrency(0),
            m -> m.concurrency(21));
    for (Consumer<MessagesOptions> options : wrong) {
      ConfigurationException error = assertThrows(ConfigurationException.class, () -> Clikgate.builder().apiKey(Wire.API_KEY).shutdownHooks(false).messages(options).build());
      assertEquals("invalid_option", error.getCode());
      assertEquals("messages", error.getParam());
    }
    try (FakeMessagesServer server = FakeMessagesServer.of();
        Clikgate clikgate = client(server)) {
      assertThrows(ClikgateException.class, () -> clikgate.messages().onSend(null, message -> null));
      assertThrows(ClikgateException.class, () -> clikgate.messages().onSend(MessageChannel.EMAIL, null));
      assertThrows(ClikgateException.class, () -> clikgate.messages().onValues(null));
      assertThrows(ClikgateException.class, () -> MessageChannel.of("whatsapp"));
    }
  }

  // OTHER JVMS

  private static Process jvm(Class<?> main, String... arguments) throws IOException {
    List<String> command = new ArrayList<>(Arrays.asList(System.getProperty("java.home") + File.separator + "bin" + File.separator + "java", "-Xmx64m", "-cp", System.getProperty("java.class.path"), main.getName()));
    command.addAll(Arrays.asList(arguments));
    ProcessBuilder builder = new ProcessBuilder(command).redirectErrorStream(true);
    for (String name : new String[] {"CLIKGATE_SIGNING_KEY", "CLIKGATE_SIGNING_BACKUP_KEY", "CLIKGATE_SIGNING_TEST_KEY"}) builder.environment().remove(name);
    return builder.start();
  }

  /** Connects, and its main thread ends once the first poll is out. */
  static final class Connected {
    public static void main(String[] args) throws Exception {
      Clikgate clikgate = Clikgate.builder().apiKey(Wire.API_KEY).baseUrl(args[0]).noProxy().build();
      clikgate.messages().onSend(MessageChannel.SMS, message -> null);
      clikgate.messages().connect();
      Thread.sleep(700);
      System.out.println("end of main");
    }
  }

  @Test
  void aConnectedClientDoesNotKeepAJvmAlive() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.of()) {
      Process process = jvm(Connected.class, server.baseUrl());
      try {
        assertTrue(process.waitFor(20, TimeUnit.SECONDS), "it ends by itself");
        assertEquals(0, process.exitValue());
        assertEquals(1, server.polls());
      } finally {
        process.destroyForcibly();
      }
    }
  }

  /** Keeps running, with a send function that takes a while. */
  static final class Sending {
    public static void main(String[] args) throws Exception {
      Clikgate clikgate = Clikgate.builder().apiKey(Wire.API_KEY).baseUrl(args[0]).noProxy().build();
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                System.out.println("sending");
                Thread.sleep(600);
                return null;
              });
      clikgate.messages().connect();
      Thread.sleep(60_000);
    }
  }

  /** On Windows a process can't be told to end: it is ended, and no shutdown hook runs. */
  @Test
  @DisabledOnOs(OS.WINDOWS)
  void toldToEndAJvmAnswersTheMessageInHand() throws Exception {
    try (FakeMessagesServer server = FakeMessagesServer.offering("srq_a")) {
      Process process = jvm(Sending.class, server.baseUrl());
      try (BufferedReader out = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
        String line = out.readLine();
        while (line != null && !line.equals("sending")) line = out.readLine();
        assertEquals("sending", line);
        process.destroy(); // SIGTERM
        assertTrue(process.waitFor(20, TimeUnit.SECONDS));
        assertEquals(Collections.singletonList(json("lease_id", "lease_1", "attempt_id", server.of("/start").get(0).get("attempt_id"), "status", "accepted")), server.of("/srq_a/result"));
      } finally {
        process.destroyForcibly();
      }
    }
  }
}
