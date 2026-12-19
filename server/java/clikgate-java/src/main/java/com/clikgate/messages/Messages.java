package com.clikgate.messages;

import com.clikgate.Version;
import com.clikgate.exception.ClikgateException;
import com.clikgate.exception.ConfigurationException;
import com.clikgate.exception.InvalidRequestException;
import com.clikgate.exception.MissingVariablesException;
import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.Dates;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Requester;
import com.clikgate.model.MessageOptOutStatus;
import com.clikgate.model.MessageReportResult;
import com.clikgate.model.SendRequestState;
import com.clikgate.model.SendServer;
import com.clikgate.model.WebhookEvent;
import com.clikgate.signing.ContentChecks;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * Messages your own server sends for a flow: {@code clikgate.messages()}. A flow's email and SMS steps ask this server to
 * send, and its push step can too, when you don't want Clikgate to hold your push keys. Your values, addresses and phone
 * numbers stay here. The API key needs the scope {@code messages:send}.
 *
 * <pre>{@code
 * clikgate.messages()
 *     .setVariables(MessageVariable.of("first_name", "The customer's first name"))
 *     .onValues(request -> Collections.singletonMap("first_name", customers.get(request.getCustomerId()).getFirstName()))
 *     .onContact(request -> customers.get(request.getCustomerId()).getEmail())
 *     .onSend(MessageChannel.EMAIL, message -> {
 *       Answer answer = mailer.send(message.getContactText(), message.getEmail().getSubject(), message.getEmail().getHtml(), message.getEmail().getHeaders());
 *       return answer.status() == 429 ? SendOutcome.retry(SendOutcome.RATE_LIMITED) : SendOutcome.accepted();
 *     })
 *     .connect();
 * }</pre>
 */
public final class Messages {
  private static final int MAX_VARIABLES = 200;
  private static final int MAX_ITEMS = 500;
  private static final int MAX_NAME = 41;
  private static final int MAX_DESCRIPTION = 120;
  private static final int MAX_SHOWN = 20;
  /** Clikgate waits 10 seconds for the webhook route: an answer that took longer than this is also sent through the API. */
  private static final long LATE_ANSWER_MILLIS = 8000;
  private static final Pattern VARIABLE_NAME = Pattern.compile("[A-Za-z][A-Za-z0-9_]{0,39}");
  private static final Pattern ATTEMPT_ID = Pattern.compile("[0-9a-f]{32}");
  private static final String SECRET_VARIABLE = "CLIKGATE_WEBHOOK_SECRET";
  private static final SecureRandom RANDOM = new SecureRandom();

  private final Requester requester;
  private final Log log;
  private final VariableStyle style;
  private final int concurrency;
  private final Supplier<@Nullable ContentChecks> rules;
  private final RequestHandler handler;
  private final ExecutorService threads = Calls.daemonThreads("clikgate-message");
  private final String workerId = randomId();
  private final Object busyLock = new Object();
  /** How many requests are being handled, whichever way they came in. */
  private int busy;
  private volatile List<MessageVariable> variables = Collections.emptyList();
  // Guarded by this
  private @Nullable MessagesConnection connection;
  private boolean closed;

  /**
   * Internal: made by the client.
   *
   * @param livemode whether the API key is a live one
   * @param rules the text rules of message signing; gives null when it is off or in automatic mode
   */
  public Messages(@Nullable MessagesOptions options, Core core, boolean livemode, Supplier<@Nullable ContentChecks> rules) {
    MessagesOptions given = (options == null ? new MessagesOptions() : options).checked();
    this.requester = core.requester;
    this.log = new Log(core.logger);
    this.style = given.variableStyle;
    this.concurrency = given.concurrency;
    this.rules = rules;
    this.handler =
        new RequestHandler(
            livemode,
            requester.clock(),
            log,
            given,
            rules,
            // One attempt ID for this handling, and the same one in the retries of this call: a lease is started by one
            // attempt only. The answer's status is all that counts here, so a body nobody can read doesn't undo a start
            (id, leaseId, attemptId) -> requester.send(startRequest(id, leaseId, attemptId)));
  }

  /** 32 lower-case hex digits from the system's secure random source. */
  static String randomId() {
    byte[] bytes = new byte[16];
    RANDOM.nextBytes(bytes);
    StringBuilder out = new StringBuilder(32);
    for (byte b : bytes) out.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
    return out.toString();
  }

  // YOUR FUNCTIONS

  /**
   * The variables this server fills, so your team can use them in messages: names and what they are, never a value.
   * {@link #connect()} tells Clikgate; with the webhook route alone, call {@link #declare()} once per deployment.
   */
  public Messages setVariables(MessageVariable... variables) {
    return setVariables(Arrays.asList(variables));
  }

  /** {@link #setVariables(MessageVariable...)} */
  public Messages setVariables(Collection<MessageVariable> variables) {
    if (variables == null || variables.size() > MAX_VARIABLES) throw ErrorMapper.local("invalid_argument", "Give a list of at most " + MAX_VARIABLES + " variables.", "variables");
    List<MessageVariable> kept = new ArrayList<>();
    for (MessageVariable item : variables) {
      if (item == null || item.name == null || item.name.isEmpty()) throw ErrorMapper.local("invalid_argument", "Each variable needs a name.", "variables");
      kept.add(MessageVariable.of(Text.cut(item.name, MAX_NAME), item.description == null || item.description.isEmpty() ? null : Text.cut(item.description, MAX_DESCRIPTION)));
    }
    this.variables = Collections.unmodifiableList(kept);
    changed();
    return this;
  }

  /**
   * Gives the values of the variables a message needs, by name. It may take 2 seconds ({@code valuesTimeout}). A name that
   * is missing takes the fallback your team wrote; without one, the message isn't sent. A second call replaces the first.
   */
  public Messages onValues(ValuesFunction function) {
    handler.values = checked(function);
    return this;
  }

  /**
   * Finds where the message goes: what it returns is {@link Message#getContact()} in your send function. Optional: your
   * send function can look it up itself with {@link Message#getCustomerId()}. A second call replaces the first.
   */
  public Messages onContact(ContactFunction function) {
    handler.contact = checked(function);
    return this;
  }

  /**
   * Your send function for a channel: it sends one message through your provider and returns a {@link SendOutcome}, or
   * null for {@code accepted}. Return {@code SendOutcome.retry(…)} only when it is certain that nothing was sent; throwing
   * means {@code failed}. A second call for a channel replaces the first.
   *
   * <pre>{@code
   * clikgate.messages().onSend(MessageChannel.SMS, message -> {
   *   sms.send(message.getContactText(), message.getSms().getText());
   *   return SendOutcome.accepted();
   * });
   * }</pre>
   */
  public <M extends Message> Messages onSend(MessageChannel<M> channel, SendFunction<? super M> function) {
    if (channel == null) throw MessageChannel.unknown();
    if (handler.senders.put(channel, checked(function)) == null) changed();
    return this;
  }

  private static <T> T checked(T function) {
    if (function == null) throw ErrorMapper.local("invalid_argument", "Give a function.", "fn");
    return function;
  }

  /** The next turn of the connection says which variables and channels there are now. */
  private synchronized void changed() {
    if (connection != null) connection.changed();
  }

  // THE CONNECTION

  /**
   * Opens the outgoing connection: this server asks Clikgate for messages to send. No route and no open port. Several
   * servers can connect; each message goes to one of them. It runs on daemon threads and doesn't keep the JVM alive by
   * itself. Calling it again does nothing. {@code clikgate.close()} ends it and waits for the messages in hand.
   */
  public synchronized void connect() {
    if (closed) throw ErrorMapper.local("client_closed", "This Clikgate client is closed.", null);
    if (connection != null) return;
    if (handler.senders.isEmpty()) {
      throw new ConfigurationException(
          "Nothing to send with: set a send function first, with clikgate.messages().onSend(MessageChannel.EMAIL, …).", "messages_no_sender", null, null, "messages", null, null);
    }
    MessagesConnection made = newConnection();
    connection = made;
    made.start();
  }

  /**
   * Stops asking for messages, and waits until those in hand are answered, at most {@code timeout}. Returns whether they
   * are. {@link #connect()} opens the connection again. {@code clikgate.close()} does this by itself.
   */
  public boolean disconnect(Duration timeout) {
    MessagesConnection open;
    synchronized (this) {
      open = connection;
      connection = null;
    }
    if (open != null) open.stop();
    return drain(timeout);
  }

  private MessagesConnection newConnection() {
    MessagesConnection.Owner owner =
        new MessagesConnection.Owner() {
          @Override
          public void declare(String workerId) {
            Messages.this.declare(workerId, RequestOptions.builder().maxRetries(0).build());
          }

          @Override
          public List<String> channels() {
            return Messages.this.channels();
          }

          @Override
          public void taken() {
            count(1);
          }

          @Override
          public void handle(String leaseId, @Nullable Object request) {
            try {
              RequestHandler.Handled handled = handler.handle(leaseId, request);
              String id = SendRequest.idOf(request);
              if (handled.outcome != null && id != null) sendResult(id, leaseId, handled.outcome, handled.attemptId);
            } finally {
              count(-1);
            }
          }
        };
    return new MessagesConnection(randomId(), owner, requester, log, handler.calls, concurrency, threads);
  }

  /** For tests: one turn of the connection, and the requests it brought handled. */
  int pollOnce() throws InterruptedException {
    MessagesConnection used;
    synchronized (this) {
      if (connection == null) connection = newConnection();
      used = connection;
    }
    int given = used.turn();
    drain(Duration.ofMinutes(1));
    return given;
  }

  /** For tests: functions that were left behind and still run. */
  int hung() {
    return handler.calls.hung();
  }

  private void count(int change) {
    synchronized (busyLock) {
      busy += change;
      if (busy == 0) busyLock.notifyAll();
    }
  }

  /** Sends what became of a request. Never throws. */
  private void sendResult(String id, String leaseId, SendOutcome outcome, String attemptId) {
    String shown = Text.shownId(id);
    try {
      requester.send(resultRequest(id, leaseId, outcome, attemptId));
    } catch (RuntimeException e) {
      ClikgateException known = e instanceof ClikgateException ? (ClikgateException) e : null;
      String code = known == null ? "error" : Text.shownCode(known.getCode());
      Integer status = known == null ? null : known.getHttpStatus();
      if (status != null && status == 409) log.debug("messages_result_not_needed", "the result of " + shown + " wasn't needed (" + code + ")");
      else log.error("messages_result_failed", "the result of " + shown + " (" + outcome.getStatus() + ") could not be sent (" + code + ")");
    }
  }

  private List<String> channels() {
    List<String> out = new ArrayList<>();
    for (MessageChannel<?> channel : MessageChannel.ALL) {
      if (handler.senders.containsKey(channel)) out.add(channel.getValue());
    }
    return out;
  }

  /**
   * Tells Clikgate which variables this server fills, how they are written and which channels it sends. {@link #connect()}
   * does this by itself.
   */
  public SendServer declare() {
    return declare(RequestOptions.NONE);
  }

  /** {@link #declare()} with per-call options. */
  public SendServer declare(RequestOptions options) {
    String id;
    synchronized (this) {
      id = connection == null ? workerId : connection.workerId;
    }
    return declare(id, options);
  }

  private SendServer declare(String workerId, RequestOptions options) {
    Map<String, Object> sdk = new LinkedHashMap<>();
    sdk.put("name", "java");
    sdk.put("version", Version.VERSION);
    List<Map<String, Object>> declared = new ArrayList<>();
    for (MessageVariable item : variables) {
      Map<String, Object> one = new LinkedHashMap<>();
      one.put("name", item.name);
      if (item.description != null) one.put("description", item.description);
      declared.add(one);
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("protocol", 1);
    body.put("worker_id", workerId);
    body.put("sdk", sdk);
    body.put("variable_style", style.getValue());
    body.put("channels", channels());
    body.put("variables", declared);
    ContentChecks checks = rules.get();
    if (checks != null) {
      // With these, Clikgate says at publish that a link wouldn't be sent. Hosts only: nothing about a customer
      Map<String, Object> links = new LinkedHashMap<>();
      links.put("domains", checks.domains());
      links.put("link_domains", checks.linkDomains());
      body.put("link_rules", links);
    }
    SendServer answer = new SendServer(data(new ApiRequest("POST", "/v1/send-requests/server").body(body).singleAttempt().options(options)));
    warnOfRefused(answer);
    return answer;
  }

  private void warnOfRefused(SendServer answer) {
    List<SendServer.RefusedVariable> refused = answer.getRefusedVariables();
    if (refused.isEmpty()) return;
    List<String> shown = new ArrayList<>();
    for (SendServer.RefusedVariable item : refused) {
      if (shown.size() == MAX_SHOWN) break;
      String name = item.getName();
      // A name that isn't one can be anything, an address included
      shown.add((name != null && VARIABLE_NAME.matcher(name).matches() ? name : "(not a name)") + ": " + Text.shownCode(item.getCode()));
    }
    log.warn("messages_variable_refused", refused.size() + " of the variables weren't taken (" + String.join(", ", shown) + ")");
  }

  @SuppressWarnings("unchecked")
  private @Nullable Map<String, ?> data(ApiRequest request) {
    Object data = requester.request(request).data;
    return data instanceof Map ? (Map<String, ?>) data : null;
  }

  // THE WEBHOOK ROUTE

  /**
   * The webhook route, for backends that can't keep a connection open (serverless). Add a webhook endpoint for
   * {@code send_request.created} with this address; its secret is read from {@code CLIKGATE_WEBHOOK_SECRET}. Mount it with
   * {@code ClikgateMessagesServlet} (javax or jakarta) or the Spring Boot starter. Clikgate waits 10 seconds for the answer.
   */
  public MessagesRoute handler() {
    return handler(
        () -> {
          String secret = System.getenv(SECRET_VARIABLE);
          return secret == null ? Collections.<String>emptyList() : Collections.singletonList(secret);
        });
  }

  /** {@link #handler()} with the endpoint's secret ({@code whsec_…}), or several during a rotation. */
  public MessagesRoute handler(String... secrets) {
    return handler(Arrays.asList(secrets));
  }

  /** {@link #handler(String...)} */
  public MessagesRoute handler(Collection<String> secrets) {
    List<String> kept = new ArrayList<>(secrets);
    return handler(() -> kept);
  }

  private MessagesRoute handler(Supplier<List<String>> secrets) {
    Supplier<List<String>> set =
        () -> {
          List<String> out = new ArrayList<>();
          for (String secret : secrets.get()) {
            if (secret != null && !secret.isEmpty()) out.add(secret);
          }
          return out;
        };
    return new MessagesRoute(set, requester.clock(), this::handleEvent);
  }

  /**
   * Handles a {@code send_request.created} event your own webhook route has <b>already verified</b>
   * ({@link com.clikgate.Webhooks#verify}), and returns what to answer Clikgate with. Never give it an event you didn't
   * verify.
   *
   * <pre>{@code
   * WebhookEvent event = Webhooks.verify(rawBody, signature, secret);
   * if ("send_request.created".equals(event.getType())) {
   *   MessagesRoute.Response answer = clikgate.messages().handleEvent(event);
   *   // answer with answer.getStatus(), answer.getHeaders() and answer.getBody()
   * }
   * }</pre>
   */
  public MessagesRoute.Response handleEvent(WebhookEvent event) {
    Map<String, ?> given = event.toMap();
    Object type = given.get("type");
    if (type instanceof String && !type.equals("send_request.created")) {
      log.warn(
          "messages_other_event",
          "the messages route got an event of another type, and did nothing with it. Give the endpoint send_request.created only, or verify the event yourself and call handleEvent for that type");
      return MessagesRoute.empty(200);
    }
    Object data = given.get("data");
    Object request = data instanceof Map ? ((Map<?, ?>) data).get("object") : null;
    Object leaseId = request instanceof Map ? ((Map<?, ?>) request).get("lease_id") : null;
    if (!(type instanceof String) || !(leaseId instanceof String) || ((String) leaseId).isEmpty()) return MessagesRoute.refuse(400, "invalid_payload", "The body is not a send request");
    count(1);
    try {
      return answerEvent((String) leaseId, request);
    } finally {
      count(-1);
    }
  }

  private MessagesRoute.Response answerEvent(String leaseId, Object request) {
    long began = requester.clock().nowMillis();
    RequestHandler.Handled handled = handler.handle(leaseId, request);
    if (handled == RequestHandler.Handled.START_REFUSED) return MessagesRoute.refuse(503, "start_refused", "The message could not be started");
    SendOutcome outcome = handled.outcome;
    String id = SendRequest.idOf(request);
    if (outcome == null || id == null) return MessagesRoute.empty(202);
    // Clikgate may have stopped waiting: a message that was sent is recorded all the same
    if (requester.clock().nowMillis() - began > LATE_ANSWER_MILLIS) sendResult(id, leaseId, outcome, handled.attemptId);
    Map<String, Object> answer = new LinkedHashMap<>(outcome.wire());
    answer.put("attempt_id", handled.attemptId);
    return MessagesRoute.json(200, answer);
  }

  // FILL

  /**
   * Fills the variables of a content: a pure function, the same one messages are filled with. {@code format} says where the
   * content goes: {@link FillFormat#HTML} escapes every value, the others don't. Throws {@link MissingVariablesException}
   * with every name that has neither a usable value nor a fallback. A value that holds or makes a link can't be used, and in
   * HTML neither can one that isn't in the text or in a quoted {@code alt} or {@code title}.
   *
   * <pre>{@code
   * clikgate.messages().fill("Hi {{first_name}}", Collections.singletonMap("first_name", "Ada"), FillFormat.TEXT);   // "Hi Ada"
   * }</pre>
   */
  public String fill(String content, @Nullable Map<String, ?> values, FillFormat format) {
    return fill(content, values, FillOptions.of(format));
  }

  /** {@link #fill(String, Map, FillFormat)} with variables and a style of your own. */
  public String fill(String content, @Nullable Map<String, ?> values, FillOptions options) {
    if (content == null) throw ErrorMapper.local("invalid_argument", "The content must be a string.", "content");
    if (options == null || options.format == null) return FillFormat.of(null).getValue(); // throws
    List<FillVariable> used = options.variables;
    if (used == null) {
      used = new ArrayList<>();
      for (MessageVariable item : variables) used.add(FillVariable.text(String.valueOf(item.name)));
      used.add(FillVariable.link("unsubscribe_url"));
    }
    for (FillVariable item : used) {
      if (item == null || item.name == null) throw ErrorMapper.local("invalid_argument", "Each variable needs a name.", "variables");
    }
    Filler filler = new Filler(used, values, options.style == null ? style : options.style);
    String out = filler.fill(content, options.format);
    if (!filler.missing().isEmpty()) throw new MissingVariablesException(filler.missing());
    return out;
  }

  // OPT-OUTS AND REPORTS

  /**
   * The customer opted out of a channel (your unsubscribe page, a "STOP" text): flows stop sending to them there. Throws
   * when Clikgate refuses it, so an opt-out is never lost without a word.
   */
  public void optOut(String customerId, MessageChannel<?> channel) {
    optOut(customerId, channel, null, RequestOptions.NONE);
  }

  /** {@link #optOut(String, MessageChannel)} with when the person chose (null: now), and per-call options. */
  public void optOut(String customerId, MessageChannel<?> channel, @Nullable Instant at, RequestOptions options) {
    one(OptOut.builder().customerId(customerId).channel(channel).at(at).build(), options);
  }

  /** The customer wants messages on a channel again. */
  public void optIn(String customerId, MessageChannel<?> channel) {
    optIn(customerId, channel, null, RequestOptions.NONE);
  }

  /** {@link #optIn(String, MessageChannel)} with when the person chose (null: now), and per-call options. */
  public void optIn(String customerId, MessageChannel<?> channel, @Nullable Instant at, RequestOptions options) {
    one(OptOut.builder().customerId(customerId).channel(channel).optedOut(false).at(at).build(), options);
  }

  private void one(OptOut item, RequestOptions options) {
    List<MessageReportResult.RejectedItem> refused = postOptOuts(Collections.singletonList(item.wire(now())), options).getRejected();
    if (refused.isEmpty()) return;
    String code = Text.shownCode(refused.get(0).getCode());
    throw ErrorMapper.local(code, "Clikgate refused the " + (item.optedOut ? "opt-out" : "opt-in") + " (" + code + ").", null);
  }

  /**
   * Reports up to 500 opt-outs and opt-ins at a time, e.g. those you had before. The answer says which were refused, by
   * position.
   */
  public MessageReportResult reportOptOuts(List<OptOut> optOuts) {
    return reportOptOuts(optOuts, RequestOptions.NONE);
  }

  /** {@link #reportOptOuts(List)} with per-call options. */
  public MessageReportResult reportOptOuts(List<OptOut> optOuts, RequestOptions options) {
    String now = now();
    return postOptOuts(wires(optOuts, "opt_outs", item -> item.wire(now)), options);
  }

  /** The time of this call, taken once: every retry sends the same. */
  private String now() {
    return Dates.format(Instant.ofEpochMilli(requester.clock().nowMillis()));
  }

  private MessageReportResult postOptOuts(List<Map<String, Object>> items, RequestOptions options) {
    return new MessageReportResult(data(new ApiRequest("POST", "/v1/message-opt-outs").body(Collections.singletonMap("opt_outs", items)).options(options)));
  }

  private static <T> List<Map<String, Object>> wires(@Nullable List<T> items, String param, Function<T, Map<String, Object>> wire) {
    if (items == null || items.isEmpty()) throw ErrorMapper.local("batch_empty", "Send at least one item.", param);
    if (items.size() > MAX_ITEMS) throw ErrorMapper.local("batch_too_large", "Send at most " + MAX_ITEMS + " items at a time.", param);
    List<Map<String, Object>> out = new ArrayList<>();
    for (T item : items) {
      if (item == null) throw ErrorMapper.local("invalid_argument", "Each item must be set.", param).withIndex(out.size());
      try {
        out.add(wire.apply(item));
      } catch (InvalidRequestException e) {
        throw e.withIndex(out.size());
      }
    }
    return out;
  }

  /** Which channels a customer opted out of. */
  public MessageOptOutStatus getOptOuts(String customerId) {
    return getOptOuts(customerId, RequestOptions.NONE);
  }

  /** {@link #getOptOuts(String)} with per-call options. */
  public MessageOptOutStatus getOptOuts(String customerId, RequestOptions options) {
    Map<String, Object> body = Collections.<String, Object>singletonMap("customer_id", Requester.requireId(customerId, "customer_id"));
    return new MessageOptOutStatus(data(new ApiRequest("POST", "/v1/message-opt-outs/lookup").body(body).options(options)));
  }

  /**
   * Reports what your provider said later (delivered, opened, bounced…), by the message's ID. At most 500 at a time.
   *
   * <pre>{@code
   * clikgate.messages().reportDelivery(Collections.singletonList(
   *     DeliveryReport.builder().id(messageId).status(DeliveryReport.DELIVERED).at(Instant.now()).build()));
   * }</pre>
   */
  public MessageReportResult reportDelivery(List<DeliveryReport> reports) {
    return reportDelivery(reports, RequestOptions.NONE);
  }

  /** {@link #reportDelivery(List)} with per-call options. */
  public MessageReportResult reportDelivery(List<DeliveryReport> reports, RequestOptions options) {
    Map<String, Object> body = Collections.<String, Object>singletonMap("reports", wires(reports, "reports", DeliveryReport::wire));
    return new MessageReportResult(data(new ApiRequest("POST", "/v1/send-requests/reports").body(body).options(options)));
  }

  // BY HAND

  private static ApiRequest startRequest(String id, String leaseId, String attemptId) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("lease_id", leaseId);
    body.put("attempt_id", attemptId);
    return new ApiRequest("POST", "/v1/send-requests/" + Requester.encodePathSegment(id) + "/start").body(body).singleAttempt();
  }

  private static ApiRequest resultRequest(String id, String leaseId, SendOutcome outcome, @Nullable String attemptId) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("lease_id", leaseId);
    if (attemptId != null) body.put("attempt_id", attemptId);
    body.putAll(outcome.wire());
    return new ApiRequest("POST", "/v1/send-requests/" + Requester.encodePathSegment(id) + "/result").body(body).singleAttempt();
  }

  /**
   * Says that a message is about to be sent. Only for an application that takes send requests in without this SDK's
   * connection or route: send nothing when this throws. A {@link com.clikgate.exception.ConflictException} means someone
   * else has it. Each call is an attempt of its own, and a lease is started by one attempt only ({@code already_started}). The answer has
   * the attempt's ID: give it to {@link #result(String, String, SendOutcome, String)}.
   */
  public SendRequestState start(String id, String leaseId) {
    return start(id, leaseId, null, RequestOptions.NONE);
  }

  /**
   * {@link #start(String, String)} with an attempt ID of your own, to ask again after an answer that never came: give both
   * calls the same one.
   *
   * @param attemptId 32 lower-case hex digits you made at random, or null for a fresh one
   */
  public SendRequestState start(String id, String leaseId, @Nullable String attemptId, RequestOptions options) {
    checkAttemptId(attemptId);
    String attempt = attemptId == null ? randomId() : attemptId;
    String request = Requester.requireId(id, "id");
    String lease = Requester.requireId(leaseId, "lease_id");
    Map<String, ?> answer = data(startRequest(request, lease, attempt).options(options));
    Map<String, Object> started = answer == null ? new LinkedHashMap<>() : new LinkedHashMap<>(answer);
    started.put("attempt_id", attempt);
    return new SendRequestState(started);
  }

  private static void checkAttemptId(@Nullable String attemptId) {
    if (attemptId != null && !ATTEMPT_ID.matcher(attemptId).matches()) throw ErrorMapper.local("invalid_argument", "attemptId must be 32 lower-case hex digits.", "attempt_id");
  }

  /**
   * Says what became of a message that was never started. For one that was, give the attempt's ID too: without it Clikgate
   * refuses a {@code retry}.
   */
  public SendRequestState result(String id, String leaseId, SendOutcome outcome) {
    return result(id, leaseId, outcome, null, RequestOptions.NONE);
  }

  /**
   * Says what became of a message; the counterpart of {@link #start(String, String)}. A
   * {@link com.clikgate.exception.ConflictException} is final: don't call it again.
   *
   * @param attemptId {@link SendRequestState#getAttemptId()} of the answer of {@code start}
   */
  public SendRequestState result(String id, String leaseId, SendOutcome outcome, @Nullable String attemptId) {
    return result(id, leaseId, outcome, attemptId, RequestOptions.NONE);
  }

  /** {@link #result(String, String, SendOutcome, String)} with per-call options. */
  public SendRequestState result(String id, String leaseId, SendOutcome outcome, @Nullable String attemptId, RequestOptions options) {
    checkAttemptId(attemptId);
    String request = Requester.requireId(id, "id");
    String lease = Requester.requireId(leaseId, "lease_id");
    if (outcome == null || !outcome.isKnown()) throw ErrorMapper.local("invalid_code", "The outcome's code isn't one Clikgate knows for its status. Use the constants of SendOutcome.", "code");
    return new SendRequestState(data(resultRequest(request, lease, outcome, attemptId).options(options)));
  }

  // CLOSING

  /** Internal: true while messages are in hand. */
  public boolean isBusy() {
    synchronized (busyLock) {
      return busy > 0;
    }
  }

  /** Internal: stops asking for messages, for good. Those in hand go on. */
  public void stop() {
    MessagesConnection open;
    synchronized (this) {
      closed = true;
      open = connection;
      connection = null;
    }
    if (open != null) open.stop();
  }

  /** Internal: waits until the messages in hand are answered, at most {@code timeout}. True when they are. */
  public boolean drain(Duration timeout) {
    long until = System.nanoTime() + Math.max(0, timeout.toNanos());
    synchronized (busyLock) {
      while (busy > 0) {
        long left = until - System.nanoTime();
        if (left <= 0) return false;
        try {
          TimeUnit.NANOSECONDS.timedWait(busyLock, left);
        } catch (InterruptedException e) {
          Thread.currentThread().interrupt();
          return busy == 0;
        }
      }
      return true;
    }
  }

  /** Whether it is connected, the channels and the variables' names. */
  @Override
  public synchronized String toString() {
    List<String> names = new ArrayList<>();
    for (MessageVariable item : variables) names.add(String.valueOf(item.name));
    return "Messages{connected=" + (connection != null) + ", channels=" + channels() + ", variables=" + names + "}";
  }
}
