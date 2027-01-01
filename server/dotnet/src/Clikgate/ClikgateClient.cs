using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>The Clikgate client, as registered in dependency injection by <c>Clikgate.AspNetCore</c>.</summary>
public interface IClikgateClient : IAsyncDisposable, IDisposable
{
    /// <summary><c>live</c> or <c>test</c>, from the API key prefix.</summary>
    string Mode { get; }

    /// <summary>Goal events.</summary>
    Goals Goals { get; }

    /// <summary>Conversions (older API).</summary>
    Conversions Conversions { get; }

    /// <summary>Payments confirmed by your server after its own verification.</summary>
    Payments Payments { get; }

    /// <summary>Links.</summary>
    Links Links { get; }

    /// <summary>Clicks.</summary>
    Clicks Clicks { get; }

    /// <summary>Existing customers from before you added Clikgate.</summary>
    KnownCustomers KnownCustomers { get; }

    /// <summary>Click-ID helpers using this client's parameter.</summary>
    ClickIds ClickIds { get; }

    /// <summary>Referrals: referrers and referrals, typed.</summary>
    Referrals Referrals { get; }

    /// <summary>Privacy requests.</summary>
    Privacy Privacy { get; }

    /// <summary>People: read, search, label.</summary>
    People People { get; }

    /// <summary>App installs.</summary>
    Installs Installs { get; }

    /// <summary>Offline codes.</summary>
    Codes Codes { get; }

    /// <summary>The Customer Trail, by your customer ID.</summary>
    Customers Customers { get; }

    /// <summary>Segments of customers and manual groups.</summary>
    Segments Segments { get; }

    /// <summary>Answers to the question blocks of in-app messages.</summary>
    QuestionAnswers QuestionAnswers { get; }

    /// <summary>Flows: journeys people move through.</summary>
    Flows Flows { get; }

    /// <summary>Website messages: bars, pop-ups, corners and inline messages on your website.</summary>
    WebsiteMessages WebsiteMessages { get; }

    /// <summary>Discount code lists that flow steps give out.</summary>
    DiscountCodeLists DiscountCodeLists { get; }

    /// <summary>Imports of your existing customers and their past payments.</summary>
    CustomerImports CustomerImports { get; }

    /// <summary>Custom referral codes: codes you make by hand for a person, a partner or a campaign.</summary>
    ReferralCodes ReferralCodes { get; }

    /// <summary>Your creator programme: earnings and creators, decisions, reward delivery, user links and statement adjustments.</summary>
    CreatorProgramme CreatorProgramme { get; }

    /// <summary>Uninstalls reported by your server (push results and uninstall check requests).</summary>
    Installations Installations { get; }

    /// <summary>Cart events from your server.</summary>
    Carts Carts { get; }

    /// <summary>Push sent by Clikgate: the app's push keys, the sending switch and test sends.</summary>
    Push Push { get; }

    /// <summary>Messages your own server sends for a flow: your functions, the outgoing connection, the webhook route, opt-outs.</summary>
    Clikgate.Messaging.Messages Messages { get; }

    /// <summary>Every API-key operation, generated from openapi.json ("advanced").</summary>
    Api.ApiClient Api { get; }

    /// <summary>Records a goal without waiting. Never throws.</summary>
    void Goal(string key, GoalOptions options);

    /// <summary>Sends a goal and waits (sync-mode semantics). Never throws.</summary>
    Task GoalAsync(string key, GoalOptions options, CancellationToken cancellationToken = default);

    /// <summary>Creates an identity token for the signed-in user (no network call). See https://clikgate.com/docs/identify-users.</summary>
    string CreateIdentityToken(string customerId, string? appId = null);

    /// <summary>
    /// Creates a version 2 identity token that also carries when the person became your customer. A null
    /// <paramref name="customerSince"/> (no stored account date) makes a version 1 token instead.
    /// </summary>
    string CreateIdentityToken(string customerId, string? appId, DateTimeOffset? customerSince);

    /// <summary>Tells Clikgate who a person is (<c>POST /v1/people/identify</c>).</summary>
    Task<PersonIdentified> IdentifyUserAsync(IdentifyUserParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default);

    /// <summary>The organisation's server SDK config, or null.</summary>
    Task<ServerSdkConfig?> ConfigAsync(CancellationToken cancellationToken = default);

    /// <summary>Sends everything queued. Never throws.</summary>
    Task<bool> FlushAsync(TimeSpan? timeout = null);

    /// <summary>Flushes and stops the background worker.</summary>
    Task<bool> CloseAsync(TimeSpan? timeout = null);
}

/// <summary>
/// The Clikgate client. Create one and reuse it: it is thread-safe.
/// </summary>
/// <example>
/// <code>
/// var clikgate = new ClikgateClient();                       // reads CLIKGATE_API_KEY
/// clikgate.Goal("account_opened", new GoalOptions { ClickId = clickId, Reference = "APP-55231", Value = 2_000_000m });
/// </code>
/// </example>
public sealed class ClikgateClient : IClikgateClient
{
    private static readonly Regex KeyPattern = new("^cg_(live|test)_[A-Za-z0-9_]+\\z", RegexOptions.CultureInvariant);
    private static readonly Regex ParamPattern = new("^[A-Za-z0-9_]{1,32}\\z", RegexOptions.CultureInvariant);
    private static readonly TimeSpan ShutdownFlush = TimeSpan.FromSeconds(5);
    private readonly Core _core;
    private readonly GoalSender _sender;
    private readonly SendMode _sendMode;
    private readonly IClikgateClock _clock;
    private readonly HttpClient? _ownHttp;
    private readonly EventHandler? _exitHandler;
    [System.Diagnostics.DebuggerBrowsable(System.Diagnostics.DebuggerBrowsableState.Never)]
    private readonly string? _identitySecret;
    [System.Diagnostics.DebuggerBrowsable(System.Diagnostics.DebuggerBrowsableState.Never)]
    private readonly IReadOnlyDictionary<string, string>? _identitySecrets;
    private int _closing;
    private int _closed;

    /// <summary>Creates a client from the environment (<c>CLIKGATE_API_KEY</c>, <c>CLIKGATE_BASE_URL</c>).</summary>
    /// <exception cref="ConfigurationException">No or an invalid API key.</exception>
    public ClikgateClient()
        : this(new ClikgateOptions())
    {
    }

    /// <summary>Creates a client.</summary>
    /// <exception cref="ConfigurationException">Invalid options.</exception>
    public ClikgateClient(ClikgateOptions options)
    {
        if (options is null)
        {
            throw new ArgumentNullException(nameof(options));
        }
        var apiKey = options.ApiKey ?? Environment.GetEnvironmentVariable("CLIKGATE_API_KEY");
        if (string.IsNullOrEmpty(apiKey))
        {
            throw new ConfigurationException("No API key: set ApiKey or CLIKGATE_API_KEY (cg_live_… or cg_test_…).", "missing_api_key", "ApiKey");
        }
        var m = KeyPattern.Match(apiKey);
        if (!m.Success)
        {
            throw new ConfigurationException("The API key is " + KeyType(apiKey!) + ". Server SDKs need a cg_live_… or cg_test_… API key from Developers › API keys & clients.", "invalid_api_key", "ApiKey");
        }
        Mode = m.Groups[1].Value;
        var env = Environment.GetEnvironmentVariable("CLIKGATE_BASE_URL");
        var baseUrl = (options.BaseUrl ?? (string.IsNullOrEmpty(env) ? "https://api.clikgate.com" : env!)).TrimEnd('/');
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri))
        {
            throw Invalid("BaseUrl", "BaseUrl is not a URL.");
        }
        var local = uri.Host is "localhost" or "127.0.0.1" or "[::1]" or "::1";
        if (!(uri.Scheme == "https" || (uri.Scheme == "http" && local)))
        {
            throw Invalid("BaseUrl", "BaseUrl must use https:// (http:// only for localhost).");
        }
        if (options.Timeout <= TimeSpan.Zero || options.Timeout > TimeSpan.FromMinutes(10))
        {
            throw Invalid("Timeout", "Timeout must be more than 0 and at most 10 minutes.");
        }
        Range("MaxRetries", options.MaxRetries, 0, 10);
        Range("BatchSize", options.BatchSize, 1, 500);
        Range("MaxQueueSize", options.MaxQueueSize, 1, 1_000_000);
        if (options.FlushInterval <= TimeSpan.Zero || options.FlushInterval > TimeSpan.FromHours(1))
        {
            throw Invalid("FlushInterval", "FlushInterval must be more than 0 and at most 1 hour.");
        }
        var explicitParam = options.ClickIdParam;
        if (explicitParam is not null && !ParamPattern.IsMatch(explicitParam))
        {
            throw Invalid("ClickIdParam", "ClickIdParam must be 1-32 letters, digits or underscores.");
        }
        if (options.Proxy is not null && (!Uri.TryCreate(options.Proxy, UriKind.Absolute, out var p) || (p.Scheme != "http" && p.Scheme != "https")))
        {
            throw Invalid("Proxy", "Proxy must be an http:// or https:// URL.");
        }
        _clock = options.Clock ?? SystemClock.Instance;
        var http = options.HttpClient;
        if (http is null)
        {
            _ownHttp = Requester.CreateDefault(options.Proxy, options.NoProxy);
            http = _ownHttp;
        }
        var rng = new Random();
        var random = options.Random ?? (() => rng.NextDouble());
        var requester = new Requester(apiKey!, baseUrl, options.Timeout, options.MaxRetries, UserAgent.Current(), http, _clock, random);
        var logger = options.Logger ?? TraceLogger.Instance;
        _core = new Core(requester, logger, options.PrivateMode, options.OnError);
        var forConfig = _core;
        // Message signing: on by itself when signing keys are set (configuration errors are thrown here)
        Signing = Clikgate.Signing.ClikgateSigning.Start(
            options.Signing,
            apiKey!,
            baseUrl,
            http,
            logger,
            _clock.NowMilliseconds,
            UserAgent.Current(),
            "clikgate-dotnet/" + SdkVersion.Value,
            async ct => (await forConfig.ConfigAsync(ct).ConfigureAwait(false))?.OrganizationId);
        var signing = Signing;
        Messages = new Clikgate.Messaging.Messages(options.Messages, requester, logger, Mode == "live", () => signing.IsOn ? Clikgate.Messaging.ContentRules.Of(signing.Signer.Rules) : null);
        _sendMode = options.SendMode;
        _identitySecret = options.IdentitySecret;
        _identitySecrets = options.IdentitySecrets is null ? null : new Dictionary<string, string>(options.IdentitySecrets, StringComparer.Ordinal);
        _sender = new GoalSender(_core, options.BatchSize, options.MaxQueueSize, options.FlushInterval);
        Goals = new Goals(_core);
        Conversions = new Conversions(_core);
        Payments = new Payments(_core);
        Links = new Links(_core);
        Clicks = new Clicks(_core);
        KnownCustomers = new KnownCustomers(_core);
        Referrals = new Referrals(_core);
        ReferralCodes = new ReferralCodes(_core);
        CreatorProgramme = new CreatorProgramme(_core);
        Privacy = new Privacy(_core);
        People = new People(_core);
        Installs = new Installs(_core);
        Codes = new Codes(_core);
        Customers = new Customers(_core);
        Segments = new Segments(_core);
        QuestionAnswers = new QuestionAnswers(_core);
        Flows = new Flows(_core);
        WebsiteMessages = new WebsiteMessages(_core);
        DiscountCodeLists = new DiscountCodeLists(_core);
        CustomerImports = new CustomerImports(_core);
        Installations = new Installations(_core);
        Carts = new Carts(_core);
        Push = new Push(_core);
        var core = _core;
        ClickIds = new ClickIds(() => explicitParam ?? core.PeekConfig()?.ClickIdParam ?? "cgid");
        Api = new Api.ApiClient(requester);
        if (options.ShutdownHooks)
        {
            _exitHandler = (_, _) =>
            {
                Messages.Stop();
                if (_sender.Busy || Messages.IsBusy)
                {
                    DrainAndFlushAsync(ShutdownFlush).GetAwaiter().GetResult();
                }
            };
            AppDomain.CurrentDomain.ProcessExit += _exitHandler;
        }
    }

    /// <inheritdoc/>
    public string Mode { get; }

    /// <inheritdoc/>
    public Goals Goals { get; }

    /// <inheritdoc/>
    public Conversions Conversions { get; }

    /// <inheritdoc/>
    public Payments Payments { get; }

    /// <inheritdoc/>
    public Links Links { get; }

    /// <inheritdoc/>
    public Clicks Clicks { get; }

    /// <summary>Existing customers from before you added Clikgate: <c>ImportAsync</c> and <c>RemoveAsync</c>.</summary>
    public KnownCustomers KnownCustomers { get; }

    /// <inheritdoc/>
    public ClickIds ClickIds { get; }

    /// <inheritdoc/>
    public Referrals Referrals { get; }

    /// <inheritdoc/>
    public ReferralCodes ReferralCodes { get; }

    /// <inheritdoc/>
    public CreatorProgramme CreatorProgramme { get; }

    /// <inheritdoc/>
    public Privacy Privacy { get; }

    /// <inheritdoc/>
    public People People { get; }

    /// <inheritdoc/>
    public Installs Installs { get; }

    /// <inheritdoc/>
    public Codes Codes { get; }

    /// <inheritdoc/>
    public Customers Customers { get; }

    /// <inheritdoc/>
    public Segments Segments { get; }

    /// <inheritdoc/>
    public QuestionAnswers QuestionAnswers { get; }

    /// <inheritdoc/>
    public Flows Flows { get; }

    /// <inheritdoc/>
    public WebsiteMessages WebsiteMessages { get; }

    /// <inheritdoc/>
    public DiscountCodeLists DiscountCodeLists { get; }

    /// <inheritdoc/>
    public CustomerImports CustomerImports { get; }

    /// <inheritdoc/>
    public Installations Installations { get; }

    /// <inheritdoc/>
    public Carts Carts { get; }

    /// <inheritdoc/>
    public Push Push { get; }

    /// <summary>
    /// Messages your own server sends: a flow's email, SMS or push step asks this server, your functions find the values
    /// and the address and send. <c>OnSend()</c>, then <c>Connect()</c>.
    /// </summary>
    /// <example><code>clikgate.Messages.OnSend(MessageChannel.Sms, async (message, ct) => { await sms.SendAsync(message.ContactText!, message.Sms.Text, ct); return SendOutcome.Accepted(); });</code></example>
    public Clikgate.Messaging.Messages Messages { get; }

    /// <inheritdoc/>
    public Api.ApiClient Api { get; }

    /// <summary>
    /// Message signing: your own server signs every in-app message before it can be published. On by itself when
    /// <c>CLIKGATE_SIGNING_KEY</c> (and the backup and test keys) are set, or keys are given in
    /// <see cref="ClikgateOptions.Signing"/>; off otherwise.
    /// </summary>
    /// <example><code>await clikgate.Signing.RevokeAsync(SigningKeyRole.Live);   // the main key leaked: switch to the backup key</code></example>
    public Clikgate.Signing.ClikgateSigning Signing { get; }

    private IReadOnlyList<GoalRef> Shown(string? key, GoalOptions? options) => Core.One(key ?? string.Empty, _core.ShownReference(options?.Reference));

    /// <summary>
    /// Records a goal without waiting. <b>Never throws</b>: failures go to the logger and <see cref="ClikgateOptions.OnError"/>.
    /// In background mode the event is queued and sent in batches; in sync mode the request starts at once (<see cref="FlushAsync"/> waits for it).
    /// </summary>
    /// <example><code>clikgate.Goal("account_opened", new GoalOptions { ClickId = app.ClickId, Reference = "APP-55231", Value = 2_000_000m, Currency = "NGN" });</code></example>
    public void Goal(string key, GoalOptions options)
    {
        try
        {
            if (Volatile.Read(ref _closed) != 0)
            {
                _core.Report(Errors.Local("client_closed", "This Clikgate client is closed."), new ErrorContext("goal", Shown(key, options), true));
                return;
            }
            JsonObject wire;
            try
            {
                wire = Clikgate.Goals.Wire(key, options);
            }
            catch (Exception e)
            {
                _core.Report(Errors.Wrap(e), new ErrorContext("goal", Shown(key, options), true));
                return;
            }
            if (_sendMode == SendMode.Background)
            {
                _sender.Enqueue(wire);
                return;
            }
            _ = _sender.Post(() => SendOneAsync(key, options, wire, CancellationToken.None));
        }
        catch (Exception)
        {
            // Goal() never throws, whatever happens
        }
    }

    /// <summary>Sends one goal and waits for the answer, but <b>never throws</b> (failures go to <see cref="ClikgateOptions.OnError"/>). Use <c>Goals.SendAsync</c> to get the result.</summary>
    /// <example><code>await clikgate.GoalAsync("account_opened", new GoalOptions { Reference = "APP-55231" });</code></example>
    public async Task GoalAsync(string key, GoalOptions options, CancellationToken cancellationToken = default)
    {
        try
        {
            if (Volatile.Read(ref _closed) != 0)
            {
                _core.Report(Errors.Local("client_closed", "This Clikgate client is closed."), new ErrorContext("goal", Shown(key, options), true));
                return;
            }
            var wire = Clikgate.Goals.Wire(key, options);
            await SendOneAsync(key, options, wire, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            _core.Report(Errors.Wrap(e), new ErrorContext("goal", Shown(key, options), true));
        }
    }

    private async Task SendOneAsync(string key, GoalOptions options, JsonObject wire, CancellationToken ct)
    {
        try
        {
            Clikgate.Goals.CheckBeforeSend(_core, await _core.GuardStateAsync(ct).ConfigureAwait(false), wire);
            await Clikgate.Goals.SendWireAsync(_core, wire, null, ct).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            _core.Report(Errors.Wrap(e), new ErrorContext("goal", Shown(key, options), true));
        }
    }

    /// <summary>
    /// Creates an identity token for the signed-in user (path A of https://clikgate.com/docs/identify-users).
    /// Return it in your sign-in and "current user" responses; the app passes it to the mobile SDK's <c>identifyUser()</c>.
    /// Uses <see cref="ClikgateOptions.IdentitySecret"/> / <see cref="ClikgateOptions.IdentitySecrets"/>, else
    /// <c>CLIKGATE_IDENTITY_SECRET</c> / <c>CLIKGATE_IDENTITY_SECRETS</c>. No network call. Throws
    /// <see cref="ClikgateServerOnlyException"/> in a MAUI, Xamarin or browser build.
    /// </summary>
    /// <example><code>return Results.Ok(new { user, clikgateIdentityToken = clikgate.CreateIdentityToken(user.Id) });</code></example>
    public string CreateIdentityToken(string customerId, string? appId = null) =>
        IdentityTokens.CreateWith(IdentityTokens.ClientPlatform, _identitySecret, _identitySecrets, Environment.GetEnvironmentVariable, customerId, appId, null, null);

    /// <summary>
    /// Creates a version 2 identity token that also carries when the person became your customer, so
    /// Clikgate can tell an existing customer from a new one. <paramref name="appId"/> may be null.
    /// </summary>
    /// <example><code>clikgate.CreateIdentityToken(user.Id, null, user.CreatedAt)</code></example>
    public string CreateIdentityToken(string customerId, string? appId, DateTimeOffset customerSince) =>
        IdentityTokens.CreateWith(IdentityTokens.ClientPlatform, _identitySecret, _identitySecrets, Environment.GetEnvironmentVariable, customerId, appId, null, null, customerSince.ToUnixTimeSeconds());

    /// <summary>
    /// <see cref="CreateIdentityToken(string, string?, DateTimeOffset)"/> for a customer whose account date may be
    /// unknown: a null <paramref name="customerSince"/> makes a version 1 token, the same as
    /// <see cref="CreateIdentityToken(string, string?)"/>.
    /// </summary>
    /// <example><code>clikgate.CreateIdentityToken(user.Id, null, user.CreatedAt) // DateTimeOffset? from your database</code></example>
    public string CreateIdentityToken(string customerId, string? appId, DateTimeOffset? customerSince) =>
        customerSince is DateTimeOffset since ? CreateIdentityToken(customerId, appId, since) : CreateIdentityToken(customerId, appId);

    /// <summary>
    /// Tells Clikgate who a person is (<c>POST /v1/people/identify</c>): a click, an app installation
    /// (<c>Installation</c>, or <c>InstallationId</c> with an optional <c>AppId</c>) or your <c>CustomerId</c>, at least one. With a click or installation, <c>CustomerId</c>
    /// links it to that customer. <c>Label</c> is what your team sees instead of the click ID (1-80 characters, <c>""</c>
    /// clears it; Growth and up). Always verified (your server), so it also satisfies a referral program's
    /// <c>require_identity_token</c>. In private mode <c>CustomerId</c> is refused locally and <c>Label</c> needs
    /// "Allow labels in private mode". <c>CustomerSince</c> is when they became your customer, so existing
    /// customers are never counted as referrals or new customers; it is refused in private mode too.
    /// <para>
    /// Path B of https://clikgate.com/docs/identify-users (no identity secret or token): the app sends the
    /// <c>Clikgate-Installation</c> header (from the mobile SDK) to your server. After your own sign-in check
    /// succeeds, and at every signed-in app open, pass the header as <c>Installation</c> with your signed-in user's ID
    /// as <c>CustomerId</c> (never a customer ID read from the request). A missing or invalid header is ignored: skip
    /// the call. <c>InstallationId</c> given explicitly wins over the header. <c>AppId</c> is optional: Clikgate finds
    /// the app; if the installation ID is in several of your apps, the API answers
    /// <c>409 installation_in_several_apps</c> (a <c>ConflictException</c>, param <c>app_id</c>): send <c>AppId</c>
    /// too. Clikgate accepts installations active in the last 7 days.
    /// </para>
    /// </summary>
    /// <example><code>
    /// await clikgate.IdentifyUserAsync(new IdentifyUserParams { ClickId = clickId, CustomerId = "user_42", Label = "Ada (VIP)" });
    /// // after your sign-in check: the header from the app, your user's ID
    /// await clikgate.IdentifyUserAsync(new IdentifyUserParams { Installation = Request.Headers["Clikgate-Installation"], CustomerId = user.Id });
    /// </code></example>
    public async Task<PersonIdentified> IdentifyUserAsync(IdentifyUserParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        var appId = p.AppId;
        var installationId = p.InstallationId;
        if (installationId is null && p.Installation is not null)
        {
            // The raw Clikgate-Installation header: ignored (never sent) when missing or invalid
            var fromHeader = Installation.ParseHeader(p.Installation);
            if (fromHeader is not null)
            {
                appId ??= fromHeader.AppId;
                installationId = fromHeader.InstallationId;
            }
        }
        if (appId is not null && installationId is null)
        {
            throw Errors.Local("invalid_request", "Send InstallationId with AppId.", "installation_id");
        }
        if (p.ClickId is null && installationId is null && p.CustomerId is null)
        {
            throw Errors.Local("invalid_request", "Send ClickId, an installation (Installation or InstallationId), or CustomerId.", "click_id");
        }
        var body = new JsonObject();
        if (p.ClickId is not null) body["click_id"] = p.ClickId;
        if (appId is not null) body["app_id"] = appId;
        if (installationId is not null) body["installation_id"] = installationId;
        if (p.CustomerId is not null) body["customer_id"] = p.CustomerId;
        if (p.Label is not null) body["label"] = p.Label;
        if (p.CustomerSince is { } since)
        {
            if (p.CustomerId is null) throw Errors.Local("invalid_request", "CustomerSince needs CustomerId.", "customer_since");
            body["customer_since"] = since.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", System.Globalization.CultureInfo.InvariantCulture);
        }
        if (p.CustomerSinceReplace) body["customer_since_replace"] = true;
        if ((await _core.GuardStateAsync(cancellationToken).ConfigureAwait(false)).Guard)
        {
            Guard.Check("identify", body);
        }
        var (_, data, _) = await _core.Requester.RequestAsync(new ApiRequest("POST", "/v1/people/identify").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false);
        return new PersonIdentified(data as JsonObject);
    }

    /// <summary>The organisation's server SDK config (private mode, click-ID parameter, goals), cached for 10 minutes; null when it can't be loaded.</summary>
    /// <example><code>var config = await clikgate.ConfigAsync(); if (config?.PrivateMode == true) Console.WriteLine("private mode is on");</code></example>
    public Task<ServerSdkConfig?> ConfigAsync(CancellationToken cancellationToken = default) => _core.ConfigAsync(cancellationToken);

    /// <summary>Verifies a webhook with this client's clock (see <see cref="Webhooks"/>).</summary>
    public WebhookEvent VerifyWebhook(byte[] rawBody, string? signatureHeader, string secret) => Webhooks.Verify(rawBody, signatureHeader, secret, Webhooks.DefaultTolerance, _clock.NowMilliseconds() / 1000);

    /// <summary>Sends everything queued (and waits for sends in flight). True when done within the timeout (default 10 s). Never throws.</summary>
    /// <example><code>await clikgate.FlushAsync();   // at the end of an Azure Function or a batch job</code></example>
    public async Task<bool> FlushAsync(TimeSpan? timeout = null)
    {
        try
        {
            return await _sender.FlushAsync(timeout ?? TimeSpan.FromSeconds(10)).ConfigureAwait(false);
        }
        catch (Exception)
        {
            return false;
        }
    }

    /// <summary>
    /// Waits for the messages in hand and sends everything queued, with one time limit for both: the goals your send
    /// functions recorded on the way are sent too.
    /// </summary>
    private async Task<(bool Drained, bool Flushed)> DrainAndFlushAsync(TimeSpan timeout)
    {
        if (!Messages.IsBusy)
        {
            return (true, await FlushAsync(timeout).ConfigureAwait(false));
        }
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var queued = FlushAsync(timeout);
        var drained = await Messages.DrainAsync(timeout).ConfigureAwait(false);
        var flushed = await queued.ConfigureAwait(false);
        if (_sender.Busy)
        {
            var left = timeout - clock.Elapsed;
            flushed = left > TimeSpan.Zero && await FlushAsync(left).ConfigureAwait(false);
        }
        return (drained, flushed);
    }

    /// <summary>
    /// Stops the outgoing connections, waits for the messages your server is sending, flushes, then stops the worker and
    /// releases connections: at most <paramref name="timeout"/> (default 10 s) in all. Later <c>Goal()</c> calls go to
    /// <c>OnError</c> (<c>client_closed</c>).
    /// </summary>
    public async Task<bool> CloseAsync(TimeSpan? timeout = null)
    {
        var limit = timeout ?? TimeSpan.FromSeconds(10);
        Messages.Stop();
        if (Interlocked.Exchange(ref _closing, 1) != 0)
        {
            var (drainedToo, flushedToo) = await DrainAndFlushAsync(limit).ConfigureAwait(false);
            return drainedToo && flushedToo;
        }
        if (_exitHandler is not null)
        {
            AppDomain.CurrentDomain.ProcessExit -= _exitHandler;
        }
        var drained = true;
        var left = limit;
        if (Messages.IsBusy)
        {
            // A send function may still record goals: the client is closed once they are in
            var clock = System.Diagnostics.Stopwatch.StartNew();
            (drained, _) = await DrainAndFlushAsync(limit).ConfigureAwait(false);
            left = limit - clock.Elapsed > TimeSpan.Zero ? limit - clock.Elapsed : TimeSpan.Zero;
        }
        Interlocked.Exchange(ref _closed, 1);
        await Signing.StopAsync().ConfigureAwait(false);
        var flushed = await FlushAsync(left).ConfigureAwait(false);
        _sender.Stop();
        if (drained)
        {
            _ownHttp?.Dispose();
        }
        else
        {
            _ = DisposeLaterAsync();
        }
        return drained && flushed;
    }

    /// <summary>The answers about messages still being sent need the connection: it goes once the last one is out.</summary>
    private async Task DisposeLaterAsync()
    {
        await Messages.DrainAsync(Timeout.InfiniteTimeSpan).ConfigureAwait(false);
        _ownHttp?.Dispose();
    }

    /// <inheritdoc/>
    public async ValueTask DisposeAsync() => await CloseAsync().ConfigureAwait(false);

    /// <inheritdoc/>
    public void Dispose() => CloseAsync().GetAwaiter().GetResult();

    private static void Range(string name, int v, int lo, int hi)
    {
        if (v < lo || v > hi)
        {
            throw Invalid(name, name + " must be a number from " + lo + " to " + hi + ".");
        }
    }

    private static ConfigurationException Invalid(string param, string message) => new(message, "invalid_option", param);

    private static string KeyType(string k) =>
        k.StartsWith("cg_sdk_", StringComparison.Ordinal) ? "a mobile SDK key (cg_sdk_…)"
        : k.StartsWith("cg_site_", StringComparison.Ordinal) ? "a web script site key (cg_site_…)"
        : k.StartsWith("cg_cli_", StringComparison.Ordinal) ? "a setup command token (cg_cli_…)"
        : "not a Clikgate server API key";
}
