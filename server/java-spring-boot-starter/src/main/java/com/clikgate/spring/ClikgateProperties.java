package com.clikgate.spring;

import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * {@code clikgate.*} properties.
 *
 * <pre>
 * clikgate.api-key=${CLIKGATE_API_KEY}
 * clikgate.send-mode=background        # or sync
 * clikgate.private-mode=auto           # auto | true | false
 * clikgate.timeout=10s
 * clikgate.cookie.days=30
 * clikgate.keep-route.enabled=true     # POST /cg/keep (off by default)
 * clikgate.identity-secret=${CLIKGATE_IDENTITY_SECRET}        # createIdentityToken(), server only
 * clikgate.identity-secrets.app_shop=${SHOP_IDENTITY_SECRET}  # several apps, by app ID
 * clikgate.signing.rules=./clikgate-signing.yaml                # message signing (on by itself with CLIKGATE_SIGNING_KEY)
 * clikgate.signing.path=/clikgate/sign                         # the signing route, for serverless only (off by default)
 * clikgate.messages.variables.first_name=The customer's first name
 * clikgate.messages.mail.from=hello@shop.example               # send a flow's emails with your JavaMailSender
 * clikgate.messages.path=/clikgate/messages                    # the messages route, for serverless only (off by default)
 * </pre>
 */
@ConfigurationProperties(prefix = "clikgate")
public class ClikgateProperties {
  /** Whether to create the Clikgate bean and filter. */
  private boolean enabled = true;
  /** cg_live_… or cg_test_… (default: the CLIKGATE_API_KEY environment variable). */
  private @Nullable String apiKey;
  /** Default: CLIKGATE_BASE_URL, else https://api.clikgate.com. */
  private @Nullable String baseUrl;
  /** Per-attempt timeout. */
  private Duration timeout = Duration.ofSeconds(10);
  /** Retries for network errors, timeouts, 429 and 5xx (0-10). */
  private int maxRetries = 3;
  /** background (default) or sync. */
  private String sendMode = "background";
  /** auto (default), true or false. */
  private String privateMode = "auto";
  /** The click-ID query parameter (default: from config, else cgid). */
  private @Nullable String clickIdParam;
  /** An http(s)://user:pass@host:port proxy (default: the JVM's https.proxyHost). */
  private @Nullable String proxy;
  /** Background batch size, 1-500. */
  private int batchSize = 100;
  /** Background flush interval. */
  private Duration flushInterval = Duration.ofSeconds(1);
  /** Background queue bound. */
  private int maxQueueSize = 10_000;
  /** The identity secret for createIdentityToken() (default: the CLIKGATE_IDENTITY_SECRET environment variable). */
  private @Nullable String identitySecret;
  /** Several apps' identity secrets, by app ID (default: CLIKGATE_IDENTITY_SECRETS, a JSON object). */
  private Map<String, String> identitySecrets = new LinkedHashMap<>();

  private final Cookie cookie = new Cookie();
  private final Filter filter = new Filter();
  private final KeepRoute keepRoute = new KeepRoute();
  private final Signing signing = new Signing();
  private final Messages messages = new Messages();

  /**
   * Messages your server sends for a flow. The functions are beans of yours: {@code SendFunction<EmailMessage>},
   * {@code SendFunction<SmsMessage>}, {@code SendFunction<PushMessage>}, {@code ValuesFunction} and
   * {@code ContactFunction}. With a send function, the client connects when the application starts.
   */
  public static class Messages {
    /** The variables your server fills, by name, each with a description for your team. */
    private Map<String, String> variables = new LinkedHashMap<>();
    /** How a variable is written in your content, "{{ }}" for example. Default: {{ }}. */
    private @Nullable String variableStyle;
    /** How long the ValuesFunction may take (at most 30 s). */
    private Duration valuesTimeout = Duration.ofSeconds(2);
    /** How long a SendFunction may take (at most 10 minutes). */
    private Duration sendTimeout = Duration.ofSeconds(60);
    /** How many messages are sent at the same time, 1-20. */
    private int concurrency = 5;
    /** Whether to connect when the application starts. Default: with a send function, unless clikgate.messages.path is set. */
    private @Nullable Boolean connect;
    /** The messages route's path (POST), for backends without a long-lived process. Not registered unless set. */
    private @Nullable String path;
    /** For the messages route: the webhook endpoint's secret, or several. Default: CLIKGATE_WEBHOOK_SECRET. */
    private List<String> webhookSecret = new ArrayList<>();

    private final Mail mail = new Mail();

    /** A flow's emails, sent with the application's own JavaMailSender. */
    public static class Mail {
      /** The address they are sent from. Setting it is what turns this on. */
      private @Nullable String from;
      /** The sender's name, when a message has none of its own. */
      private @Nullable String fromName;

      public @Nullable String getFrom() {
        return from;
      }

      public void setFrom(@Nullable String from) {
        this.from = from;
      }

      public @Nullable String getFromName() {
        return fromName;
      }

      public void setFromName(@Nullable String fromName) {
        this.fromName = fromName;
      }
    }

    public Map<String, String> getVariables() {
      return variables;
    }

    public void setVariables(Map<String, String> variables) {
      this.variables = variables;
    }

    public @Nullable String getVariableStyle() {
      return variableStyle;
    }

    public void setVariableStyle(@Nullable String variableStyle) {
      this.variableStyle = variableStyle;
    }

    public Duration getValuesTimeout() {
      return valuesTimeout;
    }

    public void setValuesTimeout(Duration valuesTimeout) {
      this.valuesTimeout = valuesTimeout;
    }

    public Duration getSendTimeout() {
      return sendTimeout;
    }

    public void setSendTimeout(Duration sendTimeout) {
      this.sendTimeout = sendTimeout;
    }

    public int getConcurrency() {
      return concurrency;
    }

    public void setConcurrency(int concurrency) {
      this.concurrency = concurrency;
    }

    public @Nullable Boolean getConnect() {
      return connect;
    }

    public void setConnect(@Nullable Boolean connect) {
      this.connect = connect;
    }

    public @Nullable String getPath() {
      return path;
    }

    public void setPath(@Nullable String path) {
      this.path = path;
    }

    public List<String> getWebhookSecret() {
      return webhookSecret;
    }

    public void setWebhookSecret(List<String> webhookSecret) {
      this.webhookSecret = webhookSecret;
    }

    public Mail getMail() {
      return mail;
    }
  }

  /**
   * Message signing: your server signs every in-app message before it can be published. On by itself when
   * {@code CLIKGATE_SIGNING_KEY} (and the backup and test keys) are in the environment: the client signs over an
   * outgoing connection, with no route and no open port. Keys given here win over the environment.
   */
  public static class Signing {
    /** false keeps signing off whatever keys are set. */
    private boolean enabled = true;
    /** The main key (cgsk_live_…) or a key vault reference (gcp-kms://, aws-kms://, azure-kv://). Default: CLIKGATE_SIGNING_KEY. */
    private List<String> key = new ArrayList<>();
    /** The backup key (cgsk_backup_…) or a key vault reference. Default: CLIKGATE_SIGNING_BACKUP_KEY. */
    private List<String> backupKey = new ArrayList<>();
    /** The test key (cgsk_test_…) or a key vault reference. Default: CLIKGATE_SIGNING_TEST_KEY. */
    private List<String> testKey = new ArrayList<>();
    /** The path of the settings file (clikgate-signing.yaml). Default: CLIKGATE_SIGNING_RULES, else the built-in rules. */
    private @Nullable String rules;
    /** For the signing route: the request key from Settings › Signing (cgrk_…). Default: CLIKGATE_SIGNING_REQUEST_KEY. */
    private @Nullable String requestKey;
    /** For the signing route: the only addresses requests may come from (203.0.113.0/24). Default: CLIKGATE_SIGNING_ALLOWED_IPS. */
    private List<String> allowedIps = new ArrayList<>();
    /** For the signing route: how many proxies of your own stand in front (X-Forwarded-For). */
    private int trustedProxies = 0;
    /** The signing route's path (POST), for backends without a long-lived process. Not registered unless set. */
    private @Nullable String path;
    /** The review page of approval links (approval.links.base_url in the settings file). Not registered unless set. */
    private @Nullable String approvalsPath;

    public boolean isEnabled() {
      return enabled;
    }

    public void setEnabled(boolean enabled) {
      this.enabled = enabled;
    }

    public List<String> getKey() {
      return key;
    }

    public void setKey(List<String> key) {
      this.key = key;
    }

    public List<String> getBackupKey() {
      return backupKey;
    }

    public void setBackupKey(List<String> backupKey) {
      this.backupKey = backupKey;
    }

    public List<String> getTestKey() {
      return testKey;
    }

    public void setTestKey(List<String> testKey) {
      this.testKey = testKey;
    }

    public @Nullable String getRules() {
      return rules;
    }

    public void setRules(@Nullable String rules) {
      this.rules = rules;
    }

    public @Nullable String getRequestKey() {
      return requestKey;
    }

    public void setRequestKey(@Nullable String requestKey) {
      this.requestKey = requestKey;
    }

    public List<String> getAllowedIps() {
      return allowedIps;
    }

    public void setAllowedIps(List<String> allowedIps) {
      this.allowedIps = allowedIps;
    }

    public int getTrustedProxies() {
      return trustedProxies;
    }

    public void setTrustedProxies(int trustedProxies) {
      this.trustedProxies = trustedProxies;
    }

    public @Nullable String getPath() {
      return path;
    }

    public void setPath(@Nullable String path) {
      this.path = path;
    }

    public @Nullable String getApprovalsPath() {
      return approvalsPath;
    }

    public void setApprovalsPath(@Nullable String approvalsPath) {
      this.approvalsPath = approvalsPath;
    }
  }

  /**
   * The {@code /cg/keep} route for the web script's {@code data-server-endpoint="/cg/keep"}. Off unless
   * {@code clikgate.keep-route.enabled=true}. It uses {@code clikgate.cookie.days} (1-400) and
   * {@code clikgate.cookie.domain}.
   */
  public static class KeepRoute {
    /** Register the POST /cg/keep controller (servlet web applications with Spring MVC). */
    private boolean enabled = false;
    /** The path (served by the same host as the website). */
    private String path = "/cg/keep";
    /** Add Secure to both cookies (default true; false only for plain http://localhost while developing). */
    private boolean secure = true;

    public boolean isEnabled() {
      return enabled;
    }

    public void setEnabled(boolean enabled) {
      this.enabled = enabled;
    }

    public String getPath() {
      return path;
    }

    public void setPath(String path) {
      this.path = path;
    }

    public boolean isSecure() {
      return secure;
    }

    public void setSecure(boolean secure) {
      this.secure = secure;
    }
  }

  /** The click-ID cookie the filter writes. */
  public static class Cookie {
    /** Write the cookie when the click ID arrives in the query string. */
    private boolean persist = true;
    /** Lifetime in days. */
    private double days = 30;
    /** Cookie domain, e.g. .example.com. */
    private @Nullable String domain;
    /**
     * The visitor's consent for the cookie: true or false for every request; unset uses the web script's marker
     * ({@code _cg_ok=1}) or the visitor's country. A {@code ClikgateConsent} bean decides per request instead.
     */
    private @Nullable Boolean consent;

    public @Nullable Boolean getConsent() {
      return consent;
    }

    public void setConsent(@Nullable Boolean consent) {
      this.consent = consent;
    }

    public boolean isPersist() {
      return persist;
    }

    public void setPersist(boolean persist) {
      this.persist = persist;
    }

    public double getDays() {
      return days;
    }

    public void setDays(double days) {
      this.days = days;
    }

    public @Nullable String getDomain() {
      return domain;
    }

    public void setDomain(@Nullable String domain) {
      this.domain = domain;
    }
  }

  /** The servlet filter. */
  public static class Filter {
    /** Register the click-ID filter in servlet web applications. */
    private boolean enabled = true;
    /** Filter order. */
    private int order = -100;

    public boolean isEnabled() {
      return enabled;
    }

    public void setEnabled(boolean enabled) {
      this.enabled = enabled;
    }

    public int getOrder() {
      return order;
    }

    public void setOrder(int order) {
      this.order = order;
    }
  }

  public boolean isEnabled() {
    return enabled;
  }

  public void setEnabled(boolean enabled) {
    this.enabled = enabled;
  }

  public @Nullable String getIdentitySecret() {
    return identitySecret;
  }

  public void setIdentitySecret(@Nullable String identitySecret) {
    this.identitySecret = identitySecret;
  }

  public Map<String, String> getIdentitySecrets() {
    return identitySecrets;
  }

  public void setIdentitySecrets(Map<String, String> identitySecrets) {
    this.identitySecrets = identitySecrets;
  }

  public @Nullable String getApiKey() {
    return apiKey;
  }

  public void setApiKey(@Nullable String apiKey) {
    this.apiKey = apiKey;
  }

  public @Nullable String getBaseUrl() {
    return baseUrl;
  }

  public void setBaseUrl(@Nullable String baseUrl) {
    this.baseUrl = baseUrl;
  }

  public Duration getTimeout() {
    return timeout;
  }

  public void setTimeout(Duration timeout) {
    this.timeout = timeout;
  }

  public int getMaxRetries() {
    return maxRetries;
  }

  public void setMaxRetries(int maxRetries) {
    this.maxRetries = maxRetries;
  }

  public String getSendMode() {
    return sendMode;
  }

  public void setSendMode(String sendMode) {
    this.sendMode = sendMode;
  }

  public String getPrivateMode() {
    return privateMode;
  }

  public void setPrivateMode(String privateMode) {
    this.privateMode = privateMode;
  }

  public @Nullable String getClickIdParam() {
    return clickIdParam;
  }

  public void setClickIdParam(@Nullable String clickIdParam) {
    this.clickIdParam = clickIdParam;
  }

  public @Nullable String getProxy() {
    return proxy;
  }

  public void setProxy(@Nullable String proxy) {
    this.proxy = proxy;
  }

  public int getBatchSize() {
    return batchSize;
  }

  public void setBatchSize(int batchSize) {
    this.batchSize = batchSize;
  }

  public Duration getFlushInterval() {
    return flushInterval;
  }

  public void setFlushInterval(Duration flushInterval) {
    this.flushInterval = flushInterval;
  }

  public int getMaxQueueSize() {
    return maxQueueSize;
  }

  public void setMaxQueueSize(int maxQueueSize) {
    this.maxQueueSize = maxQueueSize;
  }

  public Cookie getCookie() {
    return cookie;
  }

  public KeepRoute getKeepRoute() {
    return keepRoute;
  }

  public Filter getFilter() {
    return filter;
  }

  public Signing getSigning() {
    return signing;
  }

  public Messages getMessages() {
    return messages;
  }
}
