package com.clikgate.signing;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.DoubleSupplier;
import org.jspecify.annotations.Nullable;

/**
 * The outgoing connection: the signer asks Clikgate for work with a long poll, decides each request it is given and
 * sends the answer back. Several servers can run this at once; Clikgate gives each request to one of them, so each
 * request is signed once. The polling thread is a daemon: it never keeps the JVM alive.
 */
public final class SigningWorker {
  /** The shortest time between two polls that brought nothing, in milliseconds. */
  public static final long MIN_POLL_INTERVAL_MS = 1000;
  /** The longest wait after a failed poll, in milliseconds. */
  public static final long MAX_BACKOFF_MS = 30_000;
  /** The wait after Clikgate refused the API key, in milliseconds. */
  public static final long AUTH_BACKOFF_MS = 60_000;

  /** How the worker waits between polls (tests replace it). */
  @FunctionalInterface
  public interface Sleeper {
    void sleep(long millis) throws InterruptedException;
  }

  private final Signer signer;
  private final SigningApi api;
  private final SigningLogger logger;
  private final String sdk;
  private final int waitSeconds;
  private final int maxRequests;
  private final @Nullable Sleeper sleeper;
  private final DoubleSupplier random;
  private final String workerId;
  private final Object monitor = new Object();
  private volatile boolean running;
  private @Nullable Thread thread;
  private boolean authWarned;

  /**
   * @param waitSeconds how long one poll may wait for a request (0 to 25; 0 asks and returns at once)
   * @param maxRequests how many requests one poll may bring back (1 to 10)
   */
  public SigningWorker(Signer signer, SigningApi api, SigningLogger logger, String sdk, int waitSeconds, int maxRequests, @Nullable Sleeper sleeper, @Nullable DoubleSupplier random) {
    this.signer = signer;
    this.api = api;
    this.logger = logger;
    this.sdk = sdk;
    this.waitSeconds = Math.max(0, Math.min(25, waitSeconds));
    this.maxRequests = Math.max(1, Math.min(10, maxRequests));
    this.sleeper = sleeper;
    this.random = random != null ? random : () -> ThreadLocalRandom.current().nextDouble();
    byte[] id = new byte[16];
    new SecureRandom().nextBytes(id);
    this.workerId = Bytes.hexEncode(id);
  }

  public SigningWorker(Signer signer, SigningApi api, SigningLogger logger, String sdk) {
    this(signer, api, logger, sdk, 25, 4, null, null);
  }

  /** A random name for this process, so Clikgate can tell servers apart. Not a secret. */
  public String workerId() {
    return workerId;
  }

  /** Full jitter: a random wait up to 500 ms doubled for each failure in a row, capped at 30 s. */
  public static long backoffMs(int failures, double random) {
    return (long) Math.floor(random * Math.min(MAX_BACKOFF_MS, 500L * (1L << Math.min(failures, 16))));
  }

  /** The modes this worker can sign for: those it has keys for, and with a test API key only Test. */
  public List<String> modes() {
    List<String> out = new ArrayList<>();
    if (api.mode().equals("live") && !signer.signingKeys("live").isEmpty()) out.add("live");
    if (!signer.signingKeys("test").isEmpty()) out.add("test");
    return out;
  }

  private void answer(SigningApi.Leased leased) throws Exception {
    // Only the modes this server's API key covers: Clikgate is told which they are, and isn't taken at its word
    List<String> served = api.mode().equals("live") ? java.util.Arrays.asList("live", "test") : java.util.Collections.singletonList("test");
    SigningResponse response = signer.handle(leased.getRequest(), served);
    String taken = api.result(response.getId(), leased.getLeaseId(), response);
    if (taken.equals("signature_rejected")) {
      logger.error("signing_signature_rejected", "Clikgate signing: Clikgate didn't accept this server's signature. The public keys in Settings › Signing don't match the keys loaded here");
    } else if (taken.equals("key_revoked")) {
      logger.error("signing_key_revoked", "Clikgate signing: this server signed with a revoked key. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) here");
    } else if (!taken.equals("accepted")) {
      // Another server answered first, or this one was too slow: nothing to do
      logger.debug("signing_result_not_needed", "Clikgate signing: request " + response.getId() + " was already answered (" + taken + ")");
    }
  }

  /** The lease body this worker sends. */
  Map<String, @Nullable Object> leaseBody(List<String> modes) {
    SigningStatus status = signer.status();
    Map<String, @Nullable Object> body = new LinkedHashMap<>();
    body.put("protocol", 1L);
    body.put("worker_id", workerId);
    body.put("wait_seconds", (long) waitSeconds);
    body.put("max_requests", (long) maxRequests);
    body.put("modes", new ArrayList<Object>(modes));
    List<Object> keys = new ArrayList<>();
    for (SigningStatus.Key key : status.getKeys()) {
      if (key.isRevoked()) continue;
      Map<String, @Nullable Object> one = new LinkedHashMap<>();
      one.put("kid", key.getKeyId());
      one.put("role", key.getRole().wire());
      keys.add(one);
    }
    body.put("keys", keys);
    Map<String, @Nullable Object> info = new LinkedHashMap<>();
    info.put("core", Signer.CORE_VERSION);
    info.put("sdk", sdk);
    info.put("mode", status.getMode());
    info.put("rules", status.getRulesDigest());
    info.put("tables", status.getTables());
    body.put("signer", info);
    return body;
  }

  /**
   * One poll: asks for requests, decides each and sends the answers. Returns how many requests it was given. Throws
   * when Clikgate can't be reached or refuses the call.
   */
  public int pollOnce() throws Exception {
    List<String> modes = modes();
    if (modes.isEmpty()) return 0;
    SigningApi.LeaseAnswer lease = api.lease(leaseBody(modes));
    signer.noteRevoked(lease.getRevokedKeyIds());
    // At most what was asked for, one after another: a poll never costs more than its requests, and never all at once
    List<SigningApi.Leased> requests = lease.getRequests().size() > maxRequests ? lease.getRequests().subList(0, maxRequests) : lease.getRequests();
    for (SigningApi.Leased leased : requests) {
      try {
        answer(leased);
      } catch (Exception e) {
        logger.warn("signing_result_failed", "Clikgate signing: an answer couldn't be sent; Clikgate will offer the request again");
      }
    }
    return requests.size();
  }

  /** Starts polling on a daemon thread. It never throws and never keeps the JVM alive. */
  public synchronized void start() {
    if (running) return;
    if (api.mode().equals("test") && !signer.signingKeys("live").isEmpty()) {
      logger.warn("signing_test_api_key", "Clikgate signing: this server holds a live signing key but is connected with a test API key. It takes Test requests only; a Live request is refused here");
    }
    running = true;
    Thread t = new Thread(this::run, "clikgate-signing");
    t.setDaemon(true);
    thread = t;
    t.start();
  }

  public boolean isRunning() {
    return running;
  }

  private void pause(long millis) throws InterruptedException {
    if (millis <= 0) return;
    if (sleeper != null) {
      sleeper.sleep(millis);
      return;
    }
    synchronized (monitor) {
      long until = System.nanoTime() + millis * 1_000_000L;
      long left = millis;
      while (running && left > 0) {
        monitor.wait(left);
        left = (until - System.nanoTime()) / 1_000_000L;
      }
    }
  }

  private void run() {
    int failures = 0;
    while (running) {
      try {
        long started = System.nanoTime();
        int given = pollOnce();
        failures = 0;
        authWarned = false;
        if (modes().isEmpty()) pause(AUTH_BACKOFF_MS);
        // A long poll paces the loop by itself; an empty answer that came back at once must not become a busy loop
        else if (given == 0 && (System.nanoTime() - started) / 1_000_000L < MIN_POLL_INTERVAL_MS) pause(MIN_POLL_INTERVAL_MS);
      } catch (InterruptedException e) {
        break;
      } catch (Exception e) {
        if (!running) break;
        boolean refused = e instanceof SigningApi.ApiException && (((SigningApi.ApiException) e).getStatus() == 401 || ((SigningApi.ApiException) e).getStatus() == 403);
        try {
          if (refused) {
            if (!authWarned) {
              logger.error("signing_connection_refused", "Clikgate signing: Clikgate refused the API key for the signing connection. Signing waits until the key works");
              authWarned = true;
            }
            pause(AUTH_BACKOFF_MS);
          } else {
            failures++;
            if (failures == 3) logger.warn("signing_connection_failed", "Clikgate signing: Clikgate can't be reached. Publishing waits; trying again");
            pause(backoffMs(failures, random.getAsDouble()));
          }
        } catch (InterruptedException interrupted) {
          break;
        }
      }
    }
  }

  /** Stops polling. A poll that is waiting is left to end by itself; its answer is no longer used. */
  public void stop() {
    running = false;
    synchronized (monitor) {
      monitor.notifyAll();
    }
    Thread t = thread;
    if (t != null) {
      try {
        t.join(100);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
    }
  }
}
