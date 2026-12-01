package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.LongSupplier;
import org.jspecify.annotations.Nullable;

/**
 * How message signing is set up. Nothing is needed when {@code CLIKGATE_SIGNING_KEY} (and the backup and test keys)
 * are set in the environment: signing turns on by itself. Keys given here win, and then no key variable is read.
 *
 * <pre>{@code
 * Clikgate clikgate = Clikgate.builder()
 *     .signing(s -> s.rules("./clikgate-signing.yaml"))
 *     .build();
 * }</pre>
 */
public final class SigningOptions {
  @Nullable List<Object> key;
  @Nullable List<Object> backupKey;
  @Nullable List<Object> testKey;
  @Nullable Object rules;
  @Nullable Boolean enabled;
  @Nullable ApprovalCallback approve;
  @Nullable Consumer<DecisionRecord> onDecision;
  @Nullable String requestKey;
  @Nullable List<String> allowedIps;
  @Nullable Integer trustedProxies;
  @Nullable String sdk;
  // Seams
  @Nullable Function<String, @Nullable String> env;
  @Nullable SigningLogger logger;
  @Nullable LongSupplier now;
  @Nullable Function<String, String> readFile;
  @Nullable VaultResolver vault;
  @Nullable HttpFetch fetch;

  public SigningOptions() {}

  private static List<Object> keys(Object[] values) {
    return new ArrayList<>(Arrays.asList(values));
  }

  /**
   * The main key ({@code cgsk_live_…}), or a key vault reference; several during a key change. After a revocation the
   * backup key goes here. Default: {@code CLIKGATE_SIGNING_KEY}.
   */
  public SigningOptions key(String... keys) {
    this.key = keys((Object[]) keys);
    return this;
  }

  /** A key of your own (an HSM, another vault) in place of a secret key. */
  public SigningOptions key(SigningKey... keys) {
    this.key = keys((Object[]) keys);
    return this;
  }

  /** The backup key ({@code cgsk_backup_…}) or a key vault reference. Default: {@code CLIKGATE_SIGNING_BACKUP_KEY}. */
  public SigningOptions backupKey(String... keys) {
    this.backupKey = keys((Object[]) keys);
    return this;
  }

  public SigningOptions backupKey(SigningKey... keys) {
    this.backupKey = keys((Object[]) keys);
    return this;
  }

  /** The test key ({@code cgsk_test_…}) or a key vault reference. Default: {@code CLIKGATE_SIGNING_TEST_KEY}. */
  public SigningOptions testKey(String... keys) {
    this.testKey = keys((Object[]) keys);
    return this;
  }

  public SigningOptions testKey(SigningKey... keys) {
    this.testKey = keys((Object[]) keys);
    return this;
  }

  /** The three slots from lists (secret keys, key vault references or {@link SigningKey}s), as configuration gives them. */
  public SigningOptions key(List<?> keys) {
    this.key = new ArrayList<Object>(keys);
    return this;
  }

  public SigningOptions backupKey(List<?> keys) {
    this.backupKey = new ArrayList<Object>(keys);
    return this;
  }

  public SigningOptions testKey(List<?> keys) {
    this.testKey = new ArrayList<Object>(keys);
    return this;
  }

  /** The path of the settings file ({@code clikgate-signing.yaml}). Default: {@code CLIKGATE_SIGNING_RULES}, else the built-in rules. */
  public SigningOptions rules(String path) {
    this.rules = path;
    return this;
  }

  /** The settings as data, in the shape of the file ({@code {"web": {"domains": [...]}}}). */
  public SigningOptions rules(Map<String, ?> settings) {
    this.rules = settings;
    return this;
  }

  /** Settings already read ({@link SigningRules#parse}). */
  public SigningOptions rules(SigningRules rules) {
    this.rules = rules;
    return this;
  }

  /** {@code false} keeps signing off whatever keys are set. */
  public SigningOptions enabled(boolean enabled) {
    this.enabled = enabled;
    return this;
  }

  /** For approval mode: your own answer for a request. */
  public SigningOptions approve(ApprovalCallback approve) {
    this.approve = approve;
    return this;
  }

  /** Called with every decision, for your own audit log. An exception thrown inside it is logged and ignored. */
  public SigningOptions onDecision(Consumer<DecisionRecord> onDecision) {
    this.onDecision = onDecision;
    return this;
  }

  /** For the signing route: the request key from Settings › Signing ({@code cgrk_…}). Default: {@code CLIKGATE_SIGNING_REQUEST_KEY}. */
  public SigningOptions requestKey(String requestKey) {
    this.requestKey = requestKey;
    return this;
  }

  /** For the signing route: the only addresses requests may come from ({@code 203.0.113.0/24}). Default: {@code CLIKGATE_SIGNING_ALLOWED_IPS}. */
  public SigningOptions allowedIps(String... ranges) {
    this.allowedIps = new ArrayList<>(Arrays.asList(ranges));
    return this;
  }

  public SigningOptions allowedIps(List<String> ranges) {
    this.allowedIps = new ArrayList<>(ranges);
    return this;
  }

  /** For the signing route: how many proxies of your own stand in front (for {@code X-Forwarded-For}). Default 0. */
  public SigningOptions trustedProxies(int count) {
    this.trustedProxies = count;
    return this;
  }

  /** Advanced (tests): where environment variables are read. Default: {@link System#getenv(String)}. */
  public SigningOptions env(Function<String, @Nullable String> env) {
    this.env = env;
    return this;
  }

  /** Advanced (tests): the environment as a map. */
  public SigningOptions env(Map<String, String> env) {
    Map<String, String> copy = Collections.unmodifiableMap(new java.util.HashMap<>(env));
    this.env = copy::get;
    return this;
  }

  /** Advanced: where the signer logs. Default: the client's logger. */
  public SigningOptions logger(SigningLogger logger) {
    this.logger = logger;
    return this;
  }

  /** Advanced (tests): the clock, in milliseconds since 1970. */
  public SigningOptions now(LongSupplier now) {
    this.now = now;
    return this;
  }

  /** Advanced (tests): how the settings file and token files are read. */
  public SigningOptions readFile(Function<String, String> readFile) {
    this.readFile = readFile;
    return this;
  }

  /** Advanced: your own key vault adapter, in place of the built-in ones. */
  public SigningOptions vault(VaultResolver vault) {
    this.vault = vault;
    return this;
  }

  /** Advanced: the HTTP call for approval webhooks and key vaults. Default: the client's transport. */
  public SigningOptions fetch(HttpFetch fetch) {
    this.fetch = fetch;
    return this;
  }

  /** Advanced: the name of the SDK, for the answer's {@code signer.sdk}. */
  public SigningOptions sdk(String sdk) {
    this.sdk = sdk;
    return this;
  }

  SigningOptions copy() {
    SigningOptions out = new SigningOptions();
    out.key = key;
    out.backupKey = backupKey;
    out.testKey = testKey;
    out.rules = rules;
    out.enabled = enabled;
    out.approve = approve;
    out.onDecision = onDecision;
    out.requestKey = requestKey;
    out.allowedIps = allowedIps;
    out.trustedProxies = trustedProxies;
    out.sdk = sdk;
    out.env = env;
    out.logger = logger;
    out.now = now;
    out.readFile = readFile;
    out.vault = vault;
    out.fetch = fetch;
    return out;
  }
}
