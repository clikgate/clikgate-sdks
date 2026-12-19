package com.clikgate.messages;

import static com.clikgate.messages.Wire.json;
import static com.clikgate.messages.Wire.map;
import static com.clikgate.messages.Wire.maps;
import static com.clikgate.messages.Wire.repeat;
import static com.clikgate.messages.Wire.vectors;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.Clikgate;
import com.clikgate.exception.ClikgateException;
import com.clikgate.exception.MissingVariablesException;
import com.clikgate.signing.ContentChecks;
import com.clikgate.signing.SigningRules;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;

/** The text rules on a message's content, and filling, next to what the conformance suite covers. */
class ContentTest {
  private static final Clikgate CLIKGATE = Clikgate.builder().apiKey(Wire.API_KEY).shutdownHooks(false).logger(new Wire.Lines()).signing(s -> s.env(Collections.<String, String>emptyMap())).build();
  private static final Messages MESSAGES = CLIKGATE.messages();
  private static final FillVariable NAME = FillVariable.text("first_name");

  @AfterAll
  static void close() {
    CLIKGATE.close();
  }

  private static SendRequest request(Map<String, Object> item) {
    String channel = (String) item.get("channel");
    return SendRequest.read(
        json(
            "id", "srq_1", "protocol", 1, "livemode", false, "channel", channel, "customer_id", "user_1", "expires_at", "2030-01-01T00:00:00Z", "variable_style", item.get("variable_style"),
            "variables", item.get("variables"), channel, item.get("content")));
  }

  private static String check(Map<String, Object> settings, Map<String, Object> item) {
    SendRequest request = request(item);
    assertNotNull(request, item.get("id") + " can be read");
    ContentChecks checks = ContentChecks.of(SigningRules.fromMap(settings));
    assertNotNull(checks);
    return ContentRules.refused(checks, request);
  }

  @Test
  void contentCases() {
    Map<String, Object> file = vectors("message-content-cases.json");
    List<Map<String, Object>> cases = maps(file.get("cases"));
    List<String> wrong = new ArrayList<>();
    for (Map<String, Object> item : cases) {
      String code = check(map(map(file.get("settings")).get(item.get("settings"))), item);
      if (!String.valueOf(item.get("code")).equals(String.valueOf(code))) wrong.add(item.get("id") + ": " + code + ", not " + item.get("code"));
    }
    assertEquals(Collections.emptyList(), wrong);
    assertTrue(cases.size() >= 90);
  }

  @Test
  void fillCases() {
    List<Map<String, Object>> cases = maps(vectors("message-fill-cases.json").get("cases"));
    List<String> wrong = new ArrayList<>();
    for (Map<String, Object> item : cases) {
      String filled = null;
      List<String> missing = null;
      try {
        filled = MessagesSteps.fill(MESSAGES, item);
      } catch (MissingVariablesException e) {
        missing = e.getNames();
      }
      if (item.get("missing") != null ? !item.get("missing").equals(missing) : !String.valueOf(item.get("filled")).equals(filled)) wrong.add(item.get("id") + ": " + filled + " " + missing);
    }
    assertEquals(Collections.emptyList(), wrong);
    assertTrue(cases.size() >= 80);
  }

  private static void inTime(String what, Runnable work) {
    long from = System.nanoTime();
    work.run();
    long took = (System.nanoTime() - from) / 1_000_000;
    assertTrue(took < 5000, what + " took " + took + " ms");
  }

  @Test
  void theTextRulesTakeALongEmailInReasonableTime() {
    Map<String, Object> settings = map(vectors("message-content-cases.json").get("settings"));
    List<Object> variables = Collections.singletonList(Wire.firstName());
    String html = repeat("<table><tr><td style=\"color:#333\">Hi {{first_name}}, your order number 12 is on its way &amp; will be there soon.</td></tr></table>", 800);
    inTime("a long email", () -> assertNull(check(map(settings.get("own")), json("channel", "email", "variable_style", "{{ }}", "variables", variables, "content", json("subject", "Hello", "html", html)))));
    // Markup that is never closed is read once, not again from every place it starts at
    for (String piece : new String[] {"<", "<a ", "<!--", "<a href=\"", "&#", "{{", "<style>", "\u0001", "://"}) {
      inTime(piece, () -> check(map(settings.get("built_in")), json("channel", "email", "variable_style", "{{ }}", "variables", variables, "content", json("subject", "Hello", "html", repeat(piece, 20_000)))));
    }
  }

  private static String fill(String content, Map<String, ?> values, FillFormat format, FillVariable... variables) {
    return MESSAGES.fill(content, values, FillOptions.of(format).variables(variables).style(VariableStyle.of("{{ }}")));
  }

  private static String one(Object value) {
    return fill("{{first_name}}", Collections.singletonMap("first_name", value), FillFormat.TEXT, NAME.fallback("-"));
  }

  @Test
  void wholeNumbersOnly() {
    assertEquals("12", one(12));
    assertEquals("-3", one(-3L));
    assertEquals("7", one((short) 7));
    assertEquals("12345678901234567890", one(new BigInteger("12345678901234567890")));
    Object[] refused = {1.5, 2.0, 1f, Double.NaN, Double.POSITIVE_INFINITY, new BigDecimal("1.50"), true, 'a', new String[] {"a"}, Collections.singletonList("a"), new HashMap<String, String>(), new Date(), null};
    for (Object value : refused) assertEquals("-", one(value), String.valueOf(value == null ? null : value.getClass()));
    assertEquals("", fill("{{first_name}}", null, FillFormat.TEXT, NAME.fallback("")));
  }

  @Test
  void whatCleaningRemovesMustNotHideALink() {
    for (String value : new String[] {"www\u202e.bad.example", "https:\u2066//bad.example", "www\u0000.bad.example", "http:\u0085//bad.example", "WWW\u007f.bad.example", "www\u2028.bad.example", "bad.com"}) {
      for (FillFormat format : new FillFormat[] {FillFormat.HTML, FillFormat.TEXT, FillFormat.LINE}) {
        assertEquals("-", fill("{{first_name}}", Collections.singletonMap("first_name", value), format, NAME.fallback("-")), format + " " + value);
      }
    }
  }

  @Test
  void aValueThatLooksLikeAVariableOrAPatternIsText() {
    Map<String, Object> values = json("a", "{{b}}", "b", "$&$1$`\\1{{a}}");
    assertEquals("{{b}}$&$1$`\\1{{a}}", fill("{{a}}{{b}}", values, FillFormat.TEXT, FillVariable.text("a"), FillVariable.text("b")));
    assertEquals("{{b}}", fill("{{a}}b}}", json("a", "{{", "b", "x"), FillFormat.TEXT, FillVariable.text("a"), FillVariable.text("b")));
    FillOptions percent = FillOptions.of(FillFormat.TEXT).variables(FillVariable.text("a"), FillVariable.text("b")).style(VariableStyle.of("% %"));
    assertEquals("%b%", MESSAGES.fill("%a%b%", json("a", "%", "b", "x"), percent));
  }

  /** {@code content} as HTML with one value for {@code {{a}}}, whose fallback is "-". */
  private static String html(String content, String value) {
    return fill(content, Collections.singletonMap("a", value), FillFormat.HTML, FillVariable.text("a").fallback("-"));
  }

  @Test
  void aValueCannotFinishATagOrACharacterReference() {
    assertEquals("&lt;!--", html("<{{a}}", "!--"));
    assertEquals("&lt;/b", html("</{{a}}", "b"));
    assertEquals("&amp;#46;com", html("&{{a}}", "#46;com"));
    assertEquals("&amp;#x46;", html("&#x{{a}}", "46;"));
    assertEquals("&amp;lt;", html("&l{{a}}", "t;"));
    assertEquals("&amp;-;", html("&{{a}};", "www.bad.example"), "the fallback neither");
    assertEquals("a / b &amp; c #1c", html("a / b &amp; c #1{{a}}", "c"));
    assertEquals("<{{a}}", fill("<{{b}}", Collections.singletonMap("b", "{{a}}"), FillFormat.TEXT, FillVariable.text("b")));
    assertEquals("- -", html("{{a}} {{a}}", "https://bad.example"));
    // Two variables: the second begins where the first ended
    FillVariable b = FillVariable.text("b").fallback("-");
    assertEquals("&lt;xy", fill("<{{a}}{{b}}", json("a", "x", "b", "y"), FillFormat.HTML, FillVariable.text("a"), b));
  }

  @Test
  void inHtmlATextStandsInTextOrAQuotedAltOrTitle() {
    for (String content : new String[] {"<p>{{a}}</p>", "<img alt=\"{{a}}\">", "<img src=x alt = 'Hi {{a}}'/>", "<a TITLE=\"{{a}}\" href=\"https://shop.example\">x</a>", "<style>p{}</style>{{a}}", "a < b {{a}}"}) {
      assertTrue(html(content, "Ada").contains("Ada"), content);
    }
    for (String content :
        new String[] {
          "<img alt={{a}}>", "<img title=x{{a}}>", "<a href=\"{{a}}\">x</a>", "<p style=\"{{a}}\">x</p>", "<p {{a}}>x</p>", "<p{{a}}>x</p>", "<p {{a}}=\"x\">x</p>", "<p>x</p {{a}}>", "<p>x</p title=\"{{a}}\">", "<!DOCTYPE {{a}}>",
          "<?xml {{a}}?>", "</ {{a}}>", "<style>{{a}}</style>", "<script>{{a}}</script>", "<script>{{a}}", "<img alt=\"x\" {{a}}", "<img alt=\"x\" class=\"{{a}}\" title=\"y\">"
        }) {
      assertFalse(html(content, "Ada").contains("Ada"), content);
      assertFalse(html("<p>{{a}}</p>" + content, "Ada").contains("Ada"), "everywhere in the content: " + content);
    }
    assertEquals("<p -=\"1\">", html("<p {{a}}=\"1\">", "onclick"));
  }

  @Test
  void aValueInACommentMustNotEndIt() {
    for (String open : new String[] {"<!--[if mso]>Hi {{a}}<![endif]-->", "<!--{{a}}", "<!--{{a}}-->"}) {
      for (String value : new String[] {"Ada", "Ada-Lu", "a!", "a&gt;"}) assertEquals(open.replace("{{a}}", value.replace("&", "&amp;")), html(open, value), open + value);
      for (String value : new String[] {"-->", "--!>", "a--b", "-", "-a", "!a", "a-", ">-", "-\u202e-", "a-\u0000-b", "\u202e-a", "!>"}) {
        assertEquals(open.replace("{{a}}", "x"), fill(open, Collections.singletonMap("a", value), FillFormat.HTML, FillVariable.text("a").fallback("x")), open + value);
      }
    }
    assertEquals("<p>-</p><!----->", html("<p>{{a}}</p><!--{{a}}-->", "a--b"), "everywhere in the content, and a fallback isn't judged");
    assertEquals("<p>a--b</p><!-- x -->", html("<p>{{a}}</p><!-- x -->", "a--b"));
  }

  @Test
  void linksNextToAnotherScriptAndIpv4Addresses() {
    for (String value :
        new String[] {"bad.com\u0436", "bad.com\u4e2d", "\u4e2dbad.com", "\u0436 bad.com\u0436/x", "192.0.2.7", "192.0.2.7:8080", "192.0.2.7/pay", "see 192.0.2.7.", "(192.0.2.7)", "\u4e2d192.0.2.7\u4e2d", "\uff11\uff19\uff12.0.2.7", "192.0\u202e.2.7", "0.0.0.0"}) {
      assertEquals("-", html("{{a}}", value), value);
    }
    for (String value : new String[] {"2.5", "10.30", "1.2.3", "v1.2.3.4", "1.2.3.4.5", "256.1.1.1", "1.250.000.000", "01.2.3.4", "1.2.3.4a", "a.1.2.3.4", "\u0418\u0432\u0430\u043d", "\u00c9lodie", "\u4e2d\u6587"}) {
      assertEquals(value, html("{{a}}", value), value);
    }
    FillVariable[] both = {FillVariable.text("a").fallback("-"), FillVariable.text("b").fallback("-")};
    assertEquals("--", fill("{{a}}{{b}}", json("a", "192.0", "b", ".2.7"), FillFormat.TEXT, both));
    assertEquals("--", fill("{{a}}{{b}}", json("a", "bad.com", "b", "\u0436"), FillFormat.TEXT, both).replace("-\u0436", "--"));
  }

  @Test
  void theErrorsHoldNamesOnly() {
    MissingVariablesException error =
        assertThrows(
            MissingVariablesException.class,
            () -> fill("Dear {{first_name}}, your balance is {{balance}} and {{first_name}}", json("first_name", "https://secret.example", "balance", 1.5), FillFormat.HTML, NAME, FillVariable.text("balance")));
    assertEquals(Arrays.asList("first_name", "balance"), error.getNames());
    assertEquals("missing_variable", error.getCode());
    assertNull(error.getHttpStatus());
    StringWriter trace = new StringWriter();
    error.printStackTrace(new PrintWriter(trace));
    for (String shown : new String[] {error.getMessage(), error.toString(), trace.toString()}) {
      assertFalse(shown.contains("secret.example") || shown.contains("Dear") || shown.contains("1.5"), shown);
    }
    Runnable[] wrong = {
      () -> MESSAGES.fill("x", null, (FillFormat) null), () -> MESSAGES.fill(null, null, FillFormat.TEXT), () -> VariableStyle.of("<>"), () -> FillFormat.of("markdown"), () -> fill("x", null, FillFormat.TEXT, (FillVariable) null)
    };
    for (Runnable run : wrong) assertEquals("invalid_argument", assertThrows(ClikgateException.class, run::run).getCode());
  }

  @Test
  void aRequestWithHalfOfACharacterCannotBeRead() {
    assertNotNull(request(json("channel", "sms", "variable_style", "{{ }}", "variables", new ArrayList<>(), "content", json("text", "Hi \ud83d\ude00"))));
    assertNull(request(json("channel", "sms", "variable_style", "{{ }}", "variables", new ArrayList<>(), "content", json("text", "Hi \ud800"))));
  }

  @Test
  void lookingForLinksThatValuesMakeTakesALongContentInReasonableTime() {
    FillVariable[] variables = new FillVariable[200];
    Map<String, Object> values = new HashMap<>();
    Map<String, Object> addresses = new HashMap<>();
    Map<String, Object> hebrew = new HashMap<>();
    List<String> every = new ArrayList<>();
    for (int i = 0; i < variables.length; i++) {
      String name = "v" + i;
      variables[i] = FillVariable.text(name).fallback("-");
      values.put(name, i % 2 == 0 ? "bad" : ".com");
      addresses.put(name, repeat("a.b@", 250));
      hebrew.put(name, repeat("\u05d0\u3002", 500));
      every.add("{{" + name + "}}");
    }
    inTime("one piece", () -> assertEquals(repeat("-", 8000), fill(repeat(String.join("", every), 40), values, FillFormat.HTML, variables)));
    StringBuilder pieces = new StringBuilder();
    for (int i = 0; i < 20_000; i++) pieces.append(every.get(i % 200)).append(every.get((i * 7 + 1) % 200)).append('/').append(i).append(' ');
    inTime("many pieces", () -> assertFalse(fill(pieces.toString(), values, FillFormat.TEXT, variables).contains("bad.com")));
    inTime("long values", () -> fill(String.join("", every), addresses, FillFormat.TEXT, variables));
    inTime("tags that are never closed", () -> fill(repeat("<b {{v0}}", 20_000), values, FillFormat.HTML, variables));
    inTime("comments", () -> fill(repeat("<!--{{v0}}-->", 20_000), values, FillFormat.HTML, variables));
    inTime("a reference that never ends", () -> fill(repeat("&" + repeat("a", 5_000) + "{{v0}}", 100) + "&" + repeat("a", 500_000) + "{{v0}}", values, FillFormat.HTML, variables));
    inTime("attributes", () -> fill("<b " + repeat("title=\"{{v0}}\" ", 20_000), values, FillFormat.HTML, variables));
    inTime("another script", () -> fill(String.join("\u3002", every), hebrew, FillFormat.TEXT, variables));
    // Each piece has its turn after the one before it made a value count as missing
    StringBuilder chain = new StringBuilder();
    for (int i = 0; i < 199; i++) chain.append(every.get(i)).append(every.get(i + 1)).append(' ');
    inTime("a chain", () -> fill(repeat(chain.toString(), 100), values, FillFormat.TEXT, variables));
  }

  @Test
  void longRunsOfSpacesTakeNoTime() {
    String spaces = repeat(" ", 2_000_000);
    inTime("spaces", () -> {
      fill("{{first_name}}", Collections.singletonMap("first_name", "a" + spaces + "b"), FillFormat.TEXT, NAME.fallback("-"));
      fill("{{" + spaces, null, FillFormat.TEXT, NAME);
      fill(repeat("{{ ", 500_000), null, FillFormat.TEXT, NAME);
    });
  }
}
