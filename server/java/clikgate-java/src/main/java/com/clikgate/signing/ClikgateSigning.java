package com.clikgate.signing;

import com.clikgate.ClikgateLogger;
import com.clikgate.http.Transport;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/**
 * Message signing in the Clikgate client: {@code clikgate.signing()}. With signing keys in the environment
 * ({@code CLIKGATE_SIGNING_KEY}, {@code CLIKGATE_SIGNING_BACKUP_KEY}, {@code CLIKGATE_SIGNING_TEST_KEY}) or in
 * {@code Clikgate.builder().signing(s -> s.key(…))}, the client signs in-app messages by itself over an outgoing
 * connection with its own API key: no route, no open port. Without keys, signing stays off.
 *
 * <pre>{@code
 * // A backend without a long-lived process mounts the route instead (the servlet adapters wrap handler()):
 * servletContext.addServlet("clikgate-sign", new ClikgateSigningServlet(clikgate)).addMapping("/clikgate/sign");
 * }</pre>
 */
public final class ClikgateSigning implements AutoCloseable {
  private final @Nullable Signer signer;
  private final @Nullable SigningApi api;
  private final @Nullable SigningWorker worker;
  private final @Nullable HttpFetch fetch;
  private final SigningLogger logger;
  private final Supplier<@Nullable String> organization;

  private ClikgateSigning(@Nullable Signer signer, @Nullable SigningApi api, @Nullable SigningWorker worker, @Nullable HttpFetch fetch, SigningLogger logger, Supplier<@Nullable String> organization) {
    this.signer = signer;
    this.api = api;
    this.worker = worker;
    this.fetch = fetch;
    this.logger = logger;
    this.organization = organization;
  }

  /** The client's logger, as the signer's. */
  public static SigningLogger logger(final ClikgateLogger logger) {
    return new SigningLogger() {
      @Override
      public void info(String code, String message) {
        logger.info(code, message);
      }

      @Override
      public void warn(String code, String message) {
        logger.warn(code, message);
      }

      @Override
      public void error(String code, String message) {
        logger.error(code, message);
      }

      @Override
      public void debug(String code, String message) {
        logger.debug(code, message);
      }
    };
  }

  /**
   * Internal: called by the client's builder. Makes the signer (configuration errors are thrown here, never later),
   * logs the start-up line and starts the outgoing connection.
   *
   * @param organization the organisation ID, read from the server SDK config when a revocation needs it
   */
  public static ClikgateSigning start(
      @Nullable SigningOptions given, String apiKey, String baseUrl, Transport transport, ClikgateLogger clientLogger, Supplier<Long> nowMillis, String userAgent, String sdk, Supplier<@Nullable String> organization) {
    SigningOptions options = given == null ? new SigningOptions() : given.copy();
    SigningLogger logger = options.logger != null ? options.logger : logger(clientLogger);
    options.logger = logger;
    if (options.fetch == null) options.fetch = new TransportFetch(transport);
    if (options.now == null) options.now = nowMillis::get;
    if (options.sdk == null) options.sdk = sdk;
    Signer signer = Signer.create(options);
    // Without keys signing stays off, silently: no connection, no route, no log line
    if (signer == null) return new ClikgateSigning(null, null, null, null, logger, organization);
    SigningApi api = new HttpSigningApi(apiKey, baseUrl, options.fetch, userAgent);
    SigningWorker worker = new SigningWorker(signer, api, logger, options.sdk);
    // Logged when this process first starts to take requests. A client polls, so the line names the outgoing connection,
    // and the route too when a request key is set
    if (ANNOUNCED.compareAndSet(false, true)) signer.announce(signer.hasRequestKey() ? "outgoing connection and signing route" : "outgoing connection");
    worker.start();
    return new ClikgateSigning(signer, api, worker, options.fetch, logger, organization);
  }

  /** The start-up line is logged once per process. */
  private static final java.util.concurrent.atomic.AtomicBoolean ANNOUNCED = new java.util.concurrent.atomic.AtomicBoolean();

  /** For tests: lets the next client log the start-up line again. */
  static void forgetAnnouncement() {
    ANNOUNCED.set(false);
  }

  /** A client with signing off. */
  public static ClikgateSigning off() {
    return new ClikgateSigning(null, null, null, null, SigningLogger.NONE, () -> null);
  }

  /** True when signing keys are loaded and this client signs. */
  public boolean isOn() {
    return signer != null;
  }

  private Signer signer() {
    if (signer == null) {
      throw new SigningConfigurationException(
          "signing_no_keys", "Clikgate signing is off: set CLIKGATE_SIGNING_KEY (and the backup and test keys), or pass them with Clikgate.builder().signing(s -> s.key(…))");
    }
    return signer;
  }

  /** The signer itself (advanced): its keys, rules and the decision for a request. Throws when signing is off. */
  public Signer getSigner() {
    return signer();
  }

  /**
   * The signing route, for serverless backends that can't keep the outgoing connection. Clikgate calls it with the
   * request key from Settings › Signing ({@code CLIKGATE_SIGNING_REQUEST_KEY} or {@code signing(s -> s.requestKey(…))}).
   * Mount it with {@code ClikgateSigningServlet} (javax or jakarta) or the Spring Boot starter's controller. With
   * signing off it still returns a route, which answers every POST {@code 503 signing_off}: mounting it never fails
   * because the keys aren't there.
   */
  public SigningRoute handler() {
    return new SigningRoute(signer);
  }

  /**
   * The review page for approval links ({@code approval.links} in the settings file), at the address of
   * {@code approval.links.base_url}. GET shows the request; the page's form POSTs the decision.
   */
  public ApprovalPage approvalsHandler() {
    Signer s = signer();
    SigningApi calls = api;
    if (calls == null) throw new IllegalStateException("signing has no connection to Clikgate");
    return new ApprovalPage(s, calls, fetch);
  }

  /** Which keys are loaded (by key ID), where they came from and which rules apply; null when signing is off. */
  public @Nullable SigningStatus status() {
    return signer == null ? null : signer.status();
  }

  /**
   * Revokes the main key: makes the revocation notice signed with the backup key (which must be loaded here), switches
   * this process to the backup key and sends the notice to Clikgate, which puts it in every app's manifest. It can't be
   * undone. Every other signing server needs the backup key in {@code CLIKGATE_SIGNING_KEY} next.
   */
  public Signer.Revocation revoke(SigningKeyRole which) {
    return revoke(which, null);
  }

  /** {@link #revoke(SigningKeyRole)} naming your organisation ID ({@code org_…}). */
  public Signer.Revocation revoke(SigningKeyRole which, @Nullable String organizationId) {
    Signer s = signer();
    String org = organizationId;
    if (org == null && s.getRules().getOrganization() == null) org = organization.get();
    Signer.Revocation notice = s.revoke(which, org);
    if (api != null) {
      try {
        api.submitRevocation(notice.toMap());
        notice.sent = true;
      } catch (Exception e) {
        logger.error("signing_revocation_not_sent", "Clikgate signing: the revocation notice couldn't be sent to Clikgate; send it again with the notice this call returned");
      }
    }
    return notice;
  }

  /**
   * Sends a revocation notice to Clikgate again, after {@link #revoke} returned it with {@link Signer.Revocation#isSent()}
   * false. Throws when it can't be sent.
   */
  public void submitRevocation(Signer.Revocation notice) throws Exception {
    signer();
    if (api == null) throw new IllegalStateException("signing has no connection to Clikgate");
    api.submitRevocation(notice.toMap());
    notice.sent = true;
  }

  /** Stops the outgoing connection. */
  @Override
  public void close() {
    if (worker != null) worker.stop();
  }
}
