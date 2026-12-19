package com.clikgate.signing;

import com.clikgate.internal.LeaseLoop;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.DoubleSupplier;
import org.jspecify.annotations.Nullable;

/**
 * The outgoing connection: the signer asks Clikgate for work with a long poll, decides each request it is given and
 * sends the answer back. Several servers can run this at once; Clikgate gives each request to one of them, so each
 * request is signed once. The polling thread is a daemon: it never keeps the JVM alive.
 */
public final class SigningWorker {
  /** The shortest time between two polls that brought nothing, in milliseconds. */
  public static final long MIN_POLL_INTERVAL_MS = LeaseLoop.MIN_POLL_INTERVAL_MS;
  /** The longest wait after a failed poll, in milliseconds. */
  public static final long MAX_BACKOFF_MS = LeaseLoop.MAX_BACKOFF_MS;
  /** The wait after Clikgate refused the API key, in milliseconds. */
  public static final long AUTH_BACKOFF_MS = LeaseLoop.AUTH_BACKOFF_MS;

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
  private final String workerId;
  private final LeaseLoop loop;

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
    byte[] id = new byte[16];
    new SecureRandom().nextBytes(id);
    this.workerId = Bytes.hexEncode(id);
    this.loop = new LeaseLoop(new Polls(), "clikgate-signing", sleeper == null ? null : sleeper::sleep, random);
  }

  /** What this connection does in the shared loop. */
  private final class Polls implements LeaseLoop.Turns {
    @Override
    public int turn() throws Exception {
      return pollOnce();
    }

    @Override
    public boolean idle() {
      return modes().isEmpty();
    }

    @Override
    public @Nullable Integer statusOf(Exception error) {
      return error instanceof SigningApi.ApiException ? (Integer) ((SigningApi.ApiException) error).getStatus() : null;
    }

    @Override
    public void refused(Exception error, boolean first) {
      if (first) logger.error("signing_connection_refused", "Clikgate signing: Clikgate refused the API key for the signing connection. Signing waits until the key works");
    }

    @Override
    public void unreachable() {
      logger.warn("signing_connection_failed", "Clikgate signing: Clikgate can't be reached. Publishing waits; trying again");
    }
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
    return LeaseLoop.backoffMs(failures, random);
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
    if (loop.isRunning()) return;
    if (api.mode().equals("test") && !signer.signingKeys("live").isEmpty()) {
      logger.warn("signing_test_api_key", "Clikgate signing: this server holds a live signing key but is connected with a test API key. It takes Test requests only; a Live request is refused here");
    }
    loop.start();
  }

  public boolean isRunning() {
    return loop.isRunning();
  }

  /** Stops polling. A poll that is waiting is left to end by itself; its answer is no longer used. */
  public void stop() {
    loop.stop(100);
  }
}
