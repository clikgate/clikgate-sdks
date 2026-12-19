package com.clikgate.messages;

import com.clikgate.Clikgate;
import com.clikgate.http.RequestOptions;
import com.clikgate.internal.Json;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** The {@code messages.*} calls of the conformance runner. */
public final class MessagesSteps {
  private MessagesSteps() {}

  @SuppressWarnings("unchecked")
  private static Map<String, Object> map(Object o) {
    return o instanceof Map ? (Map<String, Object>) o : Collections.<String, Object>emptyMap();
  }

  private static List<?> list(Object o) {
    return o instanceof List ? (List<?>) o : Collections.emptyList();
  }

  public static void configure(MessagesOptions options, Map<String, Object> given) {
    if (given.get("variable_style") != null) options.variableStyle((String) given.get("variable_style"));
    if (given.get("values_timeout_ms") != null) options.valuesTimeout(java.time.Duration.ofMillis(((Number) given.get("values_timeout_ms")).longValue()));
  }

  static FillVariable variable(Map<String, Object> v) {
    FillVariable out = "link".equals(v.get("kind")) ? FillVariable.link((String) v.get("name")) : FillVariable.text((String) v.get("name"));
    out = out.fallback((String) v.get("fallback"));
    return "clikgate".equals(v.get("source")) ? out.clikgateValue(Filler.plain(v.get("value"))) : out;
  }

  static String fill(Messages messages, Map<String, Object> a) {
    FillOptions options = FillOptions.of(FillFormat.of((String) a.get("format")));
    if (a.get("variables") != null) {
      List<FillVariable> variables = new ArrayList<>();
      for (Object o : list(a.get("variables"))) variables.add(variable(map(o)));
      options = options.variables(variables);
    }
    if (a.get("style") != null) options = options.style(VariableStyle.of((String) a.get("style")));
    return messages.fill((String) a.get("content"), map(a.get("values")), options);
  }

  private static SendOutcome outcome(Map<String, Object> o) {
    String code = (String) o.get("code");
    switch (String.valueOf(o.get("status"))) {
      case "accepted":
        return SendOutcome.accepted();
      case "skipped":
        return SendOutcome.skipped(code);
      case "failed":
        return SendOutcome.failed(code);
      case "retry":
        return o.get("retry_after_seconds") == null ? SendOutcome.retry(code) : SendOutcome.retry(code, ((Number) o.get("retry_after_seconds")).longValue());
      default:
        throw new IllegalStateException("runner: unknown status");
    }
  }

  private static Object act(Object behaviour) throws Exception {
    Map<String, Object> b = map(behaviour);
    if (b.get("delay_ms") != null) Thread.sleep(((Number) b.get("delay_ms")).longValue());
    if (b.get("throw") != null) throw new IllegalStateException((String) b.get("throw"));
    return b.get("outcome") != null ? outcome(map(b.get("outcome"))) : b.get("return");
  }

  /** Registers the application a {@code messages.poll} or {@code messages.webhook} step describes, and notes what it gets. */
  private static Map<String, Object> application(Messages messages, Map<String, Object> a) {
    List<Object> sent = Collections.synchronizedList(new ArrayList<>());
    List<Object> calls = Collections.synchronizedList(new ArrayList<>());
    if (a.containsKey("values")) {
      messages.onValues(
          request -> {
            Map<String, Object> call = new LinkedHashMap<>();
            call.put("customer_id", request.getCustomerId());
            call.put("needed", request.getNeeded());
            call.put("channel", request.getChannel().getValue());
            calls.add(call);
            return map(act(a.get("values")));
          });
    }
    if (a.containsKey("contact")) messages.onContact(request -> act(a.get("contact")));
    for (Object name : list(a.get("channels"))) {
      messages.onSend(
          MessageChannel.of((String) name),
          message -> {
            sent.add(wire(message));
            return (SendOutcome) act(a.get("send"));
          });
    }
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("sent", sent);
    out.put("values_calls", calls);
    return out;
  }

  private static Map<String, Object> wire(Message m) {
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("id", m.getId());
    out.put("channel", m.getChannel().getValue());
    out.put("customer_id", m.getCustomerId());
    out.put("livemode", m.isLivemode());
    out.put("flow_id", m.getFlowId());
    out.put("step_id", m.getStepId());
    out.put("purpose", m.getPurpose());
    out.put("expires_at", m.getExpiresAt());
    out.put("contact", m.getContact());
    out.put(m.getChannel().getValue(), m.contentMap());
    return out;
  }

  private static List<OptOut> optOuts(Object given) {
    List<OptOut> out = new ArrayList<>();
    for (Object o : list(given)) {
      Map<String, Object> item = map(o);
      OptOut.Builder b = OptOut.builder().customerId((String) item.get("customer_id")).channel(MessageChannel.of((String) item.get("channel"))).at((String) item.get("at"));
      if (item.get("opted_out") != null) b.optedOut((Boolean) item.get("opted_out"));
      out.add(b.build());
    }
    return out;
  }

  private static Map<String, Object> webhook(Messages messages, Map<String, Object> a) throws Exception {
    Map<String, Object> application = application(messages, a);
    Map<String, String> headers = new LinkedHashMap<>();
    for (Map.Entry<String, Object> e : map(a.get("headers")).entrySet()) headers.put(e.getKey(), String.valueOf(e.getValue()));
    Object secret = a.get("secret");
    List<String> secrets = new ArrayList<>();
    if (secret instanceof List) {
      for (Object o : list(secret)) secrets.add((String) o);
    } else {
      secrets.add(secret == null ? "" : (String) secret);
    }
    Object raw = a.get("raw_body");
    byte[] body = raw instanceof byte[] ? (byte[]) raw : raw == null ? new byte[0] : ((String) raw).getBytes(java.nio.charset.StandardCharsets.UTF_8);
    MessagesRoute.Response response = messages.handler(secrets).handle(a.get("method") == null ? "POST" : (String) a.get("method"), headers, body);
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("status", response.getStatus());
    out.put("body", response.getBody().isEmpty() ? null : Json.parse(response.getBody()));
    out.putAll(application);
    return out;
  }

  public static Object step(Clikgate client, String call, Map<String, Object> a) throws Exception {
    Messages messages = client.messages();
    String id = (String) a.get("id");
    String leaseId = (String) a.get("lease_id");
    switch (call) {
      case "messages.fill":
        return Collections.singletonMap("value", fill(messages, a));
      case "messages.set_variables":
        {
          List<MessageVariable> variables = new ArrayList<>();
          for (Object o : list(a.get("variables"))) variables.add(MessageVariable.of((String) map(o).get("name"), (String) map(o).get("description")));
          messages.setVariables(variables);
          return null;
        }
      case "messages.declare":
        return messages.declare();
      case "messages.opt_out":
        messages.optOut((String) a.get("customer_id"), MessageChannel.of((String) a.get("channel")), (Instant) a.get("at"), RequestOptions.NONE);
        return null;
      case "messages.opt_in":
        messages.optIn((String) a.get("customer_id"), MessageChannel.of((String) a.get("channel")), (Instant) a.get("at"), RequestOptions.NONE);
        return null;
      case "messages.report_opt_outs":
        return messages.reportOptOuts(optOuts(a.get("opt_outs")));
      case "messages.get_opt_outs":
        return messages.getOptOuts((String) a.get("customer_id"));
      case "messages.report_delivery":
        {
          List<DeliveryReport> reports = new ArrayList<>();
          for (Object o : list(a.get("reports"))) {
            Map<String, Object> r = map(o);
            reports.add(DeliveryReport.builder().id((String) r.get("id")).status((String) r.get("status")).at((String) r.get("at")).build());
          }
          return messages.reportDelivery(reports);
        }
      case "messages.start":
        return messages.start(id, leaseId, (String) a.get("attempt_id"), RequestOptions.NONE);
      case "messages.result":
        return messages.result(id, leaseId, outcome(a), (String) a.get("attempt_id"));
      case "messages.poll":
        {
          Map<String, Object> application = application(messages, a);
          messages.pollOnce();
          return application;
        }
      case "messages.webhook":
        return webhook(messages, a);
      default:
        throw new IllegalStateException("runner: unknown call " + call);
    }
  }
}
