package com.clikgate.messages;

import com.clikgate.exception.ClikgateException;
import com.clikgate.exception.ClikgateNetworkException;
import com.clikgate.http.Clock;
import com.clikgate.http.TransportResponse;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.LeaseLoop;
import com.clikgate.internal.Requester;
import com.clikgate.signing.HttpSigningApi;
import com.clikgate.signing.SigningApi;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import org.jspecify.annotations.Nullable;

/**
 * The outgoing connection for messages: the shared loop asks Clikgate for send requests, and each is handed out as soon
 * as it is here, on a thread of its own. A slow provider holds up its own request only. One object is one connection:
 * once stopped, it stays so.
 */
final class MessagesConnection implements LeaseLoop.Turns {
  private static final int WAIT_SECONDS = 25;
  private static final int MAX_LEASE_BYTES = 8_388_608;
  /** How often the server says again which variables it fills. */
  private static final long DECLARE_EVERY_MILLIS = 12 * 3600 * 1000L;

  /** What the connection needs from {@link Messages}. */
  interface Owner {
    void declare(String workerId);

    List<String> channels();

    /** Counts a request as in hand, before its thread runs. */
    void taken();

    /** Handles a request that was counted, and counts it off. Never throws. */
    void handle(String leaseId, @Nullable Object request);
  }

  /** A random name for this connection, so Clikgate can tell servers apart. Not a secret. */
  final String workerId;
  private final Owner owner;
  private final Requester requester;
  private final Clock clock;
  private final Log log;
  private final Calls calls;
  private final int concurrency;
  private final ExecutorService threads;
  private final LeaseLoop loop;
  private final Object places = new Object();
  private int taken;
  private boolean closed;
  private volatile boolean declareDue = true;
  private long declaredAt;
  private boolean opened;
  private boolean hungSaid;
  private @Nullable String refusal;

  MessagesConnection(String workerId, Owner owner, Requester requester, Log log, Calls calls, int concurrency, ExecutorService threads) {
    this.workerId = workerId;
    this.owner = owner;
    this.requester = requester;
    this.clock = requester.clock();
    this.log = log;
    this.calls = calls;
    this.concurrency = concurrency;
    this.threads = threads;
    this.loop = new LeaseLoop(this, "clikgate-messages", null, null);
  }

  void start() {
    loop.start();
  }

  /** Stops asking. Requests in hand go on. An answer that comes after this isn't used: its requests are offered again. */
  void stop() {
    synchronized (places) {
      closed = true;
      places.notifyAll();
    }
    loop.stop(0);
  }

  /** The variables or channels changed: the next turn says so. */
  void changed() {
    declareDue = true;
  }

  /** One turn: declares when it is due, waits for a free place, asks, and hands out what came back. */
  @Override
  public int turn() throws InterruptedException {
    try {
      return oneTurn();
    } catch (StackOverflowError | OutOfMemoryError e) {
      throw new IllegalStateException("The turn failed."); // a failed turn, not the end of the connection
    }
  }

  private int oneTurn() throws InterruptedException {
    if (declareDue || clock.nowMillis() - declaredAt >= DECLARE_EVERY_MILLIS) declare();
    int free = waitForPlaces();
    if (free == 0) return 0;
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("protocol", 1);
    body.put("worker_id", workerId);
    body.put("wait_seconds", WAIT_SECONDS);
    body.put("max_requests", free);
    body.put("channels", owner.channels());
    // One attempt, never longer than it asked to wait and a little more
    ApiRequest request = new ApiRequest("POST", "/v1/send-requests/lease").body(body).maxRetries(0).timeout(Duration.ofSeconds(WAIT_SECONDS + 10)).singleAttempt();
    List<SigningApi.Leased> requests = read(requester.send(request), free);
    synchronized (places) {
      if (closed) return 0;
      taken += requests.size();
      for (int i = 0; i < requests.size(); i++) owner.taken();
    }
    for (SigningApi.Leased leased : requests) {
      Runnable work = () -> one(leased);
      try {
        threads.execute(work);
      } catch (RuntimeException | OutOfMemoryError e) { // no thread can be made: one after another, then
        work.run();
      }
    }
    return requests.size();
  }

  private void one(SigningApi.Leased leased) {
    try {
      owner.handle(leased.getLeaseId(), leased.getRequest());
    } finally {
      synchronized (places) {
        taken--;
        places.notifyAll();
      }
    }
  }

  /** How many places are free, once there is one; 0 when the connection was closed. */
  private int waitForPlaces() throws InterruptedException {
    synchronized (places) {
      while (!closed) {
        if (calls.hung() >= Calls.MAX_HUNG) {
          if (!hungSaid) {
            hungSaid = true;
            log.error("messages_functions_hang", Calls.MAX_HUNG + " of your functions were too slow and still run. No new message is taken until some of them end");
          }
        } else {
          hungSaid = false;
          if (taken < concurrency) return concurrency - taken;
        }
        places.wait(1000);
      }
      return 0;
    }
  }

  private List<SigningApi.Leased> read(TransportResponse response, int free) {
    byte[] body = response.getBody();
    SigningApi.LeaseAnswer answer = body.length > MAX_LEASE_BYTES ? null : HttpSigningApi.readLeaseAnswer(new String(body, StandardCharsets.UTF_8), free, true);
    if (answer == null) throw new ClikgateNetworkException("The answer could not be read.", "invalid_response");
    refusal = null;
    if (!opened) {
      opened = true;
      log.info("messages_on", "connected; send requests come in over the outgoing connection");
    }
    return answer.getRequests();
  }

  private void declare() {
    declareDue = false;
    try {
      owner.declare(workerId);
    } catch (RuntimeException e) {
      Integer status = statusOf(e);
      if (status == null || status == 401 || status == 403 || status == 429 || status >= 500) {
        declareDue = true;
        throw e;
      }
      log.warn(
          "messages_declare_failed",
          "Clikgate didn't take this server's variables (" + Text.shownCode(((ClikgateException) e).getCode()) + "). Messages are still sent; it is tried again in 12 hours");
    }
    declaredAt = clock.nowMillis();
  }

  // What the loop asks for

  @Override
  public @Nullable Integer statusOf(Exception error) {
    return error instanceof ClikgateException ? ((ClikgateException) error).getHttpStatus() : null;
  }

  @Override
  public void refused(Exception error, boolean first) {
    boolean off = error instanceof ClikgateException && "flows_sending_off".equals(((ClikgateException) error).getCode());
    String now = off ? "messages_sending_off" : "messages_connection_refused";
    if (now.equals(refusal)) return;
    refusal = now;
    if (off) log.warn(now, "sending by flows is switched off for this organisation. The connection waits and asks again once a minute");
    else log.error(now, "Clikgate refused the API key for the messages connection. It needs the scope messages:send. The connection waits until the key works");
  }

  @Override
  public void unreachable() {
    log.warn("messages_connection_failed", "Clikgate can't be reached. No messages come in; trying again");
  }
}
