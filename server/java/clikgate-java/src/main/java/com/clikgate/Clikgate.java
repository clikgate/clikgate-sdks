package com.clikgate;

import com.clikgate.api.ApiClient;
import com.clikgate.exception.ConfigurationException;
import com.clikgate.http.Clock;
import com.clikgate.http.RequestOptions;
import com.clikgate.http.SocketTransport;
import com.clikgate.http.Transport;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Guard;
import com.clikgate.internal.Hidden;
import com.clikgate.internal.Requester;
import com.clikgate.internal.UserAgent;
import com.clikgate.messages.Messages;
import com.clikgate.messages.MessagesOptions;
import com.clikgate.model.PersonIdentified;
import com.clikgate.model.ServerSdkConfig;
import com.clikgate.model.WebhookEvent;
import com.clikgate.signing.ClikgateSigning;
import com.clikgate.signing.ContentChecks;
import com.clikgate.signing.SigningOptions;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.Consumer;
import java.util.function.DoubleSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The Clikgate client. Create one and reuse it: it is thread-safe.
 *
 * <pre>{@code
 * Clikgate clikgate = Clikgate.fromEnv();   // reads CLIKGATE_API_KEY
 * clikgate.goal("account_opened", Goal.builder().clickId(clickId).reference("APP-55231").value(new BigDecimal("2000000")).build());
 * }</pre>
 *
 * <p>Kotlin: {@code val clikgate = Clikgate.builder().apiKey(key).build()}.
 */
public final class Clikgate implements AutoCloseable {
  private static final Pattern KEY = Pattern.compile("cg_(live|test)_[A-Za-z0-9_]+");
  private static final Pattern PARAM = Pattern.compile("[A-Za-z0-9_]{1,32}");
  private static final Duration SHUTDOWN_FLUSH = Duration.ofSeconds(5);
  private static final Set<Clikgate> CLIENTS = Collections.synchronizedSet(Collections.newSetFromMap(new WeakHashMap<Clikgate, Boolean>()));
  private static volatile boolean hookInstalled;

  private final String mode;
  private final Core core;
  private final GoalSender sender;
  private final SendMode sendMode;
  private final Goals goals;
  private final Conversions conversions;
  private final Payments payments;
  private final Links links;
  private final Clicks clicks;
  private final KnownCustomers knownCustomers;
  private final Referrals referrals;
  private final ReferralCodes referralCodes;
  private final CreatorProgramme creatorProgramme;
  private final Privacy privacy;
  private final People people;
  private final Customers customers;
  private final Segments segments;
  private final QuestionAnswers questionAnswers;
  private final Flows flows;
  private final WebsiteMessages websiteMessages;
  private final DiscountCodeLists discountCodeLists;
  private final CustomerImports customerImports;
  private final Installs installs;
  private final Installations installations;
  private final Carts carts;
  private final Push push;
  private final Codes codes;
  private final ClickIds clickIds;
  private final ApiClient api;
  private final Clock clock;
  private final @Nullable SocketTransport ownTransport;
  private final Hidden<String> identitySecret;
  private final Hidden<Map<String, String>> identitySecrets;
  private final ClikgateSigning signing;
  private final Messages messages;
  private volatile boolean closed;

  private Clikgate(Builder b) {
    String apiKey = b.apiKey != null ? b.apiKey : System.getenv("CLIKGATE_API_KEY");
    if (apiKey == null || apiKey.isEmpty()) {
      throw new ConfigurationException("No API key: call apiKey(…) or set CLIKGATE_API_KEY (cg_live_… or cg_test_…).", "missing_api_key", null, null, "apiKey", null, null);
    }
    Matcher m = KEY.matcher(apiKey);
    if (!m.matches()) {
      throw new ConfigurationException("The API key is " + keyType(apiKey) + ". Server SDKs need a cg_live_… or cg_test_… API key from Developers › API keys & clients.", "invalid_api_key", null, null, "apiKey", null, null);
    }
    this.mode = m.group(1);
    // Held out of sight: no text form or serialisation of the client shows an identity secret
    this.identitySecret = new Hidden<>(b.identitySecret);
    this.identitySecrets = new Hidden<>(b.identitySecrets == null ? null : Collections.unmodifiableMap(new LinkedHashMap<>(b.identitySecrets)));
    String env = System.getenv("CLIKGATE_BASE_URL");
    String baseUrl = b.baseUrl != null ? b.baseUrl : (env != null && !env.isEmpty() ? env : "https://api.clikgate.com");
    while (baseUrl.endsWith("/")) {
      baseUrl = baseUrl.substring(0, baseUrl.length() - 1);
    }
    URI uri;
    try {
      uri = URI.create(baseUrl);
    } catch (IllegalArgumentException e) {
      throw invalid("baseUrl", "baseUrl is not a URL.");
    }
    String host = uri.getHost();
    boolean local = "localhost".equals(host) || "127.0.0.1".equals(host) || "[::1]".equals(host);
    if (host == null || !("https".equals(uri.getScheme()) || ("http".equals(uri.getScheme()) && local))) {
      throw invalid("baseUrl", "baseUrl must use https:// (http:// only for localhost).");
    }
    if (b.timeout.isNegative() || b.timeout.isZero() || b.timeout.compareTo(Duration.ofMinutes(10)) > 0) {
      throw invalid("timeout", "timeout must be more than 0 and at most 10 minutes.");
    }
    range("maxRetries", b.maxRetries, 0, 10);
    range("batchSize", b.batchSize, 1, 500);
    range("maxQueueSize", b.maxQueueSize, 1, 1_000_000);
    if (b.flushInterval.isNegative() || b.flushInterval.isZero() || b.flushInterval.compareTo(Duration.ofHours(1)) > 0) {
      throw invalid("flushInterval", "flushInterval must be more than 0 and at most 1 hour.");
    }
    String clickIdParam = b.clickIdParam;
    if (clickIdParam != null && !PARAM.matcher(clickIdParam).matches()) {
      throw invalid("clickIdParam", "clickIdParam must be 1-32 letters, digits or underscores.");
    }
    Transport transport = b.transport;
    SocketTransport own = null;
    if (transport == null) {
      if (b.noProxy) {
        own = SocketTransport.noProxy();
      } else if (b.proxy != null) {
        URI p;
        try {
          p = URI.create(b.proxy);
        } catch (IllegalArgumentException e) {
          throw invalid("proxy", "proxy must be an http:// or https:// URL.");
        }
        if (!("http".equals(p.getScheme()) || "https".equals(p.getScheme())) || p.getHost() == null) {
          throw invalid("proxy", "proxy must be an http:// or https:// URL.");
        }
        own = SocketTransport.withProxy(p);
      } else {
        own = SocketTransport.systemDefault();
      }
      transport = own;
    }
    this.ownTransport = own;
    this.clock = b.clock;
    Requester requester = new Requester(apiKey, baseUrl, b.timeout, b.maxRetries, UserAgent.current(), transport, b.clock, b.random);
    ClikgateLogger logger = b.logger != null ? b.logger : ClikgateLogger.standard();
    this.core = new Core(requester, logger, b.privateMode, b.onError);
    Core forConfig = this.core;
    MessagesOptions messagesOptions = b.messages;
    // It names this client, not its parts: a client that takes messages in is kept until it is closed
    this.messages = new Messages(messagesOptions, core, mode.equals("live"), () -> ContentChecks.of(Clikgate.this.signing));
    Clock clockForSigning = b.clock;
    // Message signing: on by itself when signing keys are set (configuration errors are thrown here)
    this.signing =
        ClikgateSigning.start(
            b.signing,
            apiKey,
            baseUrl,
            transport,
            logger,
            clockForSigning::nowMillis,
            UserAgent.current(),
            "clikgate-java/" + Version.VERSION,
            () -> {
              ServerSdkConfig cfg = forConfig.config();
              return cfg == null ? null : cfg.getOrganizationId();
            });
    this.sendMode = b.sendMode;
    this.sender = new GoalSender(core, b.batchSize, b.maxQueueSize, b.flushInterval);
    this.goals = new Goals(core);
    this.conversions = new Conversions(core);
    this.payments = new Payments(core);
    this.links = new Links(core);
    this.clicks = new Clicks(core);
    this.knownCustomers = new KnownCustomers(core);
    this.referrals = new Referrals(core);
    this.referralCodes = new ReferralCodes(core);
    this.creatorProgramme = new CreatorProgramme(core);
    this.privacy = new Privacy(core);
    this.people = new People(core);
    this.customers = new Customers(core);
    this.segments = new Segments(core);
    this.questionAnswers = new QuestionAnswers(core);
    this.flows = new Flows(core);
    this.websiteMessages = new WebsiteMessages(core);
    this.discountCodeLists = new DiscountCodeLists(core);
    this.customerImports = new CustomerImports(core);
    this.installs = new Installs(core);
    this.installations = new Installations(core);
    this.carts = new Carts(core);
    this.push = new Push(core);
    this.codes = new Codes(core);
    Core c = core;
    this.clickIds =
        new ClickIds(
            () -> {
              if (clickIdParam != null) {
                return clickIdParam;
              }
              ServerSdkConfig cfg = c.peekConfig();
              String fromConfig = cfg == null ? null : cfg.getClickIdParam();
              return fromConfig != null ? fromConfig : "cgid";
            });
    this.api = new ApiClient(requester);
    if (b.shutdownHooks) {
      register(this);
    }
  }

  /** A client configured from the environment ({@code CLIKGATE_API_KEY}, {@code CLIKGATE_BASE_URL}). */
  public static Clikgate fromEnv() {
    return builder().build();
  }

  public static Builder builder() {
    return new Builder();
  }

  /** {@code live} or {@code test}, from the API key prefix. */
  public String mode() {
    return mode;
  }

  /** The mode: never the API key or an identity secret. */
  @Override
  public String toString() {
    return "Clikgate{mode=" + mode + "}";
  }

  /** Goal events. */
  public Goals goals() {
    return goals;
  }

  /** Conversions (older API). */
  public Conversions conversions() {
    return conversions;
  }

  /**
   * Payments your server confirms right after its own verification with the gateway:
   * {@code payments().fromPaystack(verifyResponse)}, {@code fromFlutterwave}, {@code fromMonnify},
   * {@code fromStripe} and {@code confirm(...)}.
   */
  public Payments payments() {
    return payments;
  }

  /** Links. */
  public Links links() {
    return links;
  }

  /** Clicks. */
  public Clicks clicks() {
    return clicks;
  }

  /** Existing customers from before you added Clikgate: {@code importCustomers} and {@code remove}. */
  public KnownCustomers knownCustomers() {
    return knownCustomers;
  }

  /**
   * Referrals: {@code getOrCreateReferrer}, {@code getOrCreateDefaultReferrer}, {@code getReferrer},
   * {@code findReferrer}, {@code get}, {@code list}, {@code qualify}, {@code disqualify}, {@code completeStep},
   * {@code importReferrers}, {@code blockReferrer}, {@code unblockReferrer}, {@code updateReferrer}, and the
   * programme's {@code pauseProgram}, {@code resumeProgram}, {@code archiveProgram}, {@code restoreProgram} and
   * {@code makeDefaultProgram}.
   */
  public Referrals referrals() {
    return referrals;
  }

  /**
   * Custom referral codes: {@code create}, {@code list}, {@code listPage}, {@code get}, {@code update},
   * {@code disable}, {@code enable}, {@code check} and {@code suggest}.
   */
  public ReferralCodes referralCodes() {
    return referralCodes;
  }

  /**
   * Your creator programme: {@code listEarnings}, {@code listCreators}, {@code getCreator}, {@code addCreator},
   * {@code approve}, {@code reject}, {@code hold}, {@code reverse}, reward delivery ({@code markDelivered},
   * {@code markDeliveryFailed}, {@code retryDelivery}, {@code markGiven}), {@code linkUser}, {@code unlinkUser},
   * {@code addStatementAdjustment} and {@code createTestReward}.
   */
  public CreatorProgramme creatorProgramme() {
    return creatorProgramme;
  }

  /** Privacy requests: {@code createRequest} and {@code getRequest}. */
  public Privacy privacy() {
    return privacy;
  }

  /** People: {@code get}, {@code search} and {@code setLabel}. */
  public People people() {
    return people;
  }

  /**
   * The Customer Trail, by your customer ID: {@code get}, {@code list}, {@code listPage}, {@code timeline},
   * {@code setAttributes}, {@code setTags}, {@code listTags}, {@code export}, {@code delete} and {@code getDeletion}.
   */
  public Customers customers() {
    return customers;
  }

  /**
   * Segments and manual groups: {@code list}, {@code get}, {@code create}, {@code update}, {@code delete},
   * {@code members}, {@code membersPage}, {@code addMembers}, {@code removeMembers} and {@code summary}.
   */
  public Segments segments() {
    return segments;
  }

  /** Answers to the question blocks of in-app messages: {@code list}, {@code listPage}, {@code lookup}, {@code lookupPage}, {@code summary} and {@code export}. */
  public QuestionAnswers questionAnswers() {
    return questionAnswers;
  }

  /**
   * Flows: {@code list}, {@code listPage}, {@code get}, {@code create}, {@code update}, {@code archive}, {@code check},
   * {@code publish}, {@code approve}, {@code reject}, {@code pause}, {@code resume}, {@code duplicate},
   * {@code versions}, {@code getVersion}, {@code restoreVersion}, {@code addPeople}, {@code addSegment},
   * {@code removePeople}, {@code removeEveryone}, {@code results}, {@code performance}, {@code abTests},
   * {@code abTestBreakdown}, {@code pickAbTestWinner}, {@code breakdown}, {@code export} and {@code pushResults}.
   */
  public Flows flows() {
    return flows;
  }

  /**
   * Website messages: {@code list}, {@code listPage}, {@code get}, {@code create}, {@code update}, {@code archive},
   * {@code versions}, {@code checks}, {@code publish}, {@code approve}, {@code pause}, {@code end}, {@code duplicate},
   * {@code reject}, {@code pickWinner}, {@code results} and {@code abBreakdown}.
   */
  public WebsiteMessages websiteMessages() {
    return websiteMessages;
  }

  /** Discount code lists: {@code list}, {@code get}, {@code create}, {@code update}, {@code delete} and {@code addCodes}. */
  public DiscountCodeLists discountCodeLists() {
    return discountCodeLists;
  }

  /** Customer imports: {@code importRows}, {@code list} and {@code get}. */
  public CustomerImports customerImports() {
    return customerImports;
  }

  /** App installs: {@code getByCustomer} and {@code getByInstallation}. */
  public Installs installs() {
    return installs;
  }

  /**
   * Uninstalls reported by your server: {@code reportUninstalled}, {@code reportStillInstalled},
   * {@code reportNoPushToken}, {@code reportPushResults} and {@code getCheckRequest}. The provider helpers are static:
   * {@link Installations#pushResultFromApns} and {@link Installations#pushResultFromFcm}.
   */
  public Installations installations() {
    return installations;
  }

  /** Cart events from your server: {@code reportEvents}. */
  public Carts carts() {
    return carts;
  }

  /**
   * Push sent by Clikgate: {@code getSendingStatus}, {@code updateSending}, {@code setApnsCredentials},
   * {@code setFcmCredentials}, {@code listCredentials}, {@code deleteCredentials} and {@code testCredentials}.
   */
  public Push push() {
    return push;
  }

  /** Offline codes: {@code redeem}. */
  public Codes codes() {
    return codes;
  }

  /** Click-ID helpers using this client's {@code clickIdParam} (or the organisation's, from config). */
  public ClickIds clickIds() {
    return clickIds;
  }

  /**
   * Message signing: your own server signs every in-app message before it can be published. On by itself when
   * {@code CLIKGATE_SIGNING_KEY} (and the backup and test keys) are set, or keys are given with
   * {@link Builder#signing(Consumer)}; off otherwise.
   *
   * <pre>{@code
   * clikgate.signing().status();                          // which keys and rules are loaded (key IDs only)
   * clikgate.signing().revoke(SigningKeyRole.LIVE);       // the main key leaked: switch to the backup key
   * }</pre>
   */
  public ClikgateSigning signing() {
    return signing;
  }

  /**
   * Messages your own server sends for a flow: a flow's email, SMS or push step asks this server to send, with your
   * provider and your customers' addresses, which never leave it. Give it your functions and call {@code connect()}, or
   * mount {@code handler()}.
   *
   * <pre>{@code
   * clikgate.messages().onSend(MessageChannel.EMAIL, message -> mailer.send(message)).connect();
   * }</pre>
   */
  public Messages messages() {
    return messages;
  }

  /** Every API-key operation, generated from openapi.json ("advanced"). */
  public ApiClient api() {
    return api;
  }

  /**
   * Record a goal without waiting. <b>Never throws</b>: failures go to the logger and {@code onError}.
   * In background mode the event is queued and a daemon thread sends it in batches.
   *
   * <pre>{@code
   * clikgate.goal("account_opened", Goal.builder().clickId(application.getClickId()).reference("APP-55231").value(2_000_000L).currency("NGN").build());
   * }</pre>
   */
  public void goal(String key, Goal goal) {
    try {
      if (closed) {
        core.report(ErrorMapper.local("client_closed", "This Clikgate client is closed.", null), new ErrorContext("goal", shown(key, goal), true));
        return;
      }
      Map<String, Object> wire;
      try {
        wire = Goals.wire(key, goal);
      } catch (RuntimeException e) {
        core.report(ErrorMapper.wrap(e), new ErrorContext("goal", shown(key, goal), true));
        return;
      }
      if (sendMode == SendMode.BACKGROUND) {
        sender.enqueue(wire);
        return;
      }
      sender.post(
          () -> {
            try {
              Goals.checkBeforeSend(core, core.guardState(), wire);
              Goals.sendWire(core, wire, null);
            } catch (RuntimeException e) {
              core.report(ErrorMapper.wrap(e), new ErrorContext("goal", shown(key, goal), true));
            }
          });
    } catch (RuntimeException ignored) {
      // goal() never throws, whatever happens
    }
  }

  private List<Map<String, String>> shown(@Nullable String key, @Nullable Goal goal) {
    Map<String, String> m = new LinkedHashMap<>();
    m.put("goal", String.valueOf(key));
    m.put("reference", core.shownReference(goal == null ? null : goal.reference));
    return Collections.singletonList(m);
  }

  /**
   * Create an identity token for the signed-in user (path A of https://clikgate.com/docs/identify-users).
   * Return it in your sign-in and "current user" responses; the app passes it to the mobile SDK's {@code identifyUser()}.
   * Uses the builder's {@code identitySecret} / {@code identitySecrets}, else {@code CLIKGATE_IDENTITY_SECRET} /
   * {@code CLIKGATE_IDENTITY_SECRETS}. No network call. Throws {@code ClikgateServerOnlyException} in an Android app.
   *
   * <pre>{@code
   * response.put("clikgateIdentityToken", clikgate.createIdentityToken(user.getId()));
   * }</pre>
   */
  public String createIdentityToken(String customerId) {
    return createIdentityToken(customerId, null);
  }

  /** {@link #createIdentityToken(String)} with that app's secret, for several apps. */
  public String createIdentityToken(String customerId, @Nullable String appId) {
    return IdentityTokens.createWith(IdentityTokens.onAndroid(), identitySecret.reveal(), identitySecrets.reveal(), System::getenv, customerId, appId, null, null);
  }

  /**
   * A version 2 identity token that also carries when the person became your customer, so Clikgate can
   * tell an existing customer from a new one. {@code appId} may be null. A null {@code customerSince} (no stored
   * account date) makes a version 1 token, the same as {@link #createIdentityToken(String, String)}.
   *
   * <pre>{@code
   * response.put("clikgateIdentityToken", clikgate.createIdentityToken(user.getId(), null, user.getCreatedAt()));
   * }</pre>
   */
  public String createIdentityToken(String customerId, @Nullable String appId, @Nullable Instant customerSince) {
    if (customerSince == null) return createIdentityToken(customerId, appId);
    return IdentityTokens.createWith(
        IdentityTokens.onAndroid(), identitySecret.reveal(), identitySecrets.reveal(), System::getenv, customerId, appId, null, null, customerSince.getEpochSecond());
  }

  /**
   * Tell Clikgate who a person is ({@code POST /v1/people/identify}): a click, an app installation
   * ({@code installation}, or {@code installationId} with an optional {@code appId}) or your {@code customerId}, at
   * least one. With a click or installation, {@code customerId}
   * links it to that customer. {@code label} is what your team sees instead of the click ID (1-80 characters,
   * {@code ""} clears it; Growth and up). Always verified (your server), so it also satisfies a referral program's
   * {@code require_identity_token}. In private mode {@code customerId} is refused locally and {@code label} needs
   * "Allow labels in private mode". {@code customerSince} is when they became your customer, so existing
   * customers are never counted as referrals or new customers; it is refused in private mode too.
   *
   * <p>Path B of https://clikgate.com/docs/identify-users (no identity secret or token): the app sends the
   * {@code Clikgate-Installation} header (from the mobile SDK) to your server. After your own sign-in check succeeds,
   * and at every signed-in app open, pass the header as {@code installation} with your signed-in user's ID as
   * {@code customerId} (never a customer ID read from the request). A missing or invalid header is ignored: skip the
   * call. {@code installationId} given explicitly wins over the header. {@code appId} is optional: Clikgate finds the
   * app; if the installation ID is in several of your apps, the API answers {@code 409 installation_in_several_apps}
   * (a {@code ConflictException}, param {@code app_id}): send {@code appId} too. Clikgate accepts installations active
   * in the last 7 days.
   *
   * <pre>{@code
   * clikgate.identifyUser(IdentifyUserParams.builder().clickId(clickId).customerId("user_42").label("Ada (VIP)").build());
   * // after your sign-in check: the header from the app, your user's ID
   * clikgate.identifyUser(IdentifyUserParams.builder().installation(request.getHeader("Clikgate-Installation")).customerId(user.getId()).build());
   * }</pre>
   */
  public PersonIdentified identifyUser(IdentifyUserParams params) {
    return identifyUser(params, RequestOptions.NONE);
  }

  /** {@link #identifyUser(IdentifyUserParams)} with per-call options. */
  @SuppressWarnings("unchecked")
  public PersonIdentified identifyUser(IdentifyUserParams params, RequestOptions options) {
    String appId = params.appId;
    String installationId = params.installationId;
    if (installationId == null && params.installation != null) {
      // The raw Clikgate-Installation header: ignored (never sent) when missing or invalid
      Installation fromHeader = Installation.parseHeader(params.installation);
      if (fromHeader != null) {
        if (appId == null) appId = fromHeader.getAppId();
        installationId = fromHeader.getInstallationId();
      }
    }
    if (appId != null && installationId == null) {
      throw ErrorMapper.local("invalid_request", "Send installationId with appId.", "installation_id");
    }
    if (params.clickId == null && installationId == null && params.customerId == null) {
      throw ErrorMapper.local("invalid_request", "Send clickId, an installation (installation or installationId), or customerId.", "click_id");
    }
    Map<String, Object> body = new LinkedHashMap<>();
    if (params.clickId != null) body.put("click_id", params.clickId);
    if (appId != null) body.put("app_id", appId);
    if (installationId != null) body.put("installation_id", installationId);
    if (params.customerId != null) body.put("customer_id", params.customerId);
    if (params.label != null) body.put("label", params.label);
    if (params.customerSince != null) {
      if (params.customerId == null) throw ErrorMapper.local("invalid_request", "customerSince needs customerId.", "customer_since");
      body.put("customer_since", params.customerSince);
    }
    if (params.customerSinceReplace) body.put("customer_since_replace", true);
    if (core.guardState().guard) {
      Guard.check("identify", body);
    }
    Object data = core.requester.request(new ApiRequest("POST", "/v1/people/identify").body(body).options(options)).data;
    return new PersonIdentified(data instanceof Map ? (Map<String, ?>) data : null);
  }

  /**
   * The organisation's server SDK config (private mode, click-ID parameter, goals), cached for 10 minutes; null
   * when it can't be loaded.
   *
   * <pre>{@code
   * ServerSdkConfig config = clikgate.config();
   * if (config != null && config.isPrivateMode()) System.out.println("private mode is on");
   * }</pre>
   */
  public @Nullable ServerSdkConfig config() {
    return core.config();
  }

  /** Verify a webhook with this client's clock (see {@link Webhooks}). */
  public WebhookEvent verifyWebhook(byte[] rawBody, @Nullable String signatureHeader, String secret) {
    return Webhooks.verify(rawBody, signatureHeader, secret, Webhooks.DEFAULT_TOLERANCE, clock.nowMillis() / 1000);
  }

  /**
   * Send everything queued (and wait for sends in flight). Returns true when done within 10 s. Never throws.
   *
   * <pre>{@code
   * clikgate.flush();   // e.g. at the end of a batch job or a serverless handler
   * }</pre>
   */
  public boolean flush() {
    return flush(Duration.ofSeconds(10));
  }

  /** {@link #flush()} with a timeout. */
  public boolean flush(Duration timeout) {
    try {
      return sender.flush(timeout);
    } catch (RuntimeException e) {
      return false;
    }
  }

  /**
   * Stop asking for signing requests and messages, wait for the messages in hand, flush, stop the sender thread and close
   * connections. Later {@code goal()} calls go to {@code onError} ({@code client_closed}).
   */
  @Override
  public void close() {
    close(Duration.ofSeconds(10));
  }

  /**
   * {@link #close()} with a timeout for all of it; returns whether everything was sent and every message in hand answered
   * in time.
   */
  public boolean close(Duration timeout) {
    if (closed) {
      return flush(timeout);
    }
    long until = System.nanoTime() + Math.max(0, timeout.toNanos());
    signing.close();
    messages.stop();
    boolean answered = true;
    if (messages.isBusy()) {
      // A send function may still record a goal: both are waited for before this client says that it is closed
      flush(timeout);
      answered = messages.drain(left(until));
    }
    closed = true;
    CLIENTS.remove(this);
    boolean done = flush(left(until)) && answered;
    sender.stop();
    if (ownTransport != null) {
      ownTransport.closeIdle();
    }
    return done;
  }

  private static Duration left(long untilNanos) {
    return Duration.ofNanos(Math.max(0, untilNanos - System.nanoTime()));
  }

  private static void register(Clikgate client) {
    CLIENTS.add(client);
    if (hookInstalled) {
      return;
    }
    synchronized (CLIENTS) {
      if (hookInstalled) {
        return;
      }
      hookInstalled = true;
      try {
        Runtime.getRuntime()
            .addShutdownHook(
                new Thread(
                    () -> {
                      Clikgate[] all;
                      synchronized (CLIENTS) {
                        all = CLIENTS.toArray(new Clikgate[0]);
                      }
                      long until = System.nanoTime() + SHUTDOWN_FLUSH.toNanos();
                      for (Clikgate c : all) {
                        c.messages.stop();
                      }
                      for (Clikgate c : all) {
                        if (c.sender.busy()) {
                          c.flush(SHUTDOWN_FLUSH);
                        }
                      }
                      for (Clikgate c : all) {
                        // A message that was sent is also answered, and what its send function recorded is sent
                        if (c.messages.isBusy()) {
                          c.messages.drain(left(until));
                          if (c.sender.busy()) {
                            c.flush(left(until));
                          }
                        }
                      }
                    },
                    "clikgate-shutdown"));
      } catch (IllegalStateException e) {
        // the JVM is already shutting down
      }
    }
  }

  private static void range(String name, int v, int lo, int hi) {
    if (v < lo || v > hi) {
      throw invalid(name, name + " must be a number from " + lo + " to " + hi + ".");
    }
  }

  private static ConfigurationException invalid(String param, String message) {
    return new ConfigurationException(message, "invalid_option", null, null, param, null, null);
  }

  private static String keyType(String k) {
    if (k.startsWith("cg_sdk_")) {
      return "a mobile SDK key (cg_sdk_…)";
    }
    if (k.startsWith("cg_site_")) {
      return "a web script site key (cg_site_…)";
    }
    if (k.startsWith("cg_cli_")) {
      return "a setup command token (cg_cli_…)";
    }
    return "not a Clikgate server API key";
  }

  /** Builder for {@link Clikgate}. Every option is optional; validation happens in {@link #build()}. */
  public static final class Builder {
    // transient: a serialiser that reads fields leaves the secrets of a builder out
    private transient @Nullable String apiKey;
    private @Nullable String baseUrl;
    private Duration timeout = Duration.ofSeconds(10);
    private int maxRetries = 3;
    private SendMode sendMode = SendMode.BACKGROUND;
    private PrivateMode privateMode = PrivateMode.AUTO;
    private @Nullable String clickIdParam;
    private @Nullable ClikgateLogger logger;
    private @Nullable OnError onError;
    private @Nullable Transport transport;
    private transient @Nullable String proxy;
    private boolean noProxy;
    private int batchSize = 100;
    private Duration flushInterval = Duration.ofSeconds(1);
    private int maxQueueSize = 10_000;
    private boolean shutdownHooks = true;
    private transient @Nullable String identitySecret;
    private transient @Nullable Map<String, String> identitySecrets;
    private Clock clock = Clock.SYSTEM;
    private DoubleSupplier random = () -> ThreadLocalRandom.current().nextDouble();
    private @Nullable SigningOptions signing;
    private @Nullable MessagesOptions messages;

    private Builder() {}

    /** {@code cg_live_…} or {@code cg_test_…}. Default: {@code CLIKGATE_API_KEY}. */
    public Builder apiKey(@Nullable String apiKey) {
      this.apiKey = apiKey;
      return this;
    }

    /** Default {@code CLIKGATE_BASE_URL}, else {@code https://api.clikgate.com}. */
    public Builder baseUrl(@Nullable String baseUrl) {
      this.baseUrl = baseUrl;
      return this;
    }

    /** Per-attempt timeout covering connect, TLS, send and receive (default 10 s). */
    public Builder timeout(Duration timeout) {
      this.timeout = timeout;
      return this;
    }

    /** Retries for network errors, timeouts and HTTP 429, 500, 502, 503 and 504 (default 3, at most 10). */
    public Builder maxRetries(int maxRetries) {
      this.maxRetries = maxRetries;
      return this;
    }

    /** {@link SendMode#BACKGROUND} (default) or {@link SendMode#SYNC}. */
    public Builder sendMode(SendMode sendMode) {
      this.sendMode = sendMode;
      return this;
    }

    /** {@link PrivateMode#AUTO} (default), {@link PrivateMode#ON} or {@link PrivateMode#OFF}. */
    public Builder privateMode(PrivateMode privateMode) {
      this.privateMode = privateMode;
      return this;
    }

    /** The click-ID query parameter (default: from config, else {@code cgid}). */
    public Builder clickIdParam(@Nullable String clickIdParam) {
      this.clickIdParam = clickIdParam;
      return this;
    }

    /** Where to log (default: SLF4J if present, else java.util.logging). */
    public Builder logger(ClikgateLogger logger) {
      this.logger = logger;
      return this;
    }

    /** Called for failures that can't be thrown (background sends, every {@code goal()}). */
    public Builder onError(OnError onError) {
      this.onError = onError;
      return this;
    }

    /** Your own HTTP client (mTLS, a corporate proxy library, tracing). Default: the built-in {@link SocketTransport}. */
    public Builder transport(Transport transport) {
      this.transport = transport;
      return this;
    }

    /** An {@code http(s)://[user:pass@]host:port} proxy. Default: the JVM's {@code https.proxyHost}. */
    public Builder proxy(String proxyUrl) {
      this.proxy = proxyUrl;
      this.noProxy = false;
      return this;
    }

    /** Ignore the JVM proxy settings. */
    public Builder noProxy() {
      this.noProxy = true;
      this.proxy = null;
      return this;
    }

    /** Background batch size, 1-500 (default 100). */
    public Builder batchSize(int batchSize) {
      this.batchSize = batchSize;
      return this;
    }

    /** Background flush interval (default 1 s). */
    public Builder flushInterval(Duration flushInterval) {
      this.flushInterval = flushInterval;
      return this;
    }

    /** Background queue bound (default 10,000); when full, the oldest event is dropped. */
    public Builder maxQueueSize(int maxQueueSize) {
      this.maxQueueSize = maxQueueSize;
      return this;
    }

    /** Flush on JVM shutdown (default true). */
    public Builder shutdownHooks(boolean shutdownHooks) {
      this.shutdownHooks = shutdownHooks;
      return this;
    }

    /** The identity secret for {@code createIdentityToken()}. Default: {@code CLIKGATE_IDENTITY_SECRET}. */
    public Builder identitySecret(@Nullable String identitySecret) {
      this.identitySecret = identitySecret;
      return this;
    }

    /** Several apps' identity secrets, by app ID. Default: {@code CLIKGATE_IDENTITY_SECRETS} (a JSON object). */
    public Builder identitySecrets(@Nullable Map<String, String> identitySecrets) {
      this.identitySecrets = identitySecrets;
      return this;
    }

    /** Advanced (tests): replace the clock and sleep. */
    public Builder clock(Clock clock) {
      this.clock = clock;
      return this;
    }

    /** Advanced (tests): the random source for backoff jitter, in [0, 1). */
    public Builder random(DoubleSupplier random) {
      this.random = random;
      return this;
    }

    /**
     * Message signing. Nothing is needed when the signing keys are in the environment; use this to change the rules or
     * to give the keys from your own secrets manager (keys given here win over the environment).
     *
     * <pre>{@code
     * Clikgate.builder().signing(s -> s.rules("./clikgate-signing.yaml")).build();
     * Clikgate.builder().signing(s -> s.key(vault.get("live")).backupKey(vault.get("backup")).testKey(vault.get("test"))).build();
     * }</pre>
     */
    public Builder signing(Consumer<SigningOptions> configure) {
      SigningOptions options = this.signing != null ? this.signing : new SigningOptions();
      configure.accept(options);
      this.signing = options;
      return this;
    }

    /** {@link #signing(Consumer)} with options made beforehand. */
    public Builder signing(SigningOptions options) {
      this.signing = options;
      return this;
    }

    /**
     * Messages your own server sends ({@code clikgate.messages()}). Nothing is needed; use this to change the variable
     * style, the time limits or how many are sent at the same time.
     *
     * <pre>{@code
     * Clikgate.builder().messages(m -> m.sendTimeout(Duration.ofSeconds(30)).concurrency(10)).build();
     * }</pre>
     */
    public Builder messages(Consumer<MessagesOptions> configure) {
      MessagesOptions options = this.messages != null ? this.messages : new MessagesOptions();
      configure.accept(options);
      this.messages = options;
      return this;
    }

    /** {@link #messages(Consumer)} with options made beforehand. */
    public Builder messages(MessagesOptions options) {
      this.messages = options;
      return this;
    }

    /** @throws ConfigurationException for invalid options */
    public Clikgate build() {
      return new Clikgate(this);
    }
  }
}
