package com.clikgate.servlet.jakarta;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.Clikgate;
import com.clikgate.http.TransportResponse;
import com.clikgate.signing.KeyAlgorithm;
import com.clikgate.signing.RouteChecks;
import com.clikgate.signing.SigningKeyRole;
import com.clikgate.signing.SigningKeys;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.WriteListener;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.Test;

class ClikgateSigningServletTest {
  private static final String REQUEST_KEY = "cgrk_" + String.join("", Collections.nCopies(52, "k"));
  private static final String BODY =
      "{\"protocol\":1,\"id\":\"sgr_servlet_1\",\"purpose\":\"setup_check\",\"organization_id\":\"org_01JE0000000000000000000000\",\"mode\":\"live\","
          + "\"created_at\":1796083255,\"expires_at\":4102444800,\"publisher\":{\"type\":\"user\",\"email\":\"ada@payease.com\",\"role\":\"owner\"},\"approver\":null,"
          + "\"documents\":[\"{\\\"mode\\\":\\\"live\\\",\\\"nonce\\\":\\\"0123456789abcdef0123456789abcdef\\\",\\\"org\\\":\\\"org_01JE0000000000000000000000\\\",\\\"type\\\":\\\"setup_check\\\",\\\"v\\\":1}\"],"
          + "\"info\":{},\"approvals\":[],\"signer_state\":null}";

  static final class Sent {
    int status = 200;
    final Map<String, String> headers = new HashMap<>();
    final ByteArrayOutputStream body = new ByteArrayOutputStream();
  }

  private static HttpServletRequest request(String method, Map<String, String> headers, byte[] body) {
    ByteArrayInputStream bytes = new ByteArrayInputStream(body);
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
            ClikgateSigningServletTest.class.getClassLoader(),
            new Class<?>[] {HttpServletRequest.class},
            (p, m, a) -> {
              switch (m.getName()) {
                case "getMethod":
                  return method;
                case "getInputStream":
                  return in;
                case "getHeaderNames":
                  return Collections.enumeration(headers.keySet());
                case "getHeader":
                  return headers.get((String) a[0]);
                case "getHeaders":
                  return headers.containsKey((String) a[0])
                      ? Collections.enumeration(Collections.singletonList(headers.get((String) a[0])))
                      : Collections.emptyEnumeration();
                case "getRemoteAddr":
                  return "203.0.113.9";
                case "getContentLengthLong":
                  return -1L;
                case "getUserPrincipal":
                  return null;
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
            ClikgateSigningServletTest.class.getClassLoader(),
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

  private static Clikgate client() {
    byte[] seed = new byte[32];
    Arrays.fill(seed, (byte) 7);
    // ECDSA P-256 signs on every supported Java version; Ed25519 needs Java 15+ or Bouncy Castle, which these modules do not bring
    String key = SigningKeys.formatSecretKey(SigningKeys.makeSecretKey(SigningKeyRole.LIVE, KeyAlgorithm.P256, seed));
    // A test API key with only a live key: the outgoing connection has nothing to ask for
    return Clikgate.builder()
        .apiKey("cg_test_servlettest")
        .transport(r -> new TransportResponse(200, Collections.<String, String>emptyMap(), "{}".getBytes(StandardCharsets.UTF_8)))
        .shutdownHooks(false)
        .signing(s -> s.env(Collections.<String, String>emptyMap()).key(key).requestKey(REQUEST_KEY))
        .build();
  }

  private static Sent call(ClikgateSigningServlet servlet, String method, Map<String, String> headers, byte[] body) throws Exception {
    Sent sent = new Sent();
    servlet.service(request(method, headers, body), response(sent));
    return sent;
  }

  @Test
  void signsARequestCarryingTheRequestKeysSignature() throws Exception {
    try (Clikgate clikgate = client()) {
      ClikgateSigningServlet servlet = new ClikgateSigningServlet(clikgate);
      byte[] body = BODY.getBytes(StandardCharsets.UTF_8);
      Map<String, String> headers = new HashMap<>();
      headers.put("Clikgate-Signature", RouteChecks.requestSignature(body, REQUEST_KEY, System.currentTimeMillis() / 1000));
      Sent ok = call(servlet, "POST", headers, body);
      assertEquals(200, ok.status, ok.body.toString("UTF-8"));
      assertTrue(ok.body.toString("UTF-8").contains("\"status\":\"signed\""));
      assertEquals("no-store", ok.headers.get("Cache-Control"));
      Sent stranger = call(servlet, "POST", new HashMap<String, String>(), body);
      assertEquals(401, stranger.status);
      assertTrue(stranger.body.toString("UTF-8").contains("missing_signature"));
      Sent get = call(servlet, "GET", new HashMap<String, String>(), new byte[0]);
      assertEquals(405, get.status);
      assertEquals("POST", get.headers.get("Allow"));
    }
  }
}
