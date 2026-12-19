package com.clikgate.messages;

import com.clikgate.ClikgateLogger;
import com.clikgate.internal.Json;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** What the tests of this package share: JSON, the vectors, a logger that keeps its lines, and send requests. */
final class Wire {
  private Wire() {}

  static final String API_KEY = "cg_test_messagesunit00";

  static Map<String, Object> json(Object... pairs) {
    Map<String, Object> out = new LinkedHashMap<>();
    for (int i = 0; i + 1 < pairs.length; i += 2) out.put((String) pairs[i], pairs[i + 1]);
    return out;
  }

  @SuppressWarnings("unchecked")
  static Map<String, Object> map(Object value) {
    return (Map<String, Object>) value;
  }

  static List<Map<String, Object>> maps(Object value) {
    List<Map<String, Object>> out = new ArrayList<>();
    for (Object item : (List<?>) value) out.add(map(item));
    return out;
  }

  static Map<String, Object> vectors(String name) {
    try {
      return map(Json.parse(Files.readAllBytes(new File("../../conformance/vectors/" + name).toPath())));
    } catch (IOException e) {
      throw new IllegalStateException("can't read the vector file " + name, e);
    }
  }

  /** The text of a key that only the vectors have. */
  static String testKey() {
    for (Map<String, Object> key : maps(vectors("signing/keys.json").get("keys"))) {
      if (!"ed25519 test key 1".equals(key.get("name"))) continue;
      StringBuilder out = new StringBuilder();
      for (Object part : (List<?>) key.get("secret_parts")) out.append(part);
      return out.toString();
    }
    throw new IllegalStateException("no such key");
  }

  /** {@code times} of {@code text}. */
  static String repeat(String text, int times) {
    StringBuilder out = new StringBuilder(text.length() * times);
    for (int i = 0; i < times; i++) out.append(text);
    return out.toString();
  }

  static Map<String, Object> firstName() {
    return json("name", "first_name", "source", "server", "kind", "text", "fallback", "there");
  }

  static Map<String, Object> sms(String id) {
    return json(
        "object", "send_request", "id", id, "protocol", 1, "livemode", false, "channel", "sms", "customer_id", "user_8841", "flow_id", "flw_1", "step_id", "stp_1", "purpose", "service",
        "created_at", "2026-10-26T11:59:00Z", "expires_at", "2099-01-01T00:00:00Z", "variable_style", "{{ }}", "variables", Collections.singletonList(firstName()), "sms",
        json("text", "Hi {{first_name}}"));
  }

  static Map<String, Object> leased(String... ids) {
    List<Object> requests = new ArrayList<>();
    for (String id : ids) requests.add(json("lease_id", "lease_" + (requests.size() + 1), "lease_seconds", 60, "request", sms(id)));
    return json("requests", requests);
  }

  static Map<String, Object> event(Map<String, Object> request) {
    Map<String, Object> object = new LinkedHashMap<>(request);
    object.put("lease_id", "lease_1");
    return json("id", "evt_1", "object", "event", "type", "send_request.created", "livemode", false, "data", json("object", object));
  }

  /** Keeps every line. */
  static final class Lines implements ClikgateLogger {
    final List<String[]> lines = Collections.synchronizedList(new ArrayList<String[]>());

    @Override
    public void warn(String code, String message) {
      lines.add(new String[] {"warn", code, message});
    }

    @Override
    public void error(String code, String message) {
      lines.add(new String[] {"error", code, message});
    }

    @Override
    public void info(String code, String message) {
      lines.add(new String[] {"info", code, message});
    }

    @Override
    public void debug(String code, String message) {
      lines.add(new String[] {"debug", code, message});
    }

    List<String> codes() {
      List<String> out = new ArrayList<>();
      synchronized (lines) {
        for (String[] line : lines) {
          if (line[1].startsWith("messages_")) out.add(line[1]);
        }
      }
      return out;
    }

    String all() {
      StringBuilder out = new StringBuilder();
      synchronized (lines) {
        for (String[] line : lines) out.append(String.join(" ", line)).append('\n');
      }
      return out.toString();
    }
  }
}
