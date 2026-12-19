package com.example.clikgate;

import com.clikgate.Clikgate;
import com.clikgate.messages.MessageChannel;
import com.clikgate.messages.MessageVariable;
import com.clikgate.messages.SendOutcome;
import com.clikgate.messages.SmsMessage;
import java.io.IOException;
import java.net.ConnectException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;

/**
 * Messages your own server sends, through any provider: here an SMS gateway that takes a form.
 *
 * <p>{@code CLIKGATE_API_KEY=cg_test_… SMS_URL=https://sms.example/send SMS_KEY=…}
 *
 * <p>The API key needs the scope {@code messages:send}. With a test key only Test messages come in.
 */
public final class OwnSendFunction {
  /** Follows no redirects: the key and the phone number go to your provider's address only. */
  private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NEVER).build();

  private OwnSendFunction() {}

  public static void main(String[] args) throws InterruptedException {
    Clikgate clikgate = Clikgate.fromEnv();

    // 1. The variables your team can use in messages: names only, never a value
    clikgate.messages().setVariables(MessageVariable.of("first_name", "The customer's first name"));

    // 2. Their values, read here and filled in here (at most 2 seconds)
    clikgate.messages().onValues(request -> Customers.find(request.getCustomerId()).map(c -> Map.of("first_name", c.firstName())).orElse(null));

    // 3. Where the message goes. Empty: the customer has no phone number, and the message is skipped
    clikgate.messages().onContact(request -> Customers.find(request.getCustomerId()).map(Customers.Customer::phone));

    // 4. Your own send function
    clikgate.messages().onSend(MessageChannel.SMS, OwnSendFunction::send);

    // 5. Ask Clikgate for messages to send. In a web application, call this where the application starts.
    //    Told to end, the JVM sends and answers the messages in hand first
    clikgate.messages().connect();
    Thread.currentThread().join();

    // Serverless instead of 5: the webhook route (an endpoint for send_request.created, its secret in CLIKGATE_WEBHOOK_SECRET)
    //   servletContext.addServlet("clikgate-messages", new ClikgateMessagesServlet(clikgate)).addMapping("/clikgate/messages");
  }

  static SendOutcome send(SmsMessage message) throws IOException, InterruptedException {
    String form = "to=" + encoded(message.getContactText()) + "&text=" + encoded(message.getSms().getText());
    HttpRequest request =
        HttpRequest.newBuilder(URI.create(System.getenv("SMS_URL")))
            .timeout(Duration.ofSeconds(15))
            .header("Authorization", "Bearer " + System.getenv("SMS_KEY"))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header("Idempotency-Key", message.getId()) // the same for every try of one message: a provider that takes such a key sends it once
            .POST(HttpRequest.BodyPublishers.ofString(form))
            .build();
    int status;
    try {
      status = HTTP.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
    } catch (ConnectException | HttpConnectTimeoutException e) {
      // Certain that nothing was sent: the connection was never made. Anything else is thrown: "failed", never sent twice
      return SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE);
    }
    if (status == 429) return SendOutcome.retry(SendOutcome.RATE_LIMITED, Duration.ofMinutes(2));
    return status >= 200 && status < 300 ? SendOutcome.accepted() : SendOutcome.failed(SendOutcome.PROVIDER_REJECTED);
  }

  private static String encoded(String text) {
    return URLEncoder.encode(text, StandardCharsets.UTF_8);
  }
}
