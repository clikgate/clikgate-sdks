package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.InvalidRequestException;
import com.clikgate.http.RequestOptions;
import com.clikgate.http.SocketTransport;
import com.clikgate.http.TransportRequest;
import com.clikgate.internal.Hidden;
import com.fasterxml.jackson.annotation.JsonAutoDetect;
import com.fasterxml.jackson.annotation.PropertyAccessor;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** No API key or identity secret shows in a text form or a serialisation of the client, its parts or its builder. */
class NoSecretLeaksTest {
  private static final String API_KEY = "cg_test_leakcheck000000";
  private static final String IDENTITY_SECRET = "cgis_leakcheck_secret_000000000000";
  private static final String OTHER_SECRET = "cgis_leakcheck_other_0000000000000";

  private static void assertClean(String text, String what) {
    for (String secret : new String[] {API_KEY, IDENTITY_SECRET, OTHER_SECRET}) {
      assertFalse(text.contains(secret), what + " shows a secret");
    }
  }

  /** The text form of every object of the SDK that can be reached from {@code root} through its fields, as a serialiser that reads fields would go: transient and static fields are left out. */
  private static List<String> shown(Object root) throws Exception {
    List<String> out = new ArrayList<>();
    Map<Object, Boolean> seen = new IdentityHashMap<>();
    List<Object> todo = new ArrayList<>();
    todo.add(root);
    while (!todo.isEmpty()) {
      Object item = todo.remove(todo.size() - 1);
      if (item == null || seen.put(item, Boolean.TRUE) != null) {
        continue;
      }
      out.add(String.valueOf(item));
      if (item instanceof Map) {
        todo.addAll(((Map<?, ?>) item).keySet());
        todo.addAll(((Map<?, ?>) item).values());
        continue;
      }
      if (item instanceof Iterable) {
        for (Object inner : (Iterable<?>) item) {
          todo.add(inner);
        }
        continue;
      }
      if (!item.getClass().getName().startsWith("com.clikgate.")) {
        continue; // the JDK's and other libraries' own objects are not walked
      }
      if (item instanceof Enum) {
        continue;
      }
      for (Class<?> c = item.getClass(); c != null && c.getName().startsWith("com.clikgate."); c = c.getSuperclass()) {
        for (Field f : c.getDeclaredFields()) {
          if (Modifier.isStatic(f.getModifiers()) || Modifier.isTransient(f.getModifiers()) || f.getType().isPrimitive()) {
            continue;
          }
          try {
            f.setAccessible(true);
            todo.add(f.get(item));
          } catch (RuntimeException e) {
            // a field the JVM keeps closed can't be read by a serialiser either
          }
        }
      }
    }
    return out;
  }

  @Test
  void dumpingTheWholeClientNeverShowsASecret() throws Exception {
    Clikgate.Builder builder =
        Clikgate.builder()
            .apiKey(API_KEY)
            .identitySecret(IDENTITY_SECRET)
            .identitySecrets(Collections.singletonMap("app_1", OTHER_SECRET))
            .transport(new ClientTest.Recorder())
            .shutdownHooks(false);
    Clikgate clikgate = builder.build();
    try {
      assertClean(clikgate.toString(), "toString()");
      assertEquals("Clikgate{mode=test}", clikgate.toString());
      List<String> all = shown(clikgate);
      assertTrue(all.size() > 20, "the walk went below the top level");
      for (String text : all) {
        assertClean(text, "a part of the client");
      }
      for (String text : shown(builder)) {
        assertClean(text, "the builder");
      }
      ObjectMapper plain = new ObjectMapper().disable(SerializationFeature.FAIL_ON_EMPTY_BEANS);
      assertClean(plain.writeValueAsString(clikgate), "JSON of the client");
      ObjectMapper fields = new ObjectMapper().disable(SerializationFeature.FAIL_ON_EMPTY_BEANS).setVisibility(PropertyAccessor.FIELD, JsonAutoDetect.Visibility.ANY);
      assertClean(fields.writeValueAsString(new Hidden<>(API_KEY)), "JSON of a hidden value, fields read");
      try {
        assertClean(fields.writeValueAsString(builder), "JSON of the builder, fields read");
      } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
        assertClean(String.valueOf(e.getMessage()), "the serialiser's refusal of the builder"); // nothing was written
      }
      // The secrets still work
      assertFalse(clikgate.createIdentityToken("user-1").isEmpty());
      assertFalse(clikgate.createIdentityToken("user-1", "app_1").isEmpty());
    } finally {
      clikgate.close();
    }
  }

  private static Clikgate client(ClientTest.Recorder r) {
    return Clikgate.builder().apiKey(API_KEY).transport(r).privateMode(PrivateMode.OFF).shutdownHooks(false).build();
  }

  private static String repeat(String s, int n) {
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < n; i++) {
      sb.append(s);
    }
    return sb.toString();
  }

  @Test
  void aBadIdempotencyKeyIsRefusedBeforeAnythingIsSent() {
    ClientTest.Recorder r = new ClientTest.Recorder();
    r.body = "{\"object\":\"link\",\"id\":\"lnk_1\"}";
    Clikgate clikgate = client(r);
    try {
      Map<String, Object> params = new LinkedHashMap<>();
      params.put("destination_url", "https://example.com/a");
      for (String key : new String[] {"", "two words", "line\r\nbreak", "new\nline", "tab\there", "nul\u0000", "del\u007f", "caf\u00e9", repeat("k", 256)}) {
        InvalidRequestException e =
            assertThrows(InvalidRequestException.class, () -> clikgate.links().create(params, RequestOptions.builder().idempotencyKey(key).build()));
        assertEquals("invalid_argument", e.getCode());
        assertEquals("idempotency_key", e.getParam());
        assertNull(e.getHttpStatus());
      }
      assertTrue(r.requests.isEmpty());
      clikgate.links().create(params, RequestOptions.builder().idempotencyKey(repeat("k", 255)).build());
      assertEquals(repeat("k", 255), r.requests.get(0).getHeaders().get("Idempotency-Key"));
    } finally {
      clikgate.close();
    }
  }

  @Test
  void aDotPathIdIsRefusedBeforeAnythingIsSent() {
    ClientTest.Recorder r = new ClientTest.Recorder();
    r.status = 200;
    r.body = "{\"object\":\"link\",\"id\":\"lnk_1\"}";
    Clikgate clikgate = client(r);
    try {
      for (String id : new String[] {".", ".."}) {
        assertEquals("invalid_argument", assertThrows(InvalidRequestException.class, () -> clikgate.links().get(id)).getCode());
        assertEquals("invalid_argument", assertThrows(InvalidRequestException.class, () -> clikgate.api().adConnections().deleteAdConnection(id)).getCode());
      }
      assertTrue(r.requests.isEmpty());
      clikgate.links().get("...");
      assertEquals(1, r.requests.size());
    } finally {
      clikgate.close();
    }
  }

  @Test
  void theBuiltInTransportRefusesAHeaderWithALineBreak() throws Exception {
    try (ServerSocket server = new ServerSocket(0, 16, InetAddress.getLoopbackAddress())) {
      SocketTransport transport = SocketTransport.noProxy();
      String url = "http://127.0.0.1:" + server.getLocalPort() + "/v1/links";
      String[][] bad = {{"Idempotency-Key", "a\r\nX-Injected: 1"}, {"X-Bad\r\nX-Injected", "1"}, {"X-Nul", "a\u0000b"}, {"X Space", "1"}, {"", "1"}};
      for (String[] header : bad) {
        TransportRequest request = new TransportRequest("POST", url, Collections.singletonMap(header[0], header[1]), new byte[0], Duration.ofSeconds(2));
        InvalidRequestException e = assertThrows(InvalidRequestException.class, () -> transport.send(request));
        assertEquals("invalid_argument", e.getCode());
      }
      // Nothing of a refused request was written: each connection was opened, then closed with no byte sent
      server.setSoTimeout(2000);
      for (int i = 0; i < bad.length; i++) {
        try (Socket accepted = server.accept()) {
          accepted.setSoTimeout(2000);
          assertEquals(-1, accepted.getInputStream().read());
        }
      }
    }
  }
}
