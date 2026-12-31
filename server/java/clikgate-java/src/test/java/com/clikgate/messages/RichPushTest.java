package com.clikgate.messages;

import static com.clikgate.messages.Wire.map;
import static com.clikgate.messages.Wire.maps;
import static com.clikgate.messages.Wire.vectors;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.internal.Json;
import java.io.IOException;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

/** Rich push from your own server: the shared vectors (conformance/vectors/rich-push-cases.json), the helper and the printed form. */
class RichPushTest {
  private static final List<Map<String, Object>> CASES = maps(vectors("rich-push-cases.json").get("cases"));

  /** The value as JSON reads it back: numbers as the parser gives them, maps compared without their order. */
  private static @Nullable Object asJson(@Nullable Object value) {
    try {
      return map(Json.parse(Json.write(Collections.singletonMap("v", value)))).get("v");
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  private static @Nullable Map<String, Object> helperWire(@Nullable RichPushData d) {
    if (d == null) return null;
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("data", d.getData());
    out.put("data_only", d.isDataOnly());
    out.put("apns", d.getApns());
    out.put("collapse_id", d.getCollapseId());
    out.put("expires_at", d.getExpiresAt());
    return out;
  }

  private static PushMessage push(@Nullable RichPush rich) {
    SendRequest request = SendRequest.read(map(CASES.get(0).get("request")));
    assertNotNull(request);
    return new PushMessage(request, null, new PushContent(null, "Hi", "Hi", null, null, rich));
  }

  @Test
  void thereAreCases() {
    assertTrue(CASES.size() >= 30);
  }

  @TestFactory
  List<DynamicTest> theSharedVectors() {
    DynamicTest[] out = new DynamicTest[CASES.size()];
    for (int i = 0; i < out.length; i++) {
      Map<String, Object> c = CASES.get(i);
      String id = (String) c.get("id");
      out[i] =
          DynamicTest.dynamicTest(
              id,
              () -> {
                SendRequest request = SendRequest.read(map(c.get("request")));
                assertNotNull(request, id);
                Filler filler = new Filler(request.variables, map(c.get("values")), request.style);
                PushContent content = (PushContent) request.fill(filler);
                assertEquals(Collections.emptyList(), filler.missing(), id);
                RichPush rich = content.getRich();
                assertEquals(c.get("rich"), asJson(rich == null ? null : rich.toMap()), id + ": rich");
                assertEquals(c.get("helper"), asJson(helperWire(RichPush.data(request.message(null, content)))), id + ": helper");
              });
    }
    return Arrays.asList(out);
  }

  @Test
  void cgXIsWrittenByHand() {
    Map<String, Object> values = new TreeMap<>();
    values.put("reward_amount", "a\"b\\c é <&/>");
    values.put("ends_at", 5L);
    assertEquals("{\"ends_at\":5,\"reward_amount\":\"a\\\"b\\\\c é <&/>\"}", RichPush.valuesJson(values));
    assertEquals("{}", RichPush.valuesJson(Collections.<String, Object>emptyMap()));
  }

  @Test
  void aPlainPushHasNoRichData() {
    PushMessage plain = push(null);
    assertNull(plain.getPush().getRich());
    assertNull(RichPush.data(plain));
  }

  @Test
  void aMissingValueSkipsTheMessageAsInAnyOtherField() {
    SendRequest request = SendRequest.read(map(CASES.get(3).get("request")));
    assertNotNull(request);
    Filler filler = new Filler(request.variables, Collections.<String, Object>emptyMap(), request.style);
    request.fill(filler);
    assertEquals(Arrays.asList("due_at", "amount_due"), filler.missing());
  }

  @Test
  void valuesAreNeverPrinted() {
    RichPush rich = new RichPush("iam_1", 1, null, "pug_1", "countdown", true, Collections.<String, Object>singletonMap("reward_amount", "secret amount"), null);
    PushMessage message = push(rich);
    RichPushData data = RichPush.data(message);
    assertNotNull(data);
    for (Object shown : new Object[] {rich, message.getPush(), message, data}) assertFalse(String.valueOf(shown).contains("secret"));
  }
}
