package com.clikgate.signing;

import static com.clikgate.signing.Vectors.key;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

/** The polling loop: back-off, a refused API key, revoked keys and the end of the loop. */
class SigningWorkerTest {
  private static Signer signer() {
    return signer(SigningLogger.NONE);
  }

  private static Signer signer(SigningLogger logger) {
    Signer signer =
        Signer.create(
            new SigningOptions()
                .key(key("ed25519 live key 1").signingKey)
                .backupKey(key("ed25519 backup key 1").signingKey)
                .env(Collections.<String, String>emptyMap())
                .logger(logger));
    if (signer == null) throw new IllegalStateException();
    return signer;
  }

  /** An API that fails the way it is told to, then has no work. */
  private static final class Failing implements SigningApi {
    final List<Integer> statuses;
    final List<String> revoked;
    int calls;

    Failing(List<Integer> statuses, List<String> revoked) {
      this.statuses = statuses;
      this.revoked = revoked;
    }

    @Override
    public String mode() {
      return "live";
    }

    @Override
    public synchronized LeaseAnswer lease(Map<String, @Nullable Object> body) throws Exception {
      int call = calls++;
      if (call < statuses.size()) throw new ApiException(statuses.get(call), "http_" + statuses.get(call));
      return new LeaseAnswer(Collections.<Leased>emptyList(), revoked);
    }

    @Override
    public String result(String requestId, String leaseId, SigningResponse response) {
      return "accepted";
    }

    @Override
    public @Nullable Object getRequest(String requestId) {
      return null;
    }

    @Override
    public void submitApproval(String requestId, String token) {}

    @Override
    public void submitRevocation(Map<String, @Nullable Object> notice) {}
  }

  private static final class Recorder implements SigningLogger {
    final List<String> codes = Collections.synchronizedList(new ArrayList<String>());

    @Override
    public void info(String code, String message) {
      codes.add(code);
    }

    @Override
    public void warn(String code, String message) {
      codes.add(code);
    }

    @Override
    public void error(String code, String message) {
      codes.add(code);
    }
  }

  @Test
  void backsOffWithFullJitterAndForeverOnErrors() throws Exception {
    List<Long> waits = Collections.synchronizedList(new ArrayList<Long>());
    CountDownLatch enough = new CountDownLatch(6);
    Recorder logger = new Recorder();
    Failing api = new Failing(java.util.Arrays.asList(500, 502, 503, 500, 500), Collections.<String>emptyList());
    SigningWorker worker =
        new SigningWorker(
            signer(),
            api,
            logger,
            "tests",
            0,
            4,
            millis -> {
              waits.add(millis);
              enough.countDown();
            },
            () -> 0.5);
    worker.start();
    assertTrue(enough.await(5, TimeUnit.SECONDS));
    worker.stop();
    // 500 ms doubled per failure in a row, times the random 0.5; then a second between empty answers
    assertEquals(java.util.Arrays.asList(500L, 1000L, 2000L, 4000L, 8000L, 1000L), new ArrayList<>(waits.subList(0, 6)));
    assertEquals(1, Collections.frequency(logger.codes, "signing_connection_failed"), "said once, at the third failure");
  }

  @Test
  void aRefusedKeyIsLoggedOnceAndTriedOnceAMinute() throws Exception {
    List<Long> waits = Collections.synchronizedList(new ArrayList<Long>());
    CountDownLatch enough = new CountDownLatch(3);
    Recorder logger = new Recorder();
    SigningWorker worker =
        new SigningWorker(
            signer(),
            new Failing(java.util.Arrays.asList(401, 403, 401), Collections.<String>emptyList()),
            logger,
            "tests",
            0,
            4,
            millis -> {
              waits.add(millis);
              enough.countDown();
            },
            () -> 0.5);
    worker.start();
    assertTrue(enough.await(5, TimeUnit.SECONDS));
    worker.stop();
    assertEquals(java.util.Arrays.asList(60_000L, 60_000L, 60_000L), new ArrayList<>(waits.subList(0, 3)));
    assertEquals(1, Collections.frequency(logger.codes, "signing_connection_refused"));
  }

  @Test
  void aRevokedMainKeyHandsOverToTheBackupKey() throws Exception {
    Recorder logger = new Recorder();
    Signer signer = signer(logger);
    String live = key("ed25519 live key 1").publicKey().getKeyId();
    SigningWorker worker = new SigningWorker(signer, new Failing(Collections.<Integer>emptyList(), Collections.singletonList(live)), logger, "tests");
    worker.pollOnce();
    List<SigningKey> keys = signer.signingKeys("live");
    assertEquals(1, keys.size());
    assertEquals(key("ed25519 backup key 1").publicKey().getKeyId(), keys.get(0).publicKey().getKeyId());
    assertTrue(logger.codes.contains("signing_key_revoked"));
    // The next lease no longer lists the revoked key
    List<Map<String, @Nullable Object>> sent = new ArrayList<>();
    new SigningWorker(signer, new SigningVectorsTest.FakeApi("live", sent), logger, "tests").pollOnce();
    assertEquals(1, Js.array(sent.get(0).get("keys")).size());
  }

  @Test
  void stopEndsTheLoopAndTheThreadIsADaemon() throws Exception {
    SigningWorker worker = new SigningWorker(signer(), new SigningVectorsTest.FakeApi("live", new ArrayList<Map<String, @Nullable Object>>()), SigningLogger.NONE, "tests", 0, 4, null, null);
    worker.start();
    Thread.sleep(100);
    boolean daemon = false;
    for (Thread t : Thread.getAllStackTraces().keySet()) {
      if (t.getName().equals("clikgate-signing")) daemon |= t.isDaemon();
    }
    assertTrue(daemon, "a poll never keeps the JVM alive");
    worker.stop();
    assertTrue(!worker.isRunning());
  }
}
