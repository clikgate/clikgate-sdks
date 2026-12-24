package com.clikgate.servlet.jakarta;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.Clikgate;
import com.clikgate.http.TransportResponse;
import com.clikgate.messages.MessageChannel;
import com.clikgate.messages.MessagesRoute;
import com.clikgate.messages.SendOutcome;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.WriteListener;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.Test;

class ClikgateMessagesServletTest {
  private static final String SECRET = "whsec_servlet";

  static final class Sent {
    int status = 200;
    final Map<String, String> headers = new HashMap<>();
    final ByteArrayOutputStream body = new ByteArrayOutputStream();
  }

  /** {@code used} is how something in front of the servlet took the body: "read", "reader" or null. */
  private static HttpServletRequest request(String method, Map<String, String> headers, byte[] body, long length, String used) {
    ByteArrayInputStream bytes = new ByteArrayInputStream("read".equals(used) ? new byte[0] : body);
    ServletInputStream in =
        new ServletInputStream() {
          @Override
          public int read() {
            return bytes.read();
          }

          @Override
          public int read(byte[] b, int off, int len) {
            return bytes.read(b, off, len);
          }

          @Override
          public boolean isFinished() {
            return bytes.available() == 0;
          }

          @Override
          public boolean isReady() {
            return true;
          }

          @Override
          public void setReadListener(ReadListener l) {}
        };
    return (HttpServletRequest)
        Proxy.newProxyInstance(
            ClikgateMessagesServletTest.class.getClassLoader(),
            new Class<?>[] {HttpServletRequest.class},
            (p, m, a) -> {
              switch (m.getName()) {
                case "getMethod":
                  return method;
                case "getInputStream":
                  if ("reader".equals(used)) throw new IllegalStateException("getReader() has already been called");
                  return in;
                case "getHeaderNames":
                  return Collections.enumeration(headers.keySet());
                case "getHeader":
                  return headers.get((String) a[0]);
                case "getHeaders":
                  return headers.containsKey((String) a[0])
                      ? Collections.enumeration(Collections.singletonList(headers.get((String) a[0])))
                      : Collections.emptyEnumeration();
                case "getContentLengthLong":
                  return length;
                default:
                  throw new UnsupportedOperationException(m.getName());
              }
            });
  }

  private static HttpServletResponse response(Sent sent) {
    ServletOutputStream out =
        new ServletOutputStream() {
          @Override
          public void write(int b) {
            sent.body.write(b);
          }

          @Override
          public boolean isReady() {
            return true;
          }

          @Override
          public void setWriteListener(WriteListener l) {}
        };
    return (HttpServletResponse)
        Proxy.newProxyInstance(
            ClikgateMessagesServletTest.class.getClassLoader(),
            new Class<?>[] {HttpServletResponse.class},
            (p, m, a) -> {
              switch (m.getName()) {
                case "setStatus":
                  sent.status = (Integer) a[0];
                  return null;
                case "setHeader":
                  sent.headers.put((String) a[0], (String) a[1]);
                  return null;
                case "setContentLength":
                  return null;
                case "getOutputStream":
                  return out;
                default:
                  throw new UnsupportedOperationException(m.getName());
              }
            });
  }

  private static byte[] event(String id) {
    return ("{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"send_request.created\",\"livemode\":false,\"data\":{\"object\":{\"id\":\"" + id + "\",\"lease_id\":\"lease_1\",\"protocol\":1,"
            + "\"livemode\":false,\"channel\":\"sms\",\"customer_id\":\"user_1\",\"expires_at\":\"2099-01-01T00:00:00Z\",\"variable_style\":\"{{ }}\",\"variables\":[],\"sms\":{\"text\":\"Hi\"}}}}")
        .getBytes(StandardCharsets.UTF_8);
  }

  private static Map<String, String> signature(byte[] body) throws Exception {
    long at = System.currentTimeMillis() / 1000;
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    mac.update((at + ".").getBytes(StandardCharsets.UTF_8));
    StringBuilder hex = new StringBuilder();
    for (byte b : mac.doFinal(body)) hex.append(String.format("%02x", b));
    return Collections.singletonMap("clikgate-signature", "t=" + at + ",v1=" + hex);
  }

  private static void answers(Sent sent, int status, String part) throws Exception {
    String body = sent.body.toString("UTF-8");
    assertEquals(status, sent.status, body);
    assertTrue(body.contains(part), body);
    assertEquals("no-store", sent.headers.get("Cache-Control"));
  }

  @Test
  void sendsTheMessageAndAnswers() throws Exception {
    List<String> texts = new ArrayList<>();
    try (Clikgate clikgate =
        Clikgate.builder()
            .apiKey("cg_test_servlettest")
            .transport(r -> new TransportResponse(200, Collections.<String, String>emptyMap(), "{}".getBytes(StandardCharsets.UTF_8)))
            .shutdownHooks(false)
            .signing(s -> s.env(Collections.<String, String>emptyMap()))
            .build()) {
      clikgate
          .messages()
          .onSend(
              MessageChannel.SMS,
              message -> {
                texts.add(message.getSms().getText());
                return message.getId().equals("srq_2") ? SendOutcome.failed(SendOutcome.PROVIDER_REJECTED) : null;
              });
      ClikgateMessagesServlet servlet = new ClikgateMessagesServlet(clikgate.messages().handler(SECRET));
      byte[] body = event("srq_1");
      answers(call(servlet, "POST", signature(body), body, body.length, null), 200, "{\"status\":\"accepted\",\"attempt_id\":\"");
      byte[] second = event("srq_2");
      answers(call(servlet, "POST", signature(second), second, -1, null), 200, "\"code\":\"provider_rejected\"");
      assertEquals(Arrays.asList("Hi", "Hi"), texts);
      // The same event again: this process has sent it
      Sent again = call(servlet, "POST", signature(body), body, -1, null);
      assertEquals(202, again.status);
      assertEquals(0, again.body.size());

      byte[] other = event("srq_3");
      answers(call(servlet, "POST", signature(body), other, -1, null), 401, "no_matching_signature");
      answers(call(servlet, "POST", new HashMap<String, String>(), other, -1, null), 401, "missing_signature");
      Sent get = call(servlet, "GET", new HashMap<String, String>(), new byte[0], -1, null);
      answers(get, 405, "method_not_allowed");
      assertEquals("POST", get.headers.get("Allow"));
      for (String used : new String[] {"read", "reader"}) answers(call(servlet, "POST", signature(other), other, other.length, used), 400, "raw_body_required");
      answers(call(servlet, "POST", signature(other), other, MessagesRoute.MAX_BODY_BYTES + 1L, null), 413, "request_too_large");
      answers(call(servlet, "POST", signature(other), new byte[MessagesRoute.MAX_BODY_BYTES + 1], -1, null), 413, "request_too_large");
      assertEquals(2, texts.size());
      answers(call(new ClikgateMessagesServlet(clikgate.messages().handler("")), "POST", signature(other), other, -1, null), 503, "secret_not_set");
    }
  }

  private static Sent call(ClikgateMessagesServlet servlet, String method, Map<String, String> headers, byte[] body, long length, String used) throws Exception {
    Sent sent = new Sent();
    servlet.service(request(method, headers, body, length, used), response(sent));
    return sent;
  }
}
