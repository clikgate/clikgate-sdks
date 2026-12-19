package com.example.clikgate;

import com.clikgate.Clikgate;
import com.clikgate.exception.ClikgateException;
import com.clikgate.messages.EmailContent;
import com.clikgate.messages.EmailMessage;
import com.clikgate.messages.MessageChannel;
import com.clikgate.messages.MessageVariable;
import com.clikgate.messages.SendOutcome;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import jakarta.mail.AuthenticationFailedException;
import jakarta.mail.MessagingException;
import jakarta.mail.Session;
import jakarta.mail.Transport;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeBodyPart;
import jakarta.mail.internet.MimeMessage;
import jakarta.mail.internet.MimeMultipart;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.Properties;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.eclipse.angus.mail.smtp.SMTPAddressFailedException;
import org.eclipse.angus.mail.smtp.SMTPSendFailedException;
import org.eclipse.angus.mail.smtp.SMTPSenderFailedException;

/**
 * Emails your own server sends over SMTP, with an unsubscribe page that tells Clikgate. (With Spring Boot you need none
 * of the sending: set {@code clikgate.messages.mail.from}.)
 *
 * <p>{@code CLIKGATE_API_KEY=cg_test_… SMTP_HOST=mail.example SMTP_USER=… SMTP_PASSWORD=… LINK_SECRET=$(openssl rand -hex 32)}
 *
 * <p>Keep one {@code LINK_SECRET}: with a new one, the links in the emails you already sent stop working.
 */
public final class SmtpSender {
  private static final String SITE = System.getenv().getOrDefault("SITE", "https://shop.example");
  private static final String LINK_SECRET = System.getenv().getOrDefault("LINK_SECRET", "");
  private static final String STOP_FORM = "<form method=\"post\"><button>Stop these emails</button></form>";

  private final Clikgate clikgate = Clikgate.fromEnv();
  private final Session session;

  private SmtpSender() {
    Properties smtp = new Properties();
    smtp.put("mail.smtps.auth", "true");
    smtp.put("mail.smtps.ssl.checkserveridentity", "true");
    for (String timeout : new String[] {"connectiontimeout", "timeout", "writetimeout"}) smtp.put("mail.smtps." + timeout, "20000");
    session = Session.getInstance(smtp);
  }

  public static void main(String[] args) throws IOException {
    // Whoever can guess it can stop the emails of any customer
    if (LINK_SECRET.length() < 32) throw new IllegalStateException("Set LINK_SECRET to a random text of at least 32 characters.");
    new SmtpSender().run();
  }

  private void run() throws IOException {
    clikgate.messages().setVariables(MessageVariable.of("first_name", "The customer's first name"));
    clikgate
        .messages()
        .onValues(
            request -> {
              Map<String, Object> values = new HashMap<>();
              Customers.find(request.getCustomerId()).ifPresent(c -> values.put("first_name", c.firstName()));
              values.put("unsubscribe_url", stopLink(request.getCustomerId()));
              return values;
            });
    clikgate.messages().onContact(request -> Customers.find(request.getCustomerId()).map(Customers.Customer::email));
    clikgate.messages().onSend(MessageChannel.EMAIL, this::send);

    HttpServer pages = HttpServer.create(new InetSocketAddress("127.0.0.1", Integer.parseInt(System.getenv().getOrDefault("PORT", "3000"))), 0);
    pages.createContext("/stop", this::stopPage);
    pages.start();
    // Told to end, the JVM sends and answers the messages in hand first
    clikgate.messages().connect();
  }

  private SendOutcome send(EmailMessage message) throws Exception {
    MimeMessage mail = mail(message);
    Transport smtp = session.getTransport("smtps");
    try {
      smtp.connect(System.getenv("SMTP_HOST"), System.getenv("SMTP_USER"), System.getenv("SMTP_PASSWORD"));
    } catch (AuthenticationFailedException e) {
      return SendOutcome.failed(SendOutcome.NOT_CONFIGURED);
    } catch (MessagingException e) {
      return SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE); // nothing was sent: there is no connection
    }
    try {
      smtp.sendMessage(mail, mail.getAllRecipients());
      return SendOutcome.accepted();
    } catch (MessagingException e) {
      int code = refusal(e);
      if (code >= 400 && code < 500) return SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE);
      if (code >= 500 && code < 600) return SendOutcome.failed(SendOutcome.PROVIDER_REJECTED);
      throw e; // the email may have been taken: "failed", never sent twice
    } finally {
      try {
        smtp.close();
      } catch (MessagingException e) {
        // what became of the email is known already
      }
    }
  }

  /** The mail server's own answer that it didn't take the email; 0 when there is none. */
  private static int refusal(MessagingException error) {
    for (Exception e = error; e instanceof MessagingException; e = ((MessagingException) e).getNextException()) {
      if (e instanceof SMTPAddressFailedException refused) return refused.getReturnCode();
      if (e instanceof SMTPSenderFailedException refused) return refused.getReturnCode();
      if (e instanceof SMTPSendFailedException refused && refused.getNextException() == null) return refused.getReturnCode();
    }
    return 0;
  }

  private MimeMessage mail(EmailMessage message) throws Exception {
    EmailContent email = message.getEmail();
    // The same Message-ID for every try of one message
    MimeMessage mail =
        new MimeMessage(session) {
          @Override
          protected void updateMessageID() throws MessagingException {
            setHeader("Message-ID", "<" + message.getId() + "@shop.example>");
          }
        };
    mail.setFrom(new InternetAddress("hello@shop.example", email.getFromName() == null ? "Shop" : email.getFromName(), "UTF-8"));
    mail.setRecipient(MimeMessage.RecipientType.TO, new InternetAddress(message.getContactText(), true));
    mail.setSubject(email.getSubject(), "UTF-8");
    for (Map.Entry<String, String> header : email.getHeaders().entrySet()) mail.setHeader(header.getKey(), header.getValue()); // List-Unsubscribe
    MimeMultipart parts = new MimeMultipart("alternative");
    if (email.getText() != null) parts.addBodyPart(part(email.getText(), "plain"));
    if (email.getHtml() != null) parts.addBodyPart(part(email.getHtml(), "html"));
    mail.setContent(parts);
    mail.saveChanges();
    return mail;
  }

  private static MimeBodyPart part(String text, String subtype) throws MessagingException {
    MimeBodyPart part = new MimeBodyPart();
    part.setText(text, "UTF-8", subtype);
    return part;
  }

  // The address where a person can stop these emails. Signed, so nobody can stop them for someone else

  private static String seal(String customerId) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(LINK_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return HexFormat.of().formatHex(mac.doFinal(customerId.getBytes(StandardCharsets.UTF_8)));
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException(e);
    }
  }

  private static String stopLink(String customerId) {
    return SITE + "/stop?u=" + URLEncoder.encode(customerId, StandardCharsets.UTF_8) + "&s=" + seal(customerId);
  }

  /** The customer of a link of ours, or null. */
  private static String customerOf(String query) {
    Map<String, String> given = new HashMap<>();
    for (String pair : (query == null ? "" : query).split("&")) {
      String[] parts = pair.split("=", 2);
      if (parts.length == 2) given.put(parts[0], URLDecoder.decode(parts[1], StandardCharsets.UTF_8));
    }
    String customerId = given.getOrDefault("u", "");
    boolean right = MessageDigest.isEqual(given.getOrDefault("s", "").getBytes(StandardCharsets.UTF_8), seal(customerId).getBytes(StandardCharsets.UTF_8));
    return right && !customerId.isEmpty() ? customerId : null;
  }

  /** The unsubscribe page. A link in an email is also opened by scanners, so opening it changes nothing: the button does. */
  private void stopPage(HttpExchange exchange) throws IOException {
    try (exchange) {
      String customerId;
      try {
        customerId = customerOf(exchange.getRequestURI().getRawQuery());
      } catch (IllegalArgumentException e) { // not a query
        customerId = null;
      }
      if (customerId == null) {
        answer(exchange, 404, "Not found");
      } else if (exchange.getRequestMethod().equals("POST")) {
        try {
          clikgate.messages().optOut(customerId, MessageChannel.EMAIL);
          answer(exchange, 200, "You will get no more of these emails.");
        } catch (ClikgateException e) {
          answer(exchange, 503, "Please try again in a minute.");
        }
      } else {
        answer(exchange, 200, STOP_FORM);
      }
    }
  }

  private static void answer(HttpExchange exchange, int status, String html) throws IOException {
    byte[] body = html.getBytes(StandardCharsets.UTF_8);
    exchange.getResponseHeaders().set("Content-Type", "text/html; charset=utf-8");
    exchange.sendResponseHeaders(status, exchange.getRequestMethod().equals("HEAD") ? -1 : body.length);
    if (!exchange.getRequestMethod().equals("HEAD")) exchange.getResponseBody().write(body);
  }
}
