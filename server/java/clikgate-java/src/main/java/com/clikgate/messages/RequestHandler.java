package com.clikgate.messages;

import com.clikgate.exception.ClikgateException;
import com.clikgate.http.Clock;
import com.clikgate.signing.ContentChecks;
import java.lang.reflect.Array;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/**
 * What happens to one send request, whichever way it came in: the functions the application set, and the requests this
 * process has dealt with. Nothing here writes a customer ID, a contact, a value, content or an application's error
 * message anywhere: a line has the request's ID, its channel and a code.
 */
final class RequestHandler {
  /** How long a {@link ContactFunction} may take. */
  static final long CONTACT_TIMEOUT_MILLIS = 10_000;
  /** How many started requests a process remembers. */
  static final int MAX_STARTED = 10_000;

  /** The answer to a request. */
  static final class Handled {
    static final Handled NOTHING = new Handled(null, "");
    static final Handled START_REFUSED = new Handled(null, "");
    /** Null when there is none to give. */
    final @Nullable SendOutcome outcome;

    /** The attempt it is the answer of: only the one that started a request may give it back. */
    final String attemptId;

    private Handled(@Nullable SendOutcome outcome, String attemptId) {
      this.outcome = outcome;
      this.attemptId = attemptId;
    }
  }

  /** Says that a message is about to be sent. Throws when Clikgate doesn't take it. */
  interface Start {
    void start(String id, String leaseId, String attemptId);
  }

  volatile @Nullable ValuesFunction values;
  volatile @Nullable ContactFunction contact;
  final Map<MessageChannel<?>, SendFunction<?>> senders = new ConcurrentHashMap<>();

  private final boolean livemode;
  private final Clock clock;
  private final Log log;
  private final long valuesTimeoutMillis;
  private final long sendTimeoutMillis;
  private final Supplier<@Nullable ContentChecks> rules;
  private final Start start;
  final Calls calls = new Calls();
  private final Object lock = new Object();
  private final Set<String> inHand = new HashSet<>();
  /** The newest requests this process started, oldest first. */
  private final Set<String> started = new LinkedHashSet<>();

  RequestHandler(boolean livemode, Clock clock, Log log, MessagesOptions options, Supplier<@Nullable ContentChecks> rules, Start start) {
    this.livemode = livemode;
    this.clock = clock;
    this.log = log;
    this.valuesTimeoutMillis = Math.max(1, options.valuesTimeout.toMillis());
    this.sendTimeoutMillis = Math.max(1, options.sendTimeout.toMillis());
    this.rules = rules;
    this.start = start;
  }

  private static Handled answer(SendOutcome outcome) {
    return new Handled(outcome, "");
  }

  /** What a function returned, as it may go to Clikgate: a code that isn't one of its status is {@code failed}, {@code internal}. */
  private Handled answered(SendOutcome outcome, SendRequest request) {
    if (outcome.isKnown()) return answer(outcome);
    log.warn("messages_invalid_outcome", "an outcome of " + Text.shownId(request.id) + " has a code that isn't one of its status; it is sent as failed, internal");
    return answer(SendOutcome.FAILED_INTERNAL);
  }

  /** Handles one request. Never throws. Each handling is an attempt of its own, and its answer says which. */
  Handled handle(String leaseId, @Nullable Object value) {
    String attemptId = Messages.randomId();
    Handled handled = handle(leaseId, attemptId, value);
    return handled.outcome == null ? handled : new Handled(handled.outcome, attemptId);
  }

  private Handled handle(String leaseId, String attemptId, @Nullable Object value) {
    String id = SendRequest.idOf(value);
    if (id == null) return Handled.NOTHING;
    SendRequest request;
    try {
      request = SendRequest.read(value);
    } catch (RuntimeException e) {
      request = null;
    }
    if (request == null) return answer(SendOutcome.FAILED_INTERNAL);
    if (request.livemode != livemode) return answer(SendOutcome.failed(SendOutcome.NOT_CONFIGURED));
    if (isExpired(request)) return Handled.NOTHING;
    synchronized (lock) {
      if (started.contains(id) || !inHand.add(id)) return Handled.NOTHING;
    }
    try {
      return send(leaseId, attemptId, request);
    } catch (RuntimeException | StackOverflowError | OutOfMemoryError e) {
      // Nothing above throws; should it, it was before the send function (which is guarded by itself)
      log.error("messages_send_failed", Text.shownId(id) + " could not be handled");
      return answer(SendOutcome.FAILED_INTERNAL);
    } finally {
      synchronized (lock) {
        inHand.remove(id);
      }
    }
  }

  private boolean isExpired(SendRequest request) {
    return clock.nowMillis() >= request.expiresMillis;
  }

  private Handled send(String leaseId, String attemptId, SendRequest request) {
    SendFunction<?> send = senders.get(request.channel);
    if (send == null) return answer(SendOutcome.failed(SendOutcome.NOT_CONFIGURED));
    String shown = Text.shownId(request.id);

    ContentChecks checks;
    try {
      checks = rules.get();
    } catch (RuntimeException e) {
      return answer(SendOutcome.RETRY_INTERNAL);
    }
    if (checks != null) {
      String refused = ContentRules.refused(checks, request);
      if (refused != null) return answer(SendOutcome.failed(refused));
    }

    List<String> needed = request.needed();
    Map<String, String> given = null;
    boolean noValues = false;
    ValuesFunction onValues = values;
    if (!needed.isEmpty() && onValues != null) {
      ValuesRequest asked = new ValuesRequest(request.customerId, needed, request.channel);
      Calls.Called<Map<String, String>> called = calls.call(() -> picked(onValues.values(asked), needed), valuesTimeoutMillis);
      given = called.value;
      if (!called.ok()) {
        noValues = true;
        log.warn("messages_values_failed", "the values function " + called.why + " for " + shown + "; fallbacks are used");
      }
    }
    Filler filler = new Filler(request.variables, given, request.style);
    Object content = request.fill(filler);
    List<String> missing = filler.missing();
    if (!missing.isEmpty()) {
      missing.retainAll(needed);
      return answer(noValues && !missing.isEmpty() ? SendOutcome.retry(SendOutcome.VALUES_UNAVAILABLE) : SendOutcome.skipped(SendOutcome.MISSING_VARIABLE));
    }

    Object contact = null;
    ContactFunction onContact = this.contact;
    if (onContact != null) {
      ContactRequest asked = new ContactRequest(request.customerId, request.channel);
      Calls.Called<Object> called = calls.call(() -> contactOf(onContact.contact(asked)), CONTACT_TIMEOUT_MILLIS);
      if (!called.ok()) {
        log.warn("messages_contact_failed", "the contact function " + called.why + " for " + shown);
        return answer(SendOutcome.RETRY_INTERNAL);
      }
      contact = called.value;
      if (contact == null) return answer(SendOutcome.skipped(SendOutcome.NO_CONTACT));
      if (contact instanceof SendOutcome) return answered((SendOutcome) contact, request);
    }

    if (isExpired(request)) return Handled.NOTHING;
    try {
      start.start(request.id, leaseId, attemptId);
    } catch (RuntimeException e) {
      Integer status = e instanceof ClikgateException ? ((ClikgateException) e).getHttpStatus() : null;
      if (status != null && status == 409) return Handled.NOTHING;
      // Whether Clikgate took it isn't known: nothing is sent, and it is offered again
      if (status == null || status == 429 || status >= 500) return answer(SendOutcome.RETRY_INTERNAL);
      log.error("messages_start_failed", "Clikgate refused the start of " + shown + " (" + Text.shownCode(((ClikgateException) e).getCode()) + "); it was not sent");
      return Handled.START_REFUSED;
    }
    remember(request.id);

    Message message = request.message(contact, content);
    Calls.Called<SendOutcome> called = calls.call(() -> call(send, message), sendTimeoutMillis);
    if (!called.ok()) {
      log.error("messages_send_failed", "the " + request.channel + " send function " + called.why + " for " + shown);
      if (called.ran) return answer(SendOutcome.FAILED_INTERNAL); // the provider may have taken it: never a second try
      forget(request.id);
      return answer(SendOutcome.RETRY_INTERNAL);
    }
    Handled handled = called.value == null ? answer(SendOutcome.accepted()) : answered(called.value, request);
    if (handled.outcome != null && handled.outcome.isRetry()) forget(request.id);
    return handled;
  }

  /** The function is of the message's channel: {@link Messages#onSend} takes no other. */
  @SuppressWarnings("unchecked")
  private static @Nullable SendOutcome call(SendFunction<?> send, Message message) throws Exception {
    return ((SendFunction<Message>) send).send(message);
  }

  /** The texts and whole numbers that were asked for, read while the function's time runs: a map can be slow or lazy. */
  private static Map<String, String> picked(@Nullable Map<String, ?> values, List<String> needed) {
    Map<String, String> out = new HashMap<>();
    if (values == null) return out;
    for (String name : needed) {
      String text = Filler.plain(values.get(name));
      if (text != null) out.put(name, text);
    }
    return out;
  }

  /** The contact out of its {@code Optional}; null when there is none. */
  private static @Nullable Object contactOf(@Nullable Object given) {
    Object contact = given instanceof Optional ? ((Optional<?>) given).orElse(null) : given;
    if (contact == null) return null;
    boolean empty =
        contact instanceof CharSequence
            ? ((CharSequence) contact).length() == 0
            : contact instanceof Collection
                ? ((Collection<?>) contact).isEmpty()
                : contact instanceof Map ? ((Map<?, ?>) contact).isEmpty() : contact.getClass().isArray() && Array.getLength(contact) == 0;
    return empty ? null : contact;
  }

  private void remember(String id) {
    synchronized (lock) {
      started.add(id);
      if (started.size() > MAX_STARTED) {
        Iterator<String> oldest = started.iterator();
        oldest.next();
        oldest.remove();
      }
    }
  }

  private void forget(String id) {
    synchronized (lock) {
      started.remove(id);
    }
  }
}
