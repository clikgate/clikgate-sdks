package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.ClikgateException;
import com.clikgate.exception.InvalidRequestException;
import com.clikgate.exception.MissingVariablesException;
import com.clikgate.exception.PermissionException;
import com.clikgate.exception.PrivateModeFieldRejectedException;
import com.clikgate.exception.RateLimitException;
import com.clikgate.exception.ServerException;
import com.clikgate.http.Clock;
import com.clikgate.http.RequestOptions;
import com.clikgate.internal.Core;
import com.clikgate.internal.Json;
import com.clikgate.messages.MessagesSteps;
import com.clikgate.model.LinkUpdateResult;
import com.clikgate.model.Provider;
import com.clikgate.model.QrCode;
import com.clikgate.model.WireObject;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.math.BigDecimal;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;

/**
 * The Java conformance runner (server/conformance/README.md, "Runner protocol"): starts the shared mock server,
 * runs every case for language "java" and lets the mock judge each one.
 *
 * <pre>mvn -pl clikgate-java test -Dconformance=true -Dtest=ConformanceTest [-Dconformance.filter=retries]</pre>
 */
@EnabledIfSystemProperty(named = "clikgate.conformance", matches = "true")
class ConformanceTest {
  private String base = "";

  @SuppressWarnings("unchecked")
  private static Map<String, Object> map(Object o) {
    return o instanceof Map ? (Map<String, Object>) o : new LinkedHashMap<String, Object>();
  }

  @SuppressWarnings("unchecked")
  private static List<Object> list(Object o) {
    return o instanceof List ? (List<Object>) o : new ArrayList<Object>();
  }

  private Object control(String path, Object body) throws Exception {
    HttpURLConnection c = (HttpURLConnection) new URL(base + "/__control" + path).openConnection(Proxy.NO_PROXY);
    c.setConnectTimeout(60_000);
    c.setReadTimeout(60_000);
    if (body != null) {
      c.setRequestMethod("POST");
      c.setDoOutput(true);
      c.setRequestProperty("content-type", "application/json");
      try (OutputStream out = c.getOutputStream()) {
        out.write(Json.write(body));
      }
    }
    int status = c.getResponseCode();
    InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
    ByteArrayOutputStream buf = new ByteArrayOutputStream();
    byte[] b = new byte[8192];
    for (int n; (n = in.read(b)) > 0; ) {
      buf.write(b, 0, n);
    }
    if (status != 200) {
      throw new IllegalStateException("control " + path + ": HTTP " + status + " " + buf);
    }
    return Json.parse(buf.toByteArray());
  }

  private static Object decode(Object v) {
    if (v instanceof List) {
      List<Object> out = new ArrayList<>();
      for (Object o : (List<?>) v) {
        out.add(decode(o));
      }
      return out;
    }
    if (v instanceof Map) {
      Map<?, ?> m = (Map<?, ?>) v;
      if (m.size() == 1) {
        Map.Entry<?, ?> e = m.entrySet().iterator().next();
        String k = String.valueOf(e.getKey());
        String x = String.valueOf(e.getValue());
        switch (k) {
          case "$decimal":
            return new BigDecimal(x);
          case "$float":
            return Double.valueOf(x);
          case "$bigint":
            return Long.valueOf(x);
          case "$datetime":
            return Instant.parse(x);
          case "$bytes_base64":
            return Base64.getDecoder().decode(x);
          default:
            break;
        }
      }
      Map<String, Object> out = new LinkedHashMap<>();
      for (Map.Entry<?, ?> e : m.entrySet()) {
        out.put(String.valueOf(e.getKey()), decode(e.getValue()));
      }
      return out;
    }
    return v;
  }

  static Map<String, Object> serialiseError(Throwable e) {
    Map<String, Object> m = new LinkedHashMap<>();
    if (e instanceof ClikgateException) {
      ClikgateException c = (ClikgateException) e;
      m.put("class", Core.canonical(c));
      m.put("code", c.getCode());
      m.put("http_status", c.getHttpStatus());
      m.put("param", c.getParam());
      m.put("request_id", c.getRequestId());
      m.put("type", c.getType());
      m.put("retry_after", c instanceof RateLimitException ? ((RateLimitException) c).getRetryAfter() : c instanceof ServerException ? ((ServerException) c).getRetryAfter() : null);
      m.put("field", c instanceof PrivateModeFieldRejectedException ? ((PrivateModeFieldRejectedException) c).getField() : null);
      m.put("index", c instanceof InvalidRequestException ? ((InvalidRequestException) c).getIndex() : null);
      m.put("allowed", c instanceof InvalidRequestException ? ((InvalidRequestException) c).getAllowed() : null);
      m.put("doc_url", c instanceof InvalidRequestException ? ((InvalidRequestException) c).getDocUrl() : null);
      m.put("required_plan", c instanceof PermissionException ? ((PermissionException) c).getRequiredPlan() : null);
      m.put("limit", c instanceof PermissionException ? ((PermissionException) c).getLimit() : null);
      m.put("names", c instanceof MissingVariablesException ? ((MissingVariablesException) c).getNames() : null);
      m.put("message", c.getMessage());
    } else {
      m.put("class", e.getClass().getSimpleName());
      m.put("code", null);
      m.put("message", String.valueOf(e.getMessage()));
    }
    return m;
  }

  static Goal goal(Map<String, Object> a) {
    Goal.Builder b = Goal.builder();
    b.reference((String) a.get("reference"));
    b.clickId((String) a.get("click_id"));
    b.code((String) a.get("code"));
    b.rawValue(a.get("value"));
    b.currency((String) a.get("currency"));
    if (a.get("provider") != null) {
      b.provider(Provider.fromString((String) a.get("provider")));
    }
    b.isFirst((Boolean) a.get("is_first"));
    b.label((String) a.get("label"));
    b.keptBy((String) a.get("kept_by"));
    b.browserEngine((String) a.get("browser_engine"));
    b.platform((String) a.get("platform"));
    b.hashedEmail((String) a.get("hashed_email"));
    b.hashedPhoneE164((String) a.get("hashed_phone_e164"));
    b.hashedPhoneDigits((String) a.get("hashed_phone_digits"));
    b.rawOccurredAt(a.get("occurred_at"));
    b.metadata(a.get("metadata") == null ? null : map(a.get("metadata")));
    b.consent(a.get("consent") == null ? null : map(a.get("consent")));
    if (a.get("extra") != null) {
      for (Map.Entry<String, Object> e : map(a.get("extra")).entrySet()) {
        b.extra(e.getKey(), e.getValue());
      }
    }
    return b.build();
  }

  static PaymentConfirmParams payment(Map<String, Object> a) {
    PaymentConfirmParams.Builder b =
        PaymentConfirmParams.builder()
            .provider(a.get("provider") == null ? null : Provider.fromString((String) a.get("provider")))
            .reference((String) a.get("reference"))
            .status((String) a.get("status"))
            .rawAmount(a.get("amount"))
            .rawAmountMinor(a.get("amount_minor"))
            .currency((String) a.get("currency"))
            .rawOccurredAt(a.get("occurred_at"))
            .rawAliases(a.get("aliases") == null ? null : list(a.get("aliases")))
            .clickId((String) a.get("click_id"))
            .goal((String) a.get("goal"))
            .test((Boolean) a.get("test"))
            .customerId((String) a.get("customer_id"));
    if (a.get("extra") != null) {
      for (Map.Entry<String, Object> e : map(a.get("extra")).entrySet()) {
        b.extra(e.getKey(), e.getValue());
      }
    }
    return b.build();
  }

  private static ClickIds.CookieOptions cookie(Map<String, Object> a) {
    ClickIds.CookieOptions o = ClickIds.CookieOptions.defaults();
    if (a.get("days") != null) {
      o = o.days(((Number) a.get("days")).doubleValue());
    }
    if (a.get("secure") != null) {
      o = o.secure((Boolean) a.get("secure"));
    }
    if (a.get("domain") != null) {
      o = o.domain((String) a.get("domain"));
    }
    return o;
  }

  /** The programme as wire JSON, each reward side with its typed {@code amount} (normal units) added. */
  private static Map<String, Object> programWire(com.clikgate.model.ReferralProgram r) {
    Map<String, Object> m = new LinkedHashMap<String, Object>(r.toMap());
    com.clikgate.model.RewardInfo reward = r.getReward();
    if (reward != null) {
      m.put("reward", rewardWire(reward));
    }
    return m;
  }

  /** The referral as wire JSON, each reward side with its typed {@code amount} (normal units) added. */
  private static Map<String, Object> referralWire(com.clikgate.model.Referral r) {
    Map<String, Object> m = new LinkedHashMap<String, Object>(r.toMap());
    com.clikgate.model.RewardInfo reward = r.getReward();
    if (reward != null) {
      m.put("reward_snapshot", rewardWire(reward));
    }
    return m;
  }

  private static Map<String, Object> rewardWire(com.clikgate.model.RewardInfo reward) {
    Map<String, Object> rw = new LinkedHashMap<String, Object>(reward.toMap());
    com.clikgate.model.RewardInfo.Side[] sides = {reward.getReferrer(), reward.getReferee()};
    String[] keys = {"referrer", "referee"};
    for (int i = 0; i < 2; i++) {
      if (sides[i] != null) {
        Map<String, Object> side = new LinkedHashMap<String, Object>(sides[i].toMap());
        if (sides[i].getAmount() != null) {
          side.put("amount", sides[i].getAmount().toPlainString());
        }
        rw.put(keys[i], side);
      }
    }
    return rw;
  }

  private static Object canonical(Object r) {
    if (r instanceof com.clikgate.model.Referrer) {
      Map<String, Object> m = new LinkedHashMap<String, Object>(((WireObject) r).toMap());
      m.put("created", ((com.clikgate.model.Referrer) r).isCreated());
      return m;
    }
    if (r instanceof com.clikgate.model.Referral) {
      return referralWire((com.clikgate.model.Referral) r);
    }
    if (r instanceof com.clikgate.model.ReferralProgram) {
      return programWire((com.clikgate.model.ReferralProgram) r);
    }
    if (r instanceof com.clikgate.model.Page) {
      Map<String, Object> m = new LinkedHashMap<String, Object>(((WireObject) r).toMap());
      m.put("data", canonical(((com.clikgate.model.Page<?>) r).getData()));
      return m;
    }
    if (r instanceof WireObject) {
      return ((WireObject) r).toMap();
    }
    if (r instanceof List) {
      List<Object> out = new ArrayList<>();
      for (Object o : (List<?>) r) {
        out.add(canonical(o));
      }
      return out;
    }
    if (r instanceof LinkUpdateResult) {
      return ((LinkUpdateResult) r).toMap();
    }
    return r;
  }

  private static LinkCreateParams linkCreate(Map<String, Object> params) {
    LinkCreateParams.Builder b = LinkCreateParams.builder();
    for (Map.Entry<String, Object> e : params.entrySet()) {
      b.extra(e.getKey(), e.getValue());
    }
    return b.build();
  }

  private static LinkUpdateParams linkUpdate(Map<String, Object> params) {
    LinkUpdateParams.Builder b = LinkUpdateParams.builder();
    for (Map.Entry<String, Object> e : params.entrySet()) {
      b.extra(e.getKey(), e.getValue());
    }
    return b.build();
  }

  private static byte[] bytes(Object raw) {
    return raw instanceof byte[] ? (byte[]) raw : String.valueOf(raw).getBytes(StandardCharsets.UTF_8);
  }

  private static String moneyFormat(Object v) {
    if (v instanceof BigDecimal) {
      return Money.formatValue((BigDecimal) v);
    }
    if (v instanceof Number) {
      return Money.formatValue(((Number) v).longValue());
    }
    return Money.formatValue((String) v);
  }

  private Object step(Clikgate client, String call, Map<String, Object> a, long[] now) throws Exception {
    RequestOptions ro = a.get("idempotency_key") != null ? RequestOptions.builder().idempotencyKey((String) a.get("idempotency_key")).build() : RequestOptions.NONE;
    Map<String, Object> params = a.get("params") == null ? new LinkedHashMap<String, Object>() : map(a.get("params"));
    if (call.startsWith("messages.")) {
      return MessagesSteps.step(client, call, a);
    }
    if (call.startsWith("referral_codes.")) {
      return ReferralCodesSteps.step(client, call, a, ro);
    }
    if (call.startsWith("creator_programme.")) {
      return CreatorProgrammeSteps.step(client, call, a, ro);
    }
    switch (call) {
      case "client.mode":
        return Collections.singletonMap("value", client.mode());
      case "goal":
        client.goal((String) a.get("key"), goal(a));
        return null;
      case "goals.send":
        return client.goals().send((String) a.get("key"), goal(a), ro);
      case "goals.send_batch":
        {
          List<GoalBatchEvent> events = new ArrayList<>();
          for (Object o : list(a.get("events"))) {
            Map<String, Object> e = map(o);
            events.add(GoalBatchEvent.of((String) e.get("goal"), goal(e)));
          }
          return client.goals().sendBatch(events);
        }
      case "goals.reverse":
        return client.goals().reverseWith((String) a.get("key"), String.valueOf(a.get("reference")), a.get("value"), (String) a.get("reason"), RequestOptions.NONE);
      case "flush":
        return Collections.singletonMap("value", client.flush(Duration.ofMillis(a.get("timeout_ms") == null ? 10_000 : ((Number) a.get("timeout_ms")).longValue())));
      case "close":
        return Collections.singletonMap("value", client.close(Duration.ofMillis(a.get("timeout_ms") == null ? 10_000 : ((Number) a.get("timeout_ms")).longValue())));
      case "advance_clock":
        now[0] += ((Number) a.get("ms")).longValue();
        return null;
      case "config.get":
        return client.config();
      case "conversions.create":
        return client.conversions().create(params, ro);
      case "conversions.reverse":
        return client.conversions().reverse((String) a.get("id"), params);
      case "links.create":
        return a.get("typed") != null ? client.links().create(linkCreate(params), ro) : client.links().create(params, ro);
      case "links.get":
        return client.links().get((String) a.get("id"));
      case "links.update":
        return a.get("typed") != null ? client.links().update((String) a.get("id"), linkUpdate(params), ro) : client.links().update((String) a.get("id"), params, ro);
      case "links.list":
        {
          List<Object> items = new ArrayList<>();
          Object max = a.get("max_items");
          for (com.clikgate.model.Link l : client.links().list(params)) {
            items.add(l.toMap());
            if (max != null && items.size() >= ((Number) max).intValue()) {
              break;
            }
          }
          return Collections.singletonMap("items", items);
        }
      case "links.list_page":
        return client.links().listPage(params);
      case "links.qr":
        {
          Map<String, Object> q = new LinkedHashMap<>(a);
          q.remove("id");
          QrCode qr = client.links().qr((String) a.get("id"), q);
          Map<String, Object> m = new LinkedHashMap<>();
          m.put("content_type", qr.getContentType());
          m.put("bytes_length", qr.getData().length);
          return m;
        }
      case "clicks.get":
        return client.clicks().get((String) a.get("id"));
      case "webhooks.verify":
        return webhookAs(Webhooks.verify(bytes(a.get("raw_body")), (String) a.get("header"), (String) a.get("secret"), ((Number) a.get("tolerance")).longValue(), ((Number) a.get("now")).longValue()), (String) a.get("as"));
      case "webhooks.verify_any":
        {
          List<String> secrets = new ArrayList<>();
          for (Object o : list(a.get("secrets"))) {
            secrets.add((String) o);
          }
          return Webhooks.verifyAny(bytes(a.get("raw_body")), (String) a.get("header"), secrets, ((Number) a.get("tolerance")).longValue(), ((Number) a.get("now")).longValue());
        }
      case "installations.parse_header": {
        Object v = a.get("value");
        return Collections.singletonMap("value", installationWire(Installation.parseHeader(v instanceof String ? (String) v : null)));
      }
      case "installations.from_request": {
        @SuppressWarnings("unchecked")
        Map<String, Object> headers = (Map<String, Object>) ((Map<String, Object>) a.get("request")).get("headers");
        String value = null;
        int count = 0;
        if (headers != null) {
          for (Map.Entry<String, Object> e : headers.entrySet()) {
            if (e.getKey().equalsIgnoreCase(Installation.HEADER)) {
              value = e.getValue() instanceof String ? (String) e.getValue() : null;
              count++;
            }
          }
        }
        return Collections.singletonMap("value", installationWire(count == 1 ? Installation.parseHeader(value) : null));
      }
      case "click_ids.is_valid":
        return Collections.singletonMap("value", ClickIds.isValid(a.get("id")));
      case "click_ids.from_request":
        {
          Map<String, Object> r = map(a.get("request"));
          return Collections.singletonMap("value", client.clickIds().fromRequest((String) r.get("url"), map(r.get("headers")), (Boolean) a.get("consent")));
        }
      case "click_ids.cookie_header":
        return Collections.singletonMap("value", client.clickIds().cookieHeader((String) a.get("id"), cookie(a)));
      case "click_ids.persist":
        {
          List<String> setCookie = new ArrayList<>();
          for (Object o : list(a.get("existing_set_cookie"))) {
            setCookie.add((String) o);
          }
          client.clickIds().persist((name, value) -> setCookie.add(value), (String) a.get("id"), cookie(a), (Boolean) a.get("consent"));
          return Collections.singletonMap("set_cookie", setCookie);
        }
      case "click_ids.from_payment_metadata":
        return Collections.singletonMap("value", client.clickIds().fromPaymentMetadata(a.get("payload")));
      case "click_ids.context":
        {
          Map<String, Object> r = map(a.get("request"));
          ClickContext c = client.clickIds().context((String) r.get("url"), map(r.get("headers")), (Boolean) a.get("consent"));
          Map<String, Object> out = new LinkedHashMap<>();
          out.put("click_id", c.getClickId());
          out.put("kept_by", c.getKeptBy());
          out.put("browser_engine", c.getBrowserEngine());
          out.put("platform", c.getPlatform());
          return out;
        }
      case "click_ids.keep":
        {
          Map<String, Object> r = map(a.get("request"));
          Map<String, Object> headers = map(r.get("headers"));
          Object rawBody = r.get("body");
          byte[] body = rawBody == null ? new byte[0] : ((String) rawBody).getBytes(StandardCharsets.UTF_8);
          KeepRoute.Response res =
              client
                  .clickIds()
                  .keepRoute(cookie(a))
                  .respond(
                      (String) r.get("method"),
                      name -> {
                        for (Map.Entry<String, Object> e : headers.entrySet()) {
                          if (e.getKey().equalsIgnoreCase(name)) {
                            return String.valueOf(e.getValue());
                          }
                        }
                        return null;
                      },
                      body);
          List<String> setCookie = new ArrayList<>();
          String cacheControl = null;
          String allow = null;
          String location = null;
          for (Map.Entry<String, String> h : res.getHeaders()) {
            if ("Set-Cookie".equalsIgnoreCase(h.getKey())) {
              setCookie.add(h.getValue());
            } else if ("Cache-Control".equalsIgnoreCase(h.getKey())) {
              cacheControl = h.getValue();
            } else if ("Allow".equalsIgnoreCase(h.getKey())) {
              allow = h.getValue();
            } else if ("Location".equalsIgnoreCase(h.getKey())) {
              location = h.getValue();
            }
          }
          Map<String, Object> out = new LinkedHashMap<>();
          out.put("status", res.getStatus());
          out.put("cache_control", cacheControl);
          out.put("set_cookie", setCookie);
          out.put("body", "");
          out.put("location", location);
          if (allow != null) {
            out.put("allow", allow);
          }
          return out;
        }
      case "hash_for_ads":
        {
          HashedIdentifiers h = HashForAds.hash((String) a.get("email"), (String) a.get("phone"));
          Map<String, Object> out = new LinkedHashMap<>();
          if (h.getHashedEmail() != null) {
            out.put("hashed_email", h.getHashedEmail());
          }
          if (h.getHashedPhoneE164() != null) {
            out.put("hashed_phone_e164", h.getHashedPhoneE164());
          }
          if (h.getHashedPhoneDigits() != null) {
            out.put("hashed_phone_digits", h.getHashedPhoneDigits());
          }
          return out;
        }
      case "money.format":
        return Collections.singletonMap("value", moneyFormat(a.get("value")));
      case "identify_user":
        {
          IdentifyUserParams.Builder b = IdentifyUserParams.builder().clickId((String) a.get("click_id"));
          Object inst = a.get("installation");
          if (inst instanceof Map) {
            // the parsed form {app_id, installation_id}: the language's Installation, as the framework helpers give it
            Map<?, ?> m = (Map<?, ?>) inst;
            b.installation(Installation.parseHeader(m.get("app_id") + ":" + m.get("installation_id")));
          } else {
            b.installation((String) inst);
          }
          return client.identifyUser(
              b.appId((String) a.get("app_id"))
                  .installationId((String) a.get("installation_id"))
                  .customerId((String) a.get("customer_id"))
                  .label((String) a.get("label"))
                  .build(),
              ro);
        }
      case "payments.confirm":
        return client.payments().confirm(payment(a), ro);
      case "payments.from":
      case "payments.build":
        {
          PaymentHelperOptions o = PaymentHelperOptions.builder().goal((String) a.get("goal")).clickId((String) a.get("click_id")).customerId((String) a.get("customer_id")).build();
          String g = (String) a.get("gateway");
          Object r = a.get("response");
          if ("payments.build".equals(call)) {
            Map<String, Object> body =
                "paystack".equals(g) ? client.payments().buildFromPaystack(r, o)
                    : "flutterwave".equals(g) ? client.payments().buildFromFlutterwave(r, o)
                    : "monnify".equals(g) ? client.payments().buildFromMonnify(r, o) : client.payments().buildFromStripe(r, o);
            return Collections.singletonMap("value", body);
          }
          return "paystack".equals(g) ? client.payments().fromPaystack(r, o)
              : "flutterwave".equals(g) ? client.payments().fromFlutterwave(r, o)
              : "monnify".equals(g) ? client.payments().fromMonnify(r, o) : client.payments().fromStripe(r, o);
        }
      default:
        return typedStep(client, call, a, params, ro);
    }
  }

  private static @org.jspecify.annotations.Nullable String str(Map<String, Object> a, Map<String, Object> params, String... keys) {
    for (String k : keys) {
      Object v = a.containsKey(k) ? a.get(k) : params.get(k);
      if (v != null) {
        return String.valueOf(v);
      }
    }
    return null;
  }

  private static Instant instantArg(Object v) {
    return v instanceof Instant ? (Instant) v : v == null ? null : Instant.parse(String.valueOf(v));
  }

  private static Object items(Iterable<? extends WireObject> it, Object max) {
    List<Object> items = new ArrayList<>();
    for (WireObject o : it) {
      items.add(canonical(o));
      if (max != null && items.size() >= ((Number) max).intValue()) {
        break;
      }
    }
    return Collections.singletonMap("items", items);
  }

  @SuppressWarnings("unchecked")
  private static ListCustomersParams customerQuery(Map<String, Object> q, boolean withCursor) {
    ListCustomersParams.Builder b = ListCustomersParams.builder()
        .customerId(str(q, q, "customer_id"))
        .viewId(str(q, q, "view_id"))
        .sort(str(q, q, "sort"));
    if (q.get("limit") != null) b.limit(((Number) q.get("limit")).intValue());
    if (withCursor) b.cursor(str(q, q, "cursor"));
    if (q.get("filters") != null) b.filters(customerFilters(map(q.get("filters"))));
    return b.build();
  }

  private static ExportCustomersParams exportQuery(Map<String, Object> q) {
    ExportCustomersParams.Builder b = ExportCustomersParams.builder().customerId(str(q, q, "customer_id")).viewId(str(q, q, "view_id"));
    if (q.get("filters") != null) b.filters(customerFilters(map(q.get("filters"))));
    if (q.get("columns") != null) {
      List<String> cols = new ArrayList<>();
      for (Object o : list(q.get("columns"))) cols.add(String.valueOf(o));
      b.columns(cols);
    }
    return b.build();
  }

  private static @org.jspecify.annotations.Nullable List<String> stringList(Object o) {
    if (!(o instanceof List)) return null;
    List<String> out = new ArrayList<>();
    for (Object x : list(o)) out.add(x == null ? null : String.valueOf(x));
    return out;
  }

  private static @org.jspecify.annotations.Nullable Integer intOrNull(Object o) {
    return o == null ? null : ((Number) o).intValue();
  }

  private static CustomerFilters customerFilters(Map<String, Object> f) {
    CustomerFilters.Builder fb = CustomerFilters.builder();
    for (Map.Entry<String, Object> e : f.entrySet()) {
      Object v = e.getValue();
      List<String> strings = new ArrayList<>();
      for (Object o : list(v)) strings.add(String.valueOf(o));
      String[] arr = strings.toArray(new String[0]);
      switch (e.getKey()) {
        case "status": fb.status(arr); break;
        case "first_channel": fb.firstChannel(arr); break;
        case "campaign_id": fb.campaignId(arr); break;
        case "link_id": fb.linkId(arr); break;
        case "partner_id": fb.partnerId(arr); break;
        case "referrer_id": fb.referrerId(arr); break;
        case "platform": fb.platform(arr); break;
        case "country": fb.country(arr); break;
        case "tag": fb.tag(arr); break;
        case "referred": fb.referred((Boolean) v); break;
        case "app_installed": fb.appInstalled((Boolean) v); break;
        case "segment_id": fb.segmentId((String) v); break;
        case "first_seen_from": fb.firstSeenFrom((String) v); break;
        case "first_seen_to": fb.firstSeenTo((String) v); break;
        case "last_activity_from": fb.lastActivityFrom((String) v); break;
        case "last_activity_to": fb.lastActivityTo((String) v); break;
        case "payments_min": fb.paymentsMin(((Number) v).longValue()); break;
        case "payments_max": fb.paymentsMax(((Number) v).longValue()); break;
        case "paid_min_minor": fb.paidMinMinor(((Number) v).longValue()); break;
        case "paid_max_minor": fb.paidMaxMinor(((Number) v).longValue()); break;
        default: throw new IllegalStateException("runner: unknown filter " + e.getKey());
      }
    }
    return fb.build();
  }

  private static ListReferralsParams referralQuery(Map<String, Object> a, Map<String, Object> p) {
    ListReferralsParams.Builder b = ListReferralsParams.builder()
        .programId(str(a, p, "program_id"))
        .referrerId(str(a, p, "referrer_id"))
        .refereeCustomerId(str(a, p, "referee_customer_id", "referee_customer_user_id"))
        .status(str(a, p, "status"))
        .reason(str(a, p, "reason"))
        .startingAfter(str(a, p, "starting_after"))
        .endingBefore(str(a, p, "ending_before"));
    Object from = a.containsKey("from") ? a.get("from") : p.get("from");
    Object to = a.containsKey("to") ? a.get("to") : p.get("to");
    Object limit = a.containsKey("limit") ? a.get("limit") : p.get("limit");
    b.from(instantArg(from)).to(instantArg(to));
    if (limit != null) {
      b.limit(((Number) limit).intValue());
    }
    return b.build();
  }

  private static Object webhookAs(com.clikgate.model.WebhookEvent ev, @org.jspecify.annotations.Nullable String as) {
    if (as == null) {
      return ev;
    }
    switch (as) {
      case "referral":
        return ev.asReferral();
      case "referrer":
        return ev.asReferrer();
      case "goal_event":
        return ev.asGoalEvent();
      case "install":
        return ev.asInstall();
      case "payment":
        return ev.asPayment();
      case "conversion":
        return ev.asConversion();
      case "device_change":
        return ev.asDeviceChange();
      case "already_referred":
        return ev.asAlreadyReferred();
      case "customer_status_change":
        return ev.asCustomerStatusChange();
      case "segment_membership":
        return ev.asSegmentMembership();
      case "flow_entry":
        return ev.asFlowEntry();
      case "flow_conversion":
        return ev.asFlowConversion();
      case "flow_step_failure":
        return ev.asFlowStepFailure();
      case "flow_action":
        return ev.asFlowAction();
      case "uninstall_check_request":
        return ev.asUninstallCheckRequest();
      case "push_credential":
        return ev.asPushCredential();
      case "send_request_failure":
        return ev.asSendRequestFailure();
      case "creator_reward":
        return ev.asCreatorReward();
      case "creator_commission":
        return ev.asCreatorCommission();
      case "creator":
        return ev.asCreator();
      case "creator_user_link":
        return ev.asCreatorUserLink();
      case "creator_milestone":
        return ev.asCreatorMilestone();
      default:
        throw new IllegalStateException("runner: unknown accessor " + as);
    }
  }

  @SuppressWarnings("unchecked")
  private Object typedStep(Clikgate client, String call, Map<String, Object> a, Map<String, Object> p, RequestOptions ro) throws Exception {
    switch (call) {
      case "referrals.get_or_create_referrer":
        return client.referrals().getOrCreateReferrer(str(a, p, "program_id"),
            GetOrCreateReferrerParams.builder().customerId(str(a, p, "customer_id", "customer_user_id")).appId(str(a, p, "app_id")).displayName(str(a, p, "display_name")).externalCode(str(a, p, "external_code")).code(str(a, p, "code")).build(), ro);
      case "referrals.get_or_create_default_referrer":
        return client.referrals().getOrCreateDefaultReferrer(
            GetOrCreateReferrerParams.builder().customerId(str(a, p, "customer_id", "customer_user_id")).appId(str(a, p, "app_id")).displayName(str(a, p, "display_name")).externalCode(str(a, p, "external_code")).code(str(a, p, "code")).build(), ro);
      case "referrals.pause_program":
        return client.referrals().pauseProgram(str(a, p, "id"), ro);
      case "referrals.resume_program":
        return client.referrals().resumeProgram(str(a, p, "id"), ro);
      case "referrals.archive_program":
        return client.referrals().archiveProgram(str(a, p, "id"), ro);
      case "referrals.restore_program":
        return client.referrals().restoreProgram(str(a, p, "id"), ro);
      case "referrals.make_default_program":
        return client.referrals().makeDefaultProgram(str(a, p, "id"), str(a, p, "app_id"), ro);
      case "referrals.get_referrer":
        return client.referrals().getReferrer(str(a, p, "referrer_id", "id"));
      case "referrals.find_referrer":
        {
          String code = str(a, p, "code");
          return client.referrals().findReferrer(str(a, p, "program_id"), FindReferrerParams.of(str(a, p, "customer_id", "customer_user_id"), code));
        }
      case "referrals.get":
        return client.referrals().get(str(a, p, "referral_id", "id"));
      case "referrals.list":
        return items(client.referrals().list(referralQuery(a, p)), a.get("max_items"));
      case "referrals.list_page":
        return client.referrals().listPage(referralQuery(a, p));
      case "referrals.qualify":
        return client.referrals().qualify(str(a, p, "referral_id", "id"), str(a, p, "reason"), ro);
      case "referrals.disqualify":
        return client.referrals().disqualify(str(a, p, "referral_id", "id"), str(a, p, "reason"), ro);
      case "referrals.complete_step":
        {
          CompleteStepParams.Builder b = CompleteStepParams.builder().goal(str(a, p, "goal")).currency(str(a, p, "currency"));
          Object occurred = a.containsKey("occurred_at") ? a.get("occurred_at") : p.get("occurred_at");
          if (occurred != null) {
            b.occurredAt(instantArg(occurred));
          }
          Object value = a.containsKey("value") ? a.get("value") : p.get("value");
          if (value instanceof BigDecimal) {
            b.value((BigDecimal) value);
          } else if (value instanceof Number) {
            b.value(((Number) value).longValue());
          } else if (value != null) {
            b.value(String.valueOf(value));
          }
          return client.referrals().completeStep(str(a, p, "referral_id", "id"), b.build(), ro);
        }
      case "referrals.import_referrers":
        {
          List<ReferrerImport> rows = new ArrayList<>();
          for (Object o : list(a.containsKey("rows") ? a.get("rows") : p.get("rows"))) {
            Map<String, Object> row = map(o);
            rows.add(ReferrerImport.of(str(row, row, "customer_id", "customer_user_id")).externalCode(str(row, row, "external_code")).displayName(str(row, row, "display_name")));
          }
          return client.referrals().importReferrers(str(a, p, "program_id"), rows, ro);
        }
      case "referrals.block_referrer":
        return client.referrals().blockReferrer(str(a, p, "referrer_id", "id"), str(a, p, "reason"), ro);
      case "referrals.unblock_referrer":
        return client.referrals().unblockReferrer(str(a, p, "referrer_id", "id"), ro);
      case "referrals.update_referrer":
        {
          UpdateReferrerParams.Builder b = UpdateReferrerParams.builder();
          if (a.containsKey("display_name") || p.containsKey("display_name")) {
            b.displayName(str(a, p, "display_name"));
          }
          if (a.containsKey("external_code") || p.containsKey("external_code")) {
            b.externalCode(str(a, p, "external_code"));
          }
          Object optOut = a.containsKey("leaderboard_opt_out") ? a.get("leaderboard_opt_out") : p.get("leaderboard_opt_out");
          if (optOut instanceof Boolean) {
            b.leaderboardOptOut((Boolean) optOut);
          }
          if (a.containsKey("attributes") || p.containsKey("attributes")) {
            Object attrs = a.containsKey("attributes") ? a.get("attributes") : p.get("attributes");
            b.attributes(attrs == null ? null : map(attrs));
          }
          return client.referrals().updateReferrer(str(a, p, "referrer_id", "id"), b.build(), ro);
        }
      case "privacy.create_request":
        {
          CreatePrivacyRequestParams.Builder b = CreatePrivacyRequestParams.builder().appId(str(a, p, "app_id"));
          String type = str(a, p, "type");
          String subjectType = str(a, p, "subject_type");
          String subjectId = str(a, p, "subject_id");
          if (type != null) b.type(type);
          if (subjectType != null) b.subjectType(subjectType);
          if (subjectId != null) b.subjectId(subjectId);
          return client.privacy().createRequest(b.build(), ro);
        }
      case "privacy.get_request":
        return client.privacy().getRequest(str(a, p, "id", "request_id"));
      case "links.archive":
        return client.links().archive(str(a, p, "id"));
      case "links.get_by_reference":
        return client.links().getByReference(str(a, p, "reference", "external_reference"));
      case "links.pause":
        return client.links().pause(str(a, p, "id"), ro);
      case "links.resume":
        return client.links().resume(str(a, p, "id"), ro);
      case "people.get":
        return client.people().get(str(a, p, "person_id", "id"));
      case "people.search":
        return items(client.people().search(str(a, p, "q")), a.get("max_items"));
      case "people.search_page":
        {
          Object limit = a.get("limit");
          return client.people().searchPage(str(a, p, "q"), str(a, p, "cursor"), limit == null ? null : ((Number) limit).intValue());
        }
      case "people.set_label":
        return client.people().setLabel(str(a, p, "person_id", "id"), str(a, p, "label"), ro);
      case "installs.get_by_customer":
        return client.installs().getByCustomer(str(a, p, "customer_id", "customer_user_id"), str(a, p, "app_id"));
      case "installs.get_by_installation":
        return client.installs().getByInstallation(str(a, p, "installation_id"), str(a, p, "app_id"));
      case "codes.redeem":
        {
          RedeemCodeParams.Builder b = RedeemCodeParams.builder().appId(str(a, p, "app_id"));
          String externalId = str(a, p, "external_id");
          String code = str(a, p, "code");
          String channel = str(a, p, "channel");
          if (externalId != null) b.externalId(externalId);
          if (code != null) b.code(code);
          if (channel != null) b.channel(channel);
          Object occurred = a.containsKey("occurred_at") ? a.get("occurred_at") : p.get("occurred_at");
          b.occurredAt(instantArg(occurred));
          Object md = a.containsKey("metadata") ? a.get("metadata") : p.get("metadata");
          if (md != null) b.metadata(map(md));
          b.agentId(str(a, p, "agent_id"));
          Object subject = a.containsKey("subject") ? a.get("subject") : p.get("subject");
          if (subject != null) b.subject(str(map(subject), map(subject), "type"), str(map(subject), map(subject), "id"));
          Object loc = a.containsKey("location") ? a.get("location") : p.get("location");
          if (loc != null) {
            Map<String, Object> l = map(loc);
            b.location(str(l, l, "country"), str(l, l, "region"), str(l, l, "city"), str(l, l, "store_id"));
          }
          return client.codes().redeem(b.build(), ro);
        }
      case "customers.get":
        return client.customers().get(str(a, p, "customer_id"), ro);
      case "customers.list":
        return items(client.customers().list(customerQuery(map(a.get("params")), false)), a.get("max_items"));
      case "customers.list_page":
        return client.customers().listPage(customerQuery(map(a.get("params")), true), ro);
      case "customers.timeline":
        {
          CustomerTimelineParams.Builder b = CustomerTimelineParams.builder();
          Object before = a.get("before");
          if (before instanceof java.time.Instant) b.before((java.time.Instant) before);
          else if (before != null) b.before(String.valueOf(before));
          Object limit = a.get("limit");
          if (limit != null) b.limit(((Number) limit).intValue());
          return client.customers().timeline(str(a, p, "customer_id"), b.build(), ro);
        }
      case "customers.set_attributes":
        return client.customers().setAttributes(str(a, p, "customer_id"), a.get("attributes") == null ? null : map(a.get("attributes")), ro);
      case "customers.delete":
        return client.customers().delete(str(a, p, "customer_id"), ro);
      case "customers.get_deletion":
        return client.customers().getDeletion(str(a, p, "id"));
      case "segments.list":
        return client.segments().list();
      case "segments.get":
        return client.segments().get(str(a, p, "id"));
      case "segments.summary":
        return client.segments().summary(str(a, p, "id"));
      case "segments.create":
        {
          CreateSegmentParams.Builder b = CreateSegmentParams.builder().description(str(a, p, "description"));
          String name = str(a, p, "name");
          if (name != null) b.name(name);
          if (a.get("rules") != null) b.rules(map(a.get("rules")));
          b.kind(str(a, p, "kind"));
          return client.segments().create(b.build(), ro);
        }
      case "segments.update":
        {
          UpdateSegmentParams.Builder b = UpdateSegmentParams.builder();
          if (a.containsKey("name")) b.name(str(a, p, "name"));
          if (a.containsKey("description")) b.description(str(a, p, "description"));
          if (a.containsKey("rules")) b.rules(map(a.get("rules")));
          return client.segments().update(str(a, p, "id"), b.build(), ro);
        }
      case "segments.delete":
        client.segments().delete(str(a, p, "id"));
        return null;
      case "segments.members":
        {
          Object limit = a.get("limit");
          return items(client.segments().members(str(a, p, "id"), limit == null ? null : ((Number) limit).intValue()), a.get("max_items"));
        }
      case "segments.members_page":
        {
          Object limit = a.get("limit");
          return client.segments().membersPage(str(a, p, "id"), limit == null ? null : ((Number) limit).intValue(), str(a, p, "starting_after"));
        }
      case "segments.add_members":
        return client.segments().addMembers(str(a, p, "id"), stringList(a.get("customer_ids")), ro);
      case "segments.remove_members":
        return client.segments().removeMembers(str(a, p, "id"), stringList(a.get("customer_ids")), ro);
      case "customers.set_tags":
        return client.customers().setTags(str(a, p, "customer_id"), stringList(a.get("add")), stringList(a.get("remove")), ro);
      case "customers.export":
        return Collections.singletonMap("value", client.customers().export(exportQuery(map(a.get("params"))), ro));
      case "question_answers.list":
        return items(client.questionAnswers().list(str(a, p, "message_id"), str(a, p, "question_id"), intOrNull(a.get("limit"))), a.get("max_items"));
      case "question_answers.list_page":
        return client.questionAnswers().listPage(str(a, p, "message_id"), str(a, p, "question_id"), intOrNull(a.get("limit")), str(a, p, "starting_after"));
      case "question_answers.lookup":
        return items(client.questionAnswers().lookup(str(a, p, "customer_id"), str(a, p, "message_id"), intOrNull(a.get("limit"))), a.get("max_items"));
      case "question_answers.lookup_page":
        return client.questionAnswers().lookupPage(str(a, p, "customer_id"), str(a, p, "message_id"), intOrNull(a.get("limit")), str(a, p, "starting_after"), ro);
      case "customers.list_tags":
        return client.customers().listTags();
      case "question_answers.summary":
        return client.questionAnswers().summary(str(a, p, "message_id"));
      case "question_answers.export":
        return Collections.singletonMap("value", client.questionAnswers().export(str(a, p, "message_id")));
      case "webhooks.typed":
        {
          com.clikgate.model.WebhookEvent ev = Webhooks.verify(bytes(a.get("raw_body")), (String) a.get("header"), (String) a.get("secret"), ((Number) a.get("tolerance")).longValue(), ((Number) a.get("now")).longValue());
          return webhookAs(ev, str(a, p, "as"));
        }
      case "installations.report_uninstalled":
        return client.installations().reportUninstalled((String) a.get("installation_id"), pushParams(a), ro);
      case "installations.report_still_installed":
        return client.installations().reportStillInstalled((String) a.get("installation_id"), pushParams(a), ro);
      case "installations.report_no_push_token":
        return client.installations().reportNoPushToken((String) a.get("installation_id"), pushParams(a), ro);
      case "installations.report_push_results":
        {
          List<PushResult> items = new ArrayList<>();
          for (Object o : list(a.get("items"))) {
            Map<String, Object> i = map(o);
            PushResult.Builder ib = PushResult.builder().appId((String) i.get("app_id")).installationId((String) i.get("installation_id")).result((String) i.get("result"))
                .provider((String) i.get("provider")).checkRequestId((String) i.get("check_request_id"));
            Object observed = i.get("observed_at");
            if (observed instanceof Instant) ib.observedAt((Instant) observed);
            else if (observed != null) ib.observedAt(String.valueOf(observed));
            items.add(ib.build());
          }
          return client.installations().reportPushResults(items, ro);
        }
      case "installations.get_check_request":
        return client.installations().getCheckRequest((String) a.get("request_id"), ro);
      case "installations.get_uninstall_tracking":
        return client.installations().getUninstallTracking((String) a.get("app_id"), ro);
      case "installations.update_uninstall_tracking":
        return client.installations().updateUninstallTracking((String) a.get("app_id"), UpdateUninstallTrackingParams.builder()
            .enabled((Boolean) a.get("enabled"))
            .serverReports((Boolean) a.get("server_reports"))
            .serverCheckRequests((Boolean) a.get("server_check_requests"))
            .clikgatePush((String) a.get("clikgate_push"))
            .build(), ro);
      case "installations.push_result_from_apns":
        {
          int status = ((Number) a.get("status")).intValue();
          Object body = a.get("body");
          String value = body instanceof Map ? Installations.pushResultFromApns(status, map(body)) : body instanceof byte[] ? Installations.pushResultFromApns(status, (byte[]) body) : Installations.pushResultFromApns(status, (String) body);
          return Collections.singletonMap("value", value);
        }
      case "installations.push_result_from_fcm":
        {
          Object error = a.get("error");
          return Collections.singletonMap("value", error instanceof Map ? Installations.pushResultFromFcm(map(error)) : Installations.pushResultFromFcm((String) error));
        }
      case "carts.report_events":
        {
          ReportCartEventsParams.Builder cb = ReportCartEventsParams.builder().customerId((String) a.get("customer_id")).clickId((String) a.get("click_id"));
          if (a.get("consent") != null) cb.consent(map(a.get("consent")));
          for (Object o : list(a.get("events"))) {
            Map<String, Object> e = map(o);
            CartEvent.Builder eb = CartEvent.builder().eventId((String) e.get("event_id")).type((String) e.get("type")).productId((String) e.get("product_id"))
                .quantity(intOrNull(e.get("quantity"))).currency((String) e.get("currency"));
            if (e.get("unit_amount_minor") != null) eb.unitAmountMinor(((Number) e.get("unit_amount_minor")).longValue());
            Object occurred = e.get("occurred_at");
            if (occurred instanceof Instant) eb.occurredAt((Instant) occurred);
            else if (occurred != null) eb.occurredAt(String.valueOf(occurred));
            cb.event(eb.build());
          }
          return client.carts().reportEvents(cb.build(), ro);
        }
      case "push.get_sending_status":
        return client.push().getSendingStatus((String) a.get("app_id"), ro);
      case "push.update_sending":
        return client.push().updateSending((String) a.get("app_id"), UpdatePushSendingParams.builder().clikgateSends((Boolean) a.get("clikgate_sends")).build(), ro);
      case "push.set_apns_credentials":
        return client.push().setApnsCredentials((String) a.get("app_id"), ApnsCredentialsParams.builder()
            .keyId((String) a.get("key_id")).teamId((String) a.get("team_id")).topic((String) a.get("topic")).p8((String) a.get("p8")).environment((String) a.get("environment"))
            .build(), ro);
      case "push.set_fcm_credentials":
        {
          FcmCredentialsParams.Builder fb = FcmCredentialsParams.builder().projectId((String) a.get("project_id"));
          Object account = a.get("service_account_json");
          if (account instanceof Map) fb.serviceAccountJson(map(account));
          else fb.serviceAccountJson((String) account);
          return client.push().setFcmCredentials((String) a.get("app_id"), fb.build(), ro);
        }
      case "push.list_credentials":
        return client.push().listCredentials((String) a.get("app_id"), ro);
      case "push.delete_credentials":
        client.push().deleteCredentials((String) a.get("app_id"), (String) a.get("provider"), ro);
        return null;
      case "push.test_credentials":
        return client.push().testCredentials((String) a.get("app_id"), TestPushCredentialsParams.builder()
            .provider((String) a.get("provider")).token((String) a.get("token")).validateOnly((Boolean) a.get("validate_only")).build(), ro);
      case "flows.push_results":
        return client.flows().pushResults((String) a.get("flow_id"), (String) a.get("step_id"), ro);
      case "webhooks.event_types":
        {
          List<String> all = new ArrayList<>(com.clikgate.model.EventType.ALL);
          Collections.sort(all);
          return Collections.singletonMap("value", all);
        }
      default:
        return flowStep(client, call, a, ro);
    }
  }

  private static ReportPushResultParams pushParams(Map<String, Object> a) {
    ReportPushResultParams.Builder b = ReportPushResultParams.builder().appId((String) a.get("app_id")).provider((String) a.get("provider")).checkRequestId((String) a.get("check_request_id"));
    Object observed = a.get("observed_at");
    if (observed instanceof Instant) b.observedAt((Instant) observed);
    else if (observed != null) b.observedAt(String.valueOf(observed));
    return b.build();
  }

  private static ListFlowsParams flowQuery(Map<String, Object> q) {
    ListFlowsParams.Builder b = ListFlowsParams.builder()
        .status(str(q, q, "status")).q(str(q, q, "q")).from(str(q, q, "from")).to(str(q, q, "to"))
        .limit(intOrNull(q.get("limit"))).startingAfter(str(q, q, "starting_after")).endingBefore(str(q, q, "ending_before"));
    return b.build();
  }

  private static ListWebsiteMessagesParams messageQuery(Map<String, Object> q) {
    return ListWebsiteMessagesParams.builder()
        .status(str(q, q, "status")).q(str(q, q, "q")).limit(intOrNull(q.get("limit")))
        .startingAfter(str(q, q, "starting_after")).endingBefore(str(q, q, "ending_before")).build();
  }

  private static FlowReportParams report(Map<String, Object> q) {
    return FlowReportParams.builder()
        .versionId(str(q, q, "version_id")).from(str(q, q, "from")).to(str(q, q, "to")).report(str(q, q, "report")).build();
  }

  private static FlowParams flowParams(Map<String, Object> q) {
    FlowParams.Builder b = FlowParams.builder().name(str(q, q, "name")).description(str(q, q, "description")).templateKey(str(q, q, "template_key"));
    if (q.get("definition") != null) b.definition(map(q.get("definition")));
    if (q.get("canvas") != null) b.canvas(map(q.get("canvas")));
    return b.build();
  }

  private static WebsiteMessageParams messageParams(Map<String, Object> q) {
    WebsiteMessageParams.Builder b = WebsiteMessageParams.builder();
    for (Map.Entry<String, Object> e : q.entrySet()) {
      Object v = e.getValue();
      switch (e.getKey()) {
        case "name": b.name((String) v); break;
        case "format": b.format((String) v); break;
        case "place_key": b.placeKey((String) v); break;
        case "content": b.content(map(v)); break;
        case "translations": b.translations(map(v)); break;
        case "default_language": b.defaultLanguage((String) v); break;
        case "placeholder_fallbacks": b.placeholderFallbacks(map(v)); break;
        case "trigger": b.trigger(map(v)); break;
        case "audience": b.audience(map(v)); break;
        case "schedule": b.schedule(map(v)); break;
        case "limits": b.limits(map(v)); break;
        case "experiment": b.experiment(map(v)); break;
        case "show_on_checkout": b.showOnCheckout((Boolean) v); break;
        case "domains": b.domains(stringList(v)); break;
        case "template_id": b.templateId((String) v); break;
        case "design_mode": b.designMode((String) v); break;
        default: b.set(e.getKey(), v); break;
      }
    }
    return b.build();
  }

  private static List<ImportRow> importRows(Object raw) {
    List<ImportRow> rows = new ArrayList<>();
    for (Object o : list(raw)) {
      Map<String, Object> r = map(o);
      ImportRow.Builder b = ImportRow.builder().customerId(str(r, r, "customer_id"));
      Object since = r.get("customer_since");
      if (since instanceof Instant) b.customerSince((Instant) since);
      else if (since != null) b.customerSince(String.valueOf(since));
      if (r.get("attributes") != null) b.attributes(map(r.get("attributes")));
      if (r.containsKey("payments")) {
        List<ImportPayment> payments = new ArrayList<>();
        for (Object po : list(r.get("payments"))) {
          Map<String, Object> pm = map(po);
          Object paid = pm.get("paid_at");
          long amount = ((Number) pm.get("amount_minor")).longValue();
          String currency = (String) pm.get("currency");
          payments.add(paid instanceof Instant ? ImportPayment.of(amount, currency, (Instant) paid) : ImportPayment.of(amount, currency, String.valueOf(paid)));
        }
        b.payments(payments);
      }
      rows.add(b.build());
    }
    return rows;
  }

  private Object flowStep(Clikgate client, String call, Map<String, Object> a, RequestOptions ro) throws Exception {
    Map<String, Object> q = map(a.get("params"));
    String flowId = (String) a.get("flow_id");
    String messageId = (String) a.get("message_id");
    String listId = (String) a.get("list_id");
    switch (call) {
      case "flows.list":
        return items(client.flows().list(flowQuery(q)), a.get("max_items"));
      case "flows.list_page":
        return client.flows().listPage(flowQuery(q), ro);
      case "flows.get":
        return client.flows().get(flowId, ro);
      case "flows.create":
        return client.flows().create(flowParams(q), ro);
      case "flows.update":
        return client.flows().update(flowId, flowParams(q), ro);
      case "flows.archive":
        return client.flows().archive(flowId, ro);
      case "flows.check":
        return client.flows().check(flowId, PublishFlowParams.builder().movePolicy(str(q, q, "move_policy")).note(str(q, q, "note")).build(), ro);
      case "flows.publish":
        return client.flows().publish(flowId, PublishFlowParams.builder().movePolicy(str(q, q, "move_policy")).note(str(q, q, "note")).build(), ro);
      case "flows.approve":
        return client.flows().approve(flowId, ro);
      case "flows.reject":
        return client.flows().reject(flowId, (String) a.get("reason"), ro);
      case "flows.pause":
        return client.flows().pause(flowId, ro);
      case "flows.resume":
        return client.flows().resume(flowId, ro);
      case "flows.duplicate":
        return client.flows().duplicate(flowId, ro);
      case "flows.versions":
        return client.flows().versions(flowId, ro);
      case "flows.get_version":
        return client.flows().getVersion(flowId, (String) a.get("version_id"), ro);
      case "flows.restore_version":
        return client.flows().restoreVersion(flowId, (String) a.get("version_id"), ro);
      case "flows.add_people":
        return client.flows().addPeople(flowId, stringList(a.get("customer_ids")), ro);
      case "flows.add_segment":
        return client.flows().addSegment(flowId, (String) a.get("segment_id"), ro);
      case "flows.remove_people":
        return client.flows().removePeople(flowId, stringList(a.get("customer_ids")), ro);
      case "flows.remove_everyone":
        return client.flows().removeEveryone(flowId, ro);
      case "flows.results":
        return client.flows().results(flowId, report(q), ro);
      case "flows.performance":
        return client.flows().performance(flowId, report(q), ro);
      case "flows.ab_tests":
        return client.flows().abTests(flowId, report(q), ro);
      case "flows.ab_test_breakdown":
        return client.flows().abTestBreakdown(flowId, (String) a.get("step_id"), (String) a.get("category"), str(q, q, "version_id"), ro);
      case "flows.pick_ab_test_winner":
        return client.flows().pickAbTestWinner(flowId, (String) a.get("step_id"), (String) a.get("path_key"), ro);
      case "flows.breakdown":
        return client.flows().breakdown(flowId, (String) a.get("category"), report(q), ro);
      case "flows.export":
        return Collections.singletonMap("value", client.flows().export(flowId, report(q), ro));
      case "website_messages.list":
        return items(client.websiteMessages().list(messageQuery(q)), a.get("max_items"));
      case "website_messages.list_page":
        return client.websiteMessages().listPage(messageQuery(q), ro);
      case "website_messages.get":
        return client.websiteMessages().get(messageId, ro);
      case "website_messages.create":
        return client.websiteMessages().create(messageParams(q), ro);
      case "website_messages.update":
        return client.websiteMessages().update(messageId, messageParams(q), ro);
      case "website_messages.archive":
        return client.websiteMessages().archive(messageId, ro);
      case "website_messages.versions":
        return client.websiteMessages().versions(messageId, ro);
      case "website_messages.checks":
        return client.websiteMessages().checks(messageId, ro);
      case "website_messages.publish":
        return client.websiteMessages().publish(messageId, ro);
      case "website_messages.approve":
        return client.websiteMessages().approve(messageId, ro);
      case "website_messages.pause":
        return client.websiteMessages().pause(messageId, ro);
      case "website_messages.end":
        return client.websiteMessages().end(messageId, ro);
      case "website_messages.duplicate":
        return client.websiteMessages().duplicate(messageId, ro);
      case "website_messages.reject":
        return client.websiteMessages().reject(messageId, (String) a.get("reason"), ro);
      case "website_messages.pick_winner":
        return client.websiteMessages().pickWinner(messageId, (String) a.get("variant"), ro);
      case "website_messages.results":
        return client.websiteMessages().results(messageId, report(q), ro);
      case "website_messages.ab_breakdown":
        return client.websiteMessages().abBreakdown(messageId, (String) a.get("category"), report(q), ro);
      case "discount_code_lists.list":
        return client.discountCodeLists().list(ro);
      case "discount_code_lists.get":
        return client.discountCodeLists().get(listId, ro);
      case "discount_code_lists.create":
        return client.discountCodeLists().create(DiscountCodeListParams.builder().name(str(q, q, "name")).lowCodesAlert(intOrNull(q.get("low_codes_alert"))).build(), ro);
      case "discount_code_lists.update":
        return client.discountCodeLists().update(listId, DiscountCodeListParams.builder().name(str(q, q, "name")).lowCodesAlert(intOrNull(q.get("low_codes_alert"))).build(), ro);
      case "discount_code_lists.delete":
        client.discountCodeLists().delete(listId, ro);
        return null;
      case "discount_code_lists.add_codes":
        return client.discountCodeLists().addCodes(listId, stringList(a.get("codes")), ro);
      case "customer_imports.import_rows":
        return client.customerImports().importRows(importRows(a.get("rows")), ro);
      case "customer_imports.list":
        return client.customerImports().list(ro);
      case "customer_imports.get":
        return client.customerImports().get((String) a.get("import_id"), ro);
      default:
        throw new IllegalStateException("runner: unknown call " + call);
    }
  }

  private Map<String, Object> runCase(Map<String, Object> c, int index) throws Exception {
    Map<String, Object> cl = map(c.get("client"));
    long[] now = {((Number) c.get("now_ms")).longValue()};
    // Messages are handled on several threads
    List<Long> sleeps = Collections.synchronizedList(new ArrayList<>());
    List<String> warnings = Collections.synchronizedList(new ArrayList<>());
    List<String> logs = Collections.synchronizedList(new ArrayList<>());
    List<Object> onError = Collections.synchronizedList(new ArrayList<>());
    List<Object> rand = list(c.get("random"));
    int[] draw = {0};
    Clikgate.Builder b =
        Clikgate.builder()
            .baseUrl((String) cl.get("base_url"))
            .timeout(Duration.ofMillis(((Number) cl.get("timeout_ms")).longValue()))
            .maxRetries(((Number) cl.get("max_retries")).intValue())
            .sendMode("sync".equals(cl.get("send_mode")) ? SendMode.SYNC : SendMode.BACKGROUND)
            .privateMode(Boolean.TRUE.equals(cl.get("private_mode")) ? PrivateMode.ON : Boolean.FALSE.equals(cl.get("private_mode")) ? PrivateMode.OFF : PrivateMode.AUTO)
            .clickIdParam((String) cl.get("click_id_param"))
            .batchSize(((Number) cl.get("batch_size")).intValue())
            .flushInterval(Duration.ofMillis(((Number) cl.get("flush_interval_ms")).longValue()))
            .maxQueueSize(((Number) cl.get("max_queue_size")).intValue())
            .shutdownHooks(false)
            .noProxy()
            .logger(
                new ClikgateLogger() {
                  @Override
                  public void warn(String code, String message) {
                    warnings.add(code);
                    logs.add(message + " " + code);
                  }

                  @Override
                  public void error(String code, String message) {
                    logs.add(message + " " + code);
                  }

                  @Override
                  public void info(String code, String message) {
                    logs.add(message + " " + code);
                  }
                })
            .onError(
                (e, ctx) -> {
                  Map<String, Object> m = serialiseError(e);
                  m.put("events", ctx.getEvents());
                  m.put("dropped", ctx.isDropped());
                  m.put("operation", ctx.getOperation());
                  onError.add(m);
                })
            .clock(
                new Clock() {
                  @Override
                  public long nowMillis() {
                    return now[0];
                  }

                  @Override
                  public void sleep(Duration d) {
                    sleeps.add(d.toMillis());
                  }
                })
            .random(
                () -> {
                  double r = rand.isEmpty() ? 0.5 : ((Number) rand.get(draw[0] % rand.size())).doubleValue();
                  draw[0]++;
                  return r;
                });
    Map<String, Object> messagesOptions = map(cl.get("messages"));
    if (cl.get("api_key") != null) {
      b.apiKey((String) cl.get("api_key"));
    }
    Map<String, Object> outcome = new LinkedHashMap<>();
    outcome.put("case_id", c.get("id"));
    outcome.put("language", "java");
    Clikgate client;
    try {
      b.messages(m -> MessagesSteps.configure(m, messagesOptions));
      client = b.build();
    } catch (RuntimeException e) {
      outcome.put("construct_error", serialiseError(e));
      outcome.put("steps", Collections.emptyList());
      outcome.put("sleeps_ms", sleeps);
      outcome.put("warnings", warnings);
      outcome.put("logs", logs);
      outcome.put("on_error", onError);
      return map(control("/finish", outcome));
    }
    List<Clikgate> earlier = new ArrayList<>();
    List<Object> steps = new ArrayList<>();
    for (Object s : list(c.get("steps"))) {
      Map<String, Object> step = map(s);
      Map<String, Object> a = map(decode(step.get("args") == null ? new LinkedHashMap<String, Object>() : step.get("args")));
      Map<String, Object> rec = new LinkedHashMap<>();
      try {
        if ("new_process".equals(step.get("call"))) {
          earlier.add(client);
          client = b.build();
          rec.put("result", null);
        } else {
          rec.put("result", canonical(step(client, (String) step.get("call"), a, now)));
        }
      } catch (Exception e) {
        rec.put("error", serialiseError(e));
      }
      steps.add(rec);
    }
    outcome.put("construct_error", null);
    outcome.put("steps", steps);
    outcome.put("sleeps_ms", new ArrayList<>(sleeps));
    outcome.put("warnings", new ArrayList<>(warnings));
    outcome.put("logs", new ArrayList<>(logs));
    outcome.put("on_error", new ArrayList<>(onError));
    Map<String, Object> verdict = map(control("/finish", outcome));
    client.close(Duration.ofSeconds(1));
    for (Clikgate one : earlier) {
      one.close(Duration.ofSeconds(1));
    }
    return verdict;
  }

  @Test
  void conformance() throws Exception {
    File mock = new File("../../conformance/mock-server/server.mjs").getCanonicalFile();
    assertTrue(mock.isFile(), "mock server not found at " + mock);
    ProcessBuilder pb = new ProcessBuilder("node", mock.getPath(), "--port", "0");
    for (String k : new String[] {"CLIKGATE_API_KEY", "CLIKGATE_BASE_URL", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"}) {
      pb.environment().remove(k);
    }
    pb.redirectError(ProcessBuilder.Redirect.INHERIT);
    Process child = pb.start();
    String filter = System.getProperty("clikgate.conformance.filter", "");
    int passed = 0;
    int failed = 0;
    StringBuilder report = new StringBuilder();
    try {
      BufferedReader out = new BufferedReader(new InputStreamReader(child.getInputStream(), StandardCharsets.UTF_8));
      Pattern ready = Pattern.compile("^CLIKGATE_MOCK_READY (.*)$");
      for (String line; (line = out.readLine()) != null; ) {
        Matcher m = ready.matcher(line.trim());
        if (m.matches()) {
          base = "http://127.0.0.1:" + map(Json.parse(m.group(1))).get("port");
          break;
        }
      }
      assertTrue(!base.isEmpty(), "the mock server did not start");
      List<Object> cases = list(map(control("/cases?language=java", null)).get("cases"));
      int i = 0;
      for (Object o : cases) {
        Map<String, Object> c = map(o);
        if (!filter.isEmpty() && !String.valueOf(c.get("id")).contains(filter)) {
          continue;
        }
        Map<String, Object> started = map(control("/start", Collections.singletonMap("case_id", c.get("id"))));
        Map<String, Object> verdict = runCase(started, i++);
        if (Boolean.TRUE.equals(verdict.get("ok"))) {
          passed++;
        } else {
          failed++;
          report.append("FAIL ").append(c.get("id")).append(": ").append(c.get("description")).append("\n  - ");
          List<String> f = new ArrayList<>();
          for (Object x : list(verdict.get("failures"))) {
            f.add(String.valueOf(x));
          }
          report.append(String.join("\n  - ", f)).append('\n');
        }
      }
    } finally {
      child.destroy();
    }
    System.out.print(report);
    System.out.println("\nconformance (java): " + passed + " passed, " + failed + " failed, " + (passed + failed) + " total");
    assertEquals(0, failed, report.toString());
    assertTrue(passed > 0, "no cases ran");
  }

  private static @org.jspecify.annotations.Nullable Map<String, String> installationWire(@org.jspecify.annotations.Nullable Installation i) {
    if (i == null) return null;
    Map<String, String> m = new java.util.LinkedHashMap<>();
    m.put("app_id", i.getAppId());
    m.put("installation_id", i.getInstallationId());
    return m;
  }
}
