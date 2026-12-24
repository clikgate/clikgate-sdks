using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>
/// A signing set-up that can't work, thrown when the client (or the signer) is made, never later. <c>Code</c> is one of
/// <c>signing_key_invalid</c>, <c>signing_key_wrong_slot</c>, <c>signing_key_not_listed</c>, <c>signing_rules_invalid</c>,
/// <c>signing_approval_not_set_up</c>, <c>signing_request_key_invalid</c>, <c>signing_allowed_ips_invalid</c>,
/// <c>signing_vault_unavailable</c>, <c>signing_unavailable</c>, <c>signing_no_keys</c>. The message never holds a key.
/// </summary>
public sealed class SigningConfigurationException(string code, string message) : ConfigurationException(SigningRules.Redact(message), code);

/// <summary>The signer couldn't make a signature (its key vault is down). Not an answer: Clikgate offers the request again.</summary>
public sealed class SigningUnavailableException(string message) : Exception(SigningRules.Redact(message));

/// <summary>Where the signer logs; no line ever holds a key, a credential or message text.</summary>
public interface ISigningLogger
{
    /// <summary>One line with a stable code. Levels: <c>debug</c>, <c>info</c>, <c>warn</c>, <c>error</c>.</summary>
    void Log(string level, string code, string message);
}

/// <summary>Turns a key vault reference into a key that signs inside the vault.</summary>
public delegate Task<ISigningKey> VaultResolver(string reference, SigningKeyRole role, CancellationToken cancellationToken);

/// <summary>What the signer decided about one request, for your own audit log. Never holds message text.</summary>
public sealed record DecisionRecord(string RequestId, string Status, string Purpose, string Mode, string OrganizationId, string Publisher, IReadOnlyList<string> ReasonCodes, IReadOnlyList<string> KeyIds, int Documents);

/// <summary>The signer's answer: signed, refused or held, as the JSON that goes back to Clikgate.</summary>
public sealed class SigningResponse
{
    internal SigningResponse(Dictionary<string, object?> body)
    {
        Body = body;
    }

    /// <summary>The answer as JSON values.</summary>
    public Dictionary<string, object?> Body { get; }

    /// <summary>The request ID.</summary>
    public string Id => (string)Body["id"]!;

    /// <summary><c>signed</c>, <c>refused</c> or <c>held</c>.</summary>
    public string Status => (string)Body["status"]!;

    /// <summary>The JSON text.</summary>
    public string ToJson() => SigningJson.Stringify(Body);

    /// <inheritdoc/>
    public override string ToString() => ToJson();
}

/// <summary>One loaded key, by key ID. Never the key.</summary>
public sealed record SigningKeyStatus(string KeyId, SigningKeyRole Role, string Algorithm, string Source, bool Revoked);

/// <summary>Which keys are loaded, where they came from, which rules apply and which tables the text rules use. Never a key.</summary>
public sealed record SigningStatus(IReadOnlyList<SigningKeyStatus> Keys, string KeysFrom, string Mode, string Rules, string RulesDigest, string Tables);

/// <summary>
/// How message signing is set up (<c>ClikgateOptions.Signing</c>). Nothing is needed when <c>CLIKGATE_SIGNING_KEY</c>
/// (and the backup and test keys) are set: signing turns on by itself. Keys given here win, and then no key variable is
/// read. <see cref="ToString"/> never shows a key, and the key properties are left out of JSON.
/// </summary>
public sealed class SigningOptions
{
    /// <summary>The main key (<c>cgsk_live_…</c>) or a key vault reference; several in one text, separated by commas, spaces, tabs or line breaks, during a key change. Default: <c>CLIKGATE_SIGNING_KEY</c>.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string? Key { get; set; }

    /// <summary>The backup key (<c>cgsk_backup_…</c>) or a key vault reference. Default: <c>CLIKGATE_SIGNING_BACKUP_KEY</c>.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string? BackupKey { get; set; }

    /// <summary>The test key (<c>cgsk_test_…</c>) or a key vault reference. Default: <c>CLIKGATE_SIGNING_TEST_KEY</c>.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string? TestKey { get; set; }

    /// <summary>Advanced: keys of your own (an HSM) for the three slots, in place of key text.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public IList<ISigningKey>? LiveSigningKeys { get; set; }

    /// <summary>Advanced: your own backup keys.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public IList<ISigningKey>? BackupSigningKeys { get; set; }

    /// <summary>Advanced: your own test keys.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public IList<ISigningKey>? TestSigningKeys { get; set; }

    /// <summary>The settings file's path, the settings as a dictionary, or <see cref="SigningRules"/>. Default: <c>CLIKGATE_SIGNING_RULES</c>, else the built-in rules.</summary>
    public object? Rules { get; set; }

    /// <summary>False keeps signing off whatever keys are set.</summary>
    public bool Enabled { get; set; } = true;

    /// <summary>For approval mode: your own answer for a request.</summary>
    public ApprovalCallback? Approve { get; set; }

    /// <summary>Called with every decision, for your own audit log.</summary>
    public Action<DecisionRecord>? OnDecision { get; set; }

    /// <summary>For the signing route: the request key from Settings › Signing (<c>cgrk_…</c>). Default: <c>CLIKGATE_SIGNING_REQUEST_KEY</c>.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string? RequestKey { get; set; }

    /// <summary>For the signing route: the only addresses requests may come from. Default: <c>CLIKGATE_SIGNING_ALLOWED_IPS</c>.</summary>
    public IList<string>? AllowedIps { get; set; }

    /// <summary>For the signing route: how many proxies of your own stand in front (<c>X-Forwarded-For</c>), 0 to 9. Default: <c>CLIKGATE_SIGNING_TRUSTED_PROXIES</c> (one digit), else 0.</summary>
    public int? TrustedProxies { get; set; }

    /// <summary>Advanced (tests): where environment variables are read. Default: <see cref="Environment.GetEnvironmentVariable(string)"/>.</summary>
    public Func<string, string?>? Env { get; set; }

    /// <summary>Advanced: where the signer logs. Default: the client's logger.</summary>
    public ISigningLogger? Logger { get; set; }

    /// <summary>Advanced (tests): the clock, in milliseconds since 1970.</summary>
    public Func<long>? Now { get; set; }

    /// <summary>Advanced (tests): how the settings file and token files are read. The settings file is read as bytes when this isn't set.</summary>
    public Func<string, string>? ReadFile { get; set; }

    /// <summary>Advanced: your own key vault adapter.</summary>
    public VaultResolver? Vault { get; set; }

    /// <summary>Advanced: the HTTP call for approval webhooks and key vaults. Default: the client's <c>HttpClient</c>.</summary>
    public IHttpFetch? Fetch { get; set; }

    /// <summary>Advanced: the SDK's name for the answer's <c>signer.sdk</c>.</summary>
    public string? Sdk { get; set; }

    /// <inheritdoc/>
    public override string ToString() => "SigningOptions(keys " + (Key is null && BackupKey is null && TestKey is null ? "not set" : "set") + ", rules " + (Rules is string path ? path : Rules is null ? "default" : "code") + ")";

    internal SigningOptions Copy() => (SigningOptions)MemberwiseClone();
}

/// <summary>
/// The signer: keys, rules and the one decision every request goes through, whichever way it arrived. Make it with
/// <see cref="CreateAsync"/>.
/// </summary>
public sealed class Signer
{
    /// <summary>The version of the signing core this port follows.</summary>
    public const string CoreVersion = "1.0.0";

    /// <summary>The warning every start in <c>automatic</c> mode carries.</summary>
    public const string AutomaticWarning = "Clikgate signing is in automatic mode: every request from Clikgate is signed without being checked. That protects you from attacks on the network, not from misuse of a Clikgate account or of Clikgate itself.";

    /// <summary>The warning a start carries while a wildcard is an allowed web domain and no link domain is listed.</summary>
    public const string WildcardWarning = "Clikgate signing: \"web.domains\" allows every host under a domain, and \"web.link_domains\" lists none. If Clikgate serves links on a host of yours (go.example.com), list it under \"web.link_domains\": where such a link leads is decided when it is opened, and a web button on it would not be signed with its destination.";

    /// <summary>The warning a start carries while any app page may be opened and none is listed.</summary>
    public const string OpenPathsWarning = "Clikgate signing: your signing settings list no app pages, so a message may open any page of your app, with whatever its path holds. If a page of your app takes a value from its path (a recipient, an amount), list your pages under \"app.paths\" and set \"app.other_paths: refuse\".";

    private static readonly Regex Vault = new("^(gcp-kms|aws-kms|azure-kv)://", RegexOptions.CultureInvariant);
    private static readonly Regex RequestKeyPattern = new("^cgrk_[a-z2-7]{52}\\z", RegexOptions.CultureInvariant);

    /// <summary>One text may hold several keys, separated by commas, spaces, tabs or line breaks: these five characters and no others.</summary>
    private static readonly char[] KeySeparators = [' ', '\t', '\r', '\n', ','];

    private readonly Dictionary<SigningKeyRole, List<ISigningKey>> _slots;
    private readonly string _keysFrom;
    private readonly string _rulesName;
    private readonly HashSet<string> _revoked = new(StringComparer.Ordinal);

    /// <summary>Request IDs counted against the hourly limit, with the second each was first seen, oldest first.</summary>
    private readonly Dictionary<string, long> _recent = new(StringComparer.Ordinal);
    private readonly Queue<string> _recentOrder = new();

    // The withdrawals counted in the last hour, kept apart from the requests
    private readonly Dictionary<string, long> _recentWithdrawals = new(StringComparer.Ordinal);
    private readonly Queue<string> _recentWithdrawalsOrder = new();
    private readonly Approval.NotifiedMemory _notified = new();

    /// <summary>Requests that were told they wait for their link, with the second each was last told.</summary>
    private readonly Dictionary<string, long> _waitingForLink = new(StringComparer.Ordinal);
    private readonly object _lock = new();

    // Only what deciding needs: never the options object, which may hold key text
    private readonly ISigningLogger? _logger;
    private readonly Func<long>? _now;
    private readonly string _sdk;
    private readonly ApprovalCallback? _approve;
    private readonly Action<DecisionRecord>? _onDecision;
    private readonly IHttpFetch? _fetch;
    private readonly Func<string, string?> _secret;

    /// <summary>The request key is kept in a closure, never in a field that a debugger or a serialiser would show.</summary>
    private readonly Func<byte[], string?, string?>? _checkRouteSignature;

    private Signer(Dictionary<SigningKeyRole, List<ISigningKey>> slots, SigningRules rules, string keysFrom, string rulesName, SigningOptions options, List<AddressRange>? allowed, string? requestKey, int trustedProxies)
    {
        _slots = slots;
        Rules = rules;
        _keysFrom = keysFrom;
        _rulesName = rulesName;
        AllowedRanges = allowed;
        TrustedProxies = trustedProxies;
        _logger = options.Logger;
        _now = options.Now;
        _sdk = options.Sdk ?? "clikgate-signing/" + CoreVersion;
        _approve = options.Approve;
        _onDecision = options.OnDecision;
        _fetch = options.Fetch;
        // Secrets are read by name when they are needed, and are never a property of this object
        _secret = options.Env ?? Environment.GetEnvironmentVariable;
        if (requestKey is not null)
        {
            _checkRouteSignature = (body, header) => RouteChecks.CheckRequestSignature(body, header, requestKey, NowSeconds());
        }
    }

    /// <summary>The settings in use.</summary>
    public SigningRules Rules { get; }

    internal List<AddressRange>? AllowedRanges { get; }

    internal int TrustedProxies { get; }

    private void Log(string level, string code, string message) => _logger?.Log(level, code, message);

    internal ISigningLogger? Logger => _logger;

    /// <summary>Seconds since 1970, from the signer's clock.</summary>
    public long NowSeconds()
    {
        var millis = _now?.Invoke() ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        return (long)Math.Floor(millis / 1000.0);
    }

    /// <summary>True when a request key is set, which turns the signing route on.</summary>
    public bool HasRequestKey => _checkRouteSignature is not null;

    /// <summary>
    /// Checks the <c>Clikgate-Signature</c> header of a request to the signing route against this signer's request key.
    /// Null when it is good, else why not. The key itself never leaves the signer.
    /// </summary>
    public string? RouteSignatureProblem(byte[] body, string? header) => _checkRouteSignature is null ? "no_matching_signature" : _checkRouteSignature(body, header);

    /// <summary>What a signer shows of itself: key IDs, the mode and the rules. Never a key.</summary>
    public override string ToString() => "Signer(" + SigningJson.Stringify(StatusMap()) + ")";

    private Dictionary<string, object?> StatusMap()
    {
        var status = Status();
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["keys"] = status.Keys.Select(k => (object?)new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["key_id"] = k.KeyId,
                ["role"] = k.Role.Wire(),
                ["algorithm"] = k.Algorithm,
                ["source"] = k.Source,
                ["revoked"] = k.Revoked,
            }).ToList(),
            ["keys_from"] = status.KeysFrom,
            ["mode"] = status.Mode,
            ["rules"] = status.Rules,
            ["rules_digest"] = status.RulesDigest,
            ["tables"] = status.Tables,
        };
    }

    /// <summary>The Unicode version and the version of the tables the text rules use: <c>18.0.0-1</c>.</summary>
    public static string Tables => TextData.Instance.UnicodeVersion + "-" + TextData.Instance.TableVersion.ToString(System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>Every key loaded, with its role.</summary>
    public List<SigningPublicKey> PublicKeys()
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        return new[] { SigningKeyRole.Live, SigningKeyRole.Backup, SigningKeyRole.Test }.SelectMany(r => _slots[r]).Select(k => k.PublicKey).Where(p => seen.Add(p.KeyId)).ToList();
    }

    /// <summary>The keys a document of this mode is signed with: every main key not revoked, then the backup key.</summary>
    public List<ISigningKey> SigningKeys(string mode)
    {
        if (mode == "test")
        {
            return [.. _slots[SigningKeyRole.Test]];
        }
        var output = new List<ISigningKey>();
        lock (_lock)
        {
            foreach (var key in _slots[SigningKeyRole.Live].Concat(_slots[SigningKeyRole.Backup]))
            {
                if (!_revoked.Contains(key.PublicKey.KeyId) && output.All(k => k.PublicKey.KeyId != key.PublicKey.KeyId))
                {
                    output.Add(key);
                }
            }
        }
        return output;
    }

    /// <summary>Notes key IDs Clikgate says are revoked; only this signer's own main keys are affected.</summary>
    public void NoteRevoked(IEnumerable<string> keyIds)
    {
        foreach (var id in keyIds)
        {
            var mine = _slots[SigningKeyRole.Live].Any(k => k.PublicKey.KeyId == id && k.PublicKey.Role == SigningKeyRole.Live);
            bool added;
            lock (_lock)
            {
                added = mine && _revoked.Add(id);
            }
            if (added)
            {
                Log("warn", "signing_key_revoked", SigningKeys("live").Count > 0
                    ? "Clikgate signing: key " + id + " is revoked; Live messages are now signed with the backup key"
                    : "Clikgate signing: key " + id + " is revoked and no other live key is loaded. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) on this server");
            }
        }
    }

    private bool IsRevoked(string keyId)
    {
        lock (_lock)
        {
            return _revoked.Contains(keyId);
        }
    }

    /// <summary>Which keys are loaded (by key ID), where they came from and which rules apply.</summary>
    public SigningStatus Status() => new(
        new[] { SigningKeyRole.Live, SigningKeyRole.Backup, SigningKeyRole.Test }.SelectMany(r => _slots[r])
            .Select(k => new SigningKeyStatus(k.PublicKey.KeyId, k.PublicKey.Role, k.PublicKey.Algorithm.Wire(), k.Source, IsRevoked(k.PublicKey.KeyId))).ToList(),
        _keysFrom,
        Rules.Mode,
        _rulesName,
        Rules.Source,
        Tables);

    private string Part(SigningKeyRole role, string name) =>
        _slots[role].Count == 0 ? "no " + name + " key" : string.Join(", ", _slots[role].Select(k => name + " key " + k.PublicKey.KeyId + " (" + k.Source + ")"));

    /// <summary>The start-up line: signing is on, which keys (by key ID) and rules; <paramref name="transport"/> says how requests arrive.</summary>
    public string StartupLine(string? transport)
    {
        var line = "Clikgate signing is on: " + Part(SigningKeyRole.Live, "live") + ", " + Part(SigningKeyRole.Backup, "backup") + ", " + Part(SigningKeyRole.Test, "test")
            + "; keys from " + _keysFrom + "; rules " + _rulesName + "; mode " + Rules.Mode;
        return transport is null ? line : line + "; " + transport;
    }

    /// <summary>
    /// Logs the start-up line, and the warnings a set-up carries: automatic mode, and app pages left open. Called once per
    /// process by whatever starts the signer, when the first way for requests to arrive starts.
    /// </summary>
    public void Announce(string? transport)
    {
        Log("info", "signing_on", StartupLine(transport));
        if (Rules.Mode == "automatic")
        {
            Log("warn", "signing_automatic_mode", AutomaticWarning);
            return;
        }
        if (Rules.AppPaths.Count == 0 && Rules.OtherPaths == "allow")
        {
            Log("warn", "signing_app_paths_open", OpenPathsWarning);
        }
        if (Rules.WebLinkDomains.Count == 0 && Rules.WebDomains.Any(domain => domain.Subdomains))
        {
            Log("warn", "signing_wildcard_without_link_domains", WildcardWarning);
        }
    }

    private Dictionary<string, object?> Info() => new(StringComparer.Ordinal)
    {
        ["core"] = CoreVersion,
        ["sdk"] = _sdk,
        ["mode"] = Rules.Mode,
        ["rules"] = Rules.Source,
        ["tables"] = Tables,
    };

    private SigningResponse Refused(string id, IEnumerable<Reason> found) => new(new Dictionary<string, object?>(StringComparer.Ordinal)
    {
        ["protocol"] = 1L,
        ["id"] = id,
        ["status"] = "refused",
        ["reasons"] = found.Take(Reason.MaxReasons).Select(r => (object?)r.ToMap()).ToList(),
        ["signer"] = Info(),
    });

    private void Record(SigningRequest? request, SigningResponse response)
    {
        var codes = response.Status == "refused" ? Js.Arr(response.Body["reasons"]).Select(r => (string)Js.Obj(r)["code"]!).ToList() : [];
        var kids = response.Status == "signed" ? Js.Arr(response.Body["signatures"]).SelectMany(l => Js.Arr(l)).Select(s => (string)Js.Obj(s)["kid"]!).Distinct().ToList() : [];
        var publisher = request is null ? string.Empty : request.Publisher.Email ?? "api_key:" + (request.Publisher.ApiKeyPrefix ?? string.Empty);
        var record = new DecisionRecord(response.Id, response.Status, request?.Purpose ?? string.Empty, request?.Mode ?? string.Empty, request?.OrganizationId ?? string.Empty, publisher, codes, kids, request?.Documents.Count ?? 0);
        // A log line carries internal IDs only: the publisher's email goes to OnDecision, not to the log
        Log("debug", "signing_decision", "Clikgate signing: request " + record.RequestId + " " + record.Status);
        try
        {
            _onDecision?.Invoke(record);
        }
        catch (Exception)
        {
            Log("error", "signing_on_decision_failed", "Clikgate signing: the OnDecision callback threw");
        }
    }

    /// <summary>
    /// <c>publishers.roles</c> names the roles that may publish, and the word <c>api_key</c> for API keys.
    /// <c>publishers.email_domains</c> names the email domains of the users who may. As soon as either is set, an API key
    /// publishes only when <c>roles</c> lists <c>api_key</c>.
    /// </summary>
    private bool PublisherAllowed(SigningRequest request)
    {
        var publisher = request.Publisher;
        if (publisher.Type == "api_key")
        {
            return Rules.Roles is null ? Rules.EmailDomains is null : Rules.Roles.Contains("api_key");
        }
        // The word api_key in the list stands for API keys: a user whose role has that name is not let in by it
        if (Rules.Roles is not null && (publisher.Role == "api_key" || !Rules.Roles.Contains(publisher.Role ?? string.Empty)))
        {
            return false;
        }
        if (Rules.EmailDomains is not null)
        {
            // The part after the "@", with A to Z as a to z and nothing else changed
            var email = SigningText.AsciiLower(publisher.Email ?? string.Empty);
            return Rules.EmailDomains.Contains(email.Substring(email.LastIndexOf('@') + 1));
        }
        return true;
    }

    /// <summary>
    /// The hourly limit counts requests, not offers: a request that was counted, or that comes back with this signer's own
    /// state token because it is waiting for approval, is never counted again. Withdrawals that would be signed have a
    /// count of their own, beside the count of all requests.
    /// </summary>
    private bool WithinLimit(SigningRequest request, string digest, long now, bool waiting, bool withdrawal = false)
    {
        var limit = withdrawal ? Rules.WithdrawalsPerHour : Rules.RequestsPerHour;
        var recent = withdrawal ? _recentWithdrawals : _recent;
        var order = withdrawal ? _recentWithdrawalsOrder : _recentOrder;
        if (limit == 0)
        {
            return true;
        }
        lock (_lock)
        {
            while (order.Count > 0 && recent[order.Peek()] <= now - 3600)
            {
                recent.Remove(order.Dequeue());
            }
            // A request is its ID together with its documents: the same ID with other documents is another request
            var key = request.Id + ":" + digest;
            if (waiting || recent.ContainsKey(key))
            {
                return true;
            }
            if (recent.Count >= limit)
            {
                return false;
            }
            recent[key] = now;
            order.Enqueue(key);
            return true;
        }
    }

    private static Reason Problem(DocumentProblem problem, int index)
    {
        var where = new Reason.Where(index, problem.Path, null);
        return problem.Code switch
        {
            "not_canonical" => Reason.NotCanonical(where),
            "unsupported_document" => Reason.UnsupportedDocument(where),
            _ => Reason.InvalidDocument(where),
        };
    }

    /// <summary>
    /// Decides one signing request (parsed JSON). Never throws for anything in the request; throws
    /// <see cref="SigningUnavailableException"/> only when a key couldn't sign.
    /// </summary>
    public Task<SigningResponse> HandleAsync(object? value, CancellationToken cancellationToken = default) => HandleAsync(value, null, cancellationToken);

    /// <summary>
    /// Decides one signing request, for a caller that takes requests for <paramref name="modes"/> only (the outgoing
    /// connection passes what its API key covers): a request for another mode is refused with <c>mode_not_served</c>.
    /// </summary>
    public async Task<SigningResponse> HandleAsync(object? value, IReadOnlyList<string>? modes, CancellationToken cancellationToken = default)
    {
        var read = SigningRequest.Read(value);
        if (read.Request is null)
        {
            var refused = Refused(read.Id, [read.Reason ?? Reason.InvalidRequest()]);
            Record(null, refused);
            return refused;
        }
        var response = await DecideAsync(read.Request, modes, cancellationToken).ConfigureAwait(false);
        Record(read.Request, response);
        return response;
    }

    /// <summary>
    /// The checks of a <c>settings</c> request: the one document, its organisation, mode and end, then the ceilings of
    /// the settings file, which hold in every mode, and the web domains where rules run.
    /// </summary>
    private void CheckSettings(SigningRequest request, long now, bool enforce, List<Reason> found)
    {
        var read = Documents.ReadSettings(request.Documents[0]);
        if (!read.Ok)
        {
            found.Add(Problem(read.Problem!, 0));
            return;
        }
        var d = read.Document!;
        if (d.Org != request.OrganizationId)
        {
            found.Add(Reason.OrganizationMismatch(Reason.Where.Of(0, "/org")));
        }
        else if (d.Mode != request.Mode)
        {
            found.Add(Reason.ModeMismatch(Reason.Where.Of(0, "/mode")));
        }
        else if (d.NotAfter <= now)
        {
            found.Add(Reason.AlreadyEnded(Reason.Where.Of(0, "/not_after")));
        }
        else if (enforce && d.NotAfter - now > Rules.MaxDays * 86_400L + Documents.ClockSeconds)
        {
            found.Add(Reason.WindowTooLong(Reason.Where.Of(0, "/not_after"), Rules.MaxDays));
        }
        else
        {
            // The ceilings of the settings file hold in every mode, automatic included
            if (d.Limits.PerDay > Rules.MaxPerDay)
            {
                found.Add(Reason.LimitTooHigh(Reason.Where.Of(0, "/settings/limits/per_day"), "per_day", Rules.MaxPerDay));
            }
            if (d.Limits.PerWeek > Rules.MaxPerWeek)
            {
                found.Add(Reason.LimitTooHigh(Reason.Where.Of(0, "/settings/limits/per_week"), "per_week", Rules.MaxPerWeek));
            }
            if (d.Limits.OverlaysPerSession > Rules.MaxOverlaysPerSession)
            {
                found.Add(Reason.LimitTooHigh(Reason.Where.Of(0, "/settings/limits/overlays_per_session"), "overlays_per_session", Rules.MaxOverlaysPerSession));
            }
            if (!d.QuietDefaults && !Rules.AllowQuietDefaultsOff)
            {
                found.Add(Reason.QuietDefaultsRequired(Reason.Where.Of(0, "/settings/quiet/defaults")));
            }
            // Settings that name no domains allow every domain: not where the file lists the ones it allows
            if (enforce && Rules.WebDomains.Count > 0 && d.WebDomains is null && found.Count < Reason.MaxReasons)
            {
                found.Add(Reason.AnyDomainNotAllowed(Reason.Where.Of(0, "/settings/web_domains")));
            }
            // Where rules run and the file lists web domains, the signed list stays inside them
            if (enforce && Rules.WebDomains.Count > 0 && d.WebDomains is { } hosts)
            {
                for (var i = 0; i < hosts.Count && found.Count < Reason.MaxReasons; i++)
                {
                    if (!Addresses.DomainAllowed(hosts[i], Rules.WebDomains))
                    {
                        found.Add(Reason.DomainNotAllowed(Reason.Where.Of(0, "/settings/web_domains/" + i.ToString(System.Globalization.CultureInfo.InvariantCulture)), hosts[i]));
                    }
                }
            }
        }
    }

    private async Task<SigningResponse> DecideAsync(SigningRequest request, IReadOnlyList<string>? modes, CancellationToken ct)
    {
        var now = NowSeconds();
        var enforce = Rules.Mode != "automatic";
        if (request.ExpiresAt < now)
        {
            return Refused(request.Id, [Reason.RequestExpired()]);
        }
        if (Rules.OrganizationId is not null && request.OrganizationId != Rules.OrganizationId)
        {
            return Refused(request.Id, [Reason.OrganizationMismatch(Reason.Where.None)]);
        }
        if (modes is not null && !modes.Contains(request.Mode))
        {
            return Refused(request.Id, [Reason.ModeNotServed(request.Mode)]);
        }
        if (enforce && request.Purpose is not ("setup_check" or "withdraw") && !PublisherAllowed(request))
        {
            return Refused(request.Id, [Reason.PublisherNotAllowed()]);
        }
        var keys = SigningKeys(request.Mode);
        var digest = Documents.DocumentsDigest(request.Documents);
        var heldAlready = Approval.IsHeldAlready(request, digest, keys);
        if (!WithinLimit(request, digest, now, heldAlready))
        {
            return Refused(request.Id, [Reason.RateLimited()]);
        }
        WithdrawalNotice? withdrawn = null;
        var found = new List<Reason>();
        var purpose = request.Purpose switch
        {
            "setup_check" => "setup-check",
            "settings" => "inapp-settings",
            "withdraw" => "withdrawal",
            _ => "inapp-message",
        };
        if (request.Purpose == "setup_check")
        {
            if (request.Documents.Count != 1)
            {
                return Refused(request.Id, [Reason.InvalidRequest()]);
            }
            var check = Documents.ReadSetupCheck(request.Documents[0]);
            if (!check.Ok)
            {
                found.Add(Problem(check.Problem!, 0));
            }
            else if (check.Document!.Org != request.OrganizationId)
            {
                found.Add(Reason.OrganizationMismatch(Reason.Where.Of(0, "/org")));
            }
            else if (check.Document.Mode != request.Mode)
            {
                found.Add(Reason.ModeMismatch(Reason.Where.Of(0, "/mode")));
            }
        }
        else if (request.Purpose == "settings")
        {
            if (request.Documents.Count != 1)
            {
                return Refused(request.Id, [Reason.InvalidRequest()]);
            }
            CheckSettings(request, now, enforce, found);
        }
        else if (request.Purpose == "withdraw")
        {
            if (request.Documents.Count != 1)
            {
                return Refused(request.Id, [Reason.InvalidRequest()]);
            }
            // No rule about content and no publisher stand in the way of taking a message away. What the request must
            // bring is looked at once the keys are known
            var notice = Documents.ReadWithdrawal(request.Documents[0]);
            if (!notice.Ok)
            {
                found.Add(Problem(notice.Problem!, 0));
            }
            else if (notice.Document!.Org != request.OrganizationId)
            {
                found.Add(Reason.OrganizationMismatch(Reason.Where.Of(0, "/org")));
            }
            else if (notice.Document.Mode != request.Mode)
            {
                found.Add(Reason.ModeMismatch(Reason.Where.Of(0, "/mode")));
            }
            else
            {
                withdrawn = notice.Document;
            }
        }
        else
        {
            var linkDomains = request.Info.TryGetValue("link_domains", out var given) && given is List<object?> list ? list.OfType<string>().ToList() : [];
            // A published message is signed for a limited time, and not long before it starts; a preview has no window of
            // its own (the signer writes its end when it signs). Both limits leave room for clocks that differ
            var maxSeconds = Rules.MaxDays * 86_400L + Documents.ClockSeconds;
            var maxStartSeconds = Rules.MaxStartDays * 86_400L + Documents.ClockSeconds;
            for (var index = 0; index < request.Documents.Count && found.Count < Reason.MaxReasons; index++)
            {
                var text = request.Documents[index];
                var document = Documents.ReadMessage(text, true);
                if (!document.Ok)
                {
                    // A setup check where a message belongs is a request that doesn't hold together
                    found.Add(Documents.DocumentType(text) == "setup_check" ? Reason.InvalidDocument(Reason.Where.Of(index, "/type")) : Problem(document.Problem!, index));
                    continue;
                }
                var d = document.Document!;
                if (d.Org != request.OrganizationId)
                {
                    found.Add(Reason.OrganizationMismatch(Reason.Where.Of(index, "/org")));
                }
                else if (d.Mode != request.Mode)
                {
                    found.Add(Reason.ModeMismatch(Reason.Where.Of(index, "/mode")));
                }
                else if (d.Preview != (request.Purpose == "preview"))
                {
                    found.Add(Reason.InvalidDocument(Reason.Where.Of(index, "/preview")));
                }
                else if (d.NotAfter is long notAfter && notAfter <= now)
                {
                    found.Add(Reason.AlreadyEnded(Reason.Where.Of(index, "/not_after")));
                }
                // A signature is good for a limited time: a message with no end, or a longer one, is asked for again
                else if (enforce && !d.Preview && (d.NotAfter is not long end || end - Math.Max(now, d.NotBefore ?? now) > maxSeconds))
                {
                    found.Add(Reason.WindowTooLong(Reason.Where.Of(index, "/not_after"), Rules.MaxDays));
                }
                // And it is not signed long before it starts: the rules that count are the ones in force near that time
                else if (enforce && !d.Preview && d.NotBefore is long start && start - now > maxStartSeconds)
                {
                    found.Add(Reason.StartTooFar(Reason.Where.Of(index, "/not_before"), Rules.MaxStartDays));
                }
                else
                {
                    found.AddRange(MessageChecks.Check(d, Rules, index, enforce, linkDomains));
                }
            }
        }
        if (found.Count > 0)
        {
            return Refused(request.Id, found);
        }
        if (keys.Count == 0)
        {
            var wasRevoked = request.Mode == "live" && _slots[SigningKeyRole.Live].Any(k => IsRevoked(k.PublicKey.KeyId));
            return Refused(request.Id, [wasRevoked ? Reason.SigningKeyRevoked() : Reason.NoKeyForMode(request.Mode)]);
        }
        if (request.Purpose == "withdraw")
        {
            // A notice is signed only for a message this signer signed, up to the version it signed: whoever sends the
            // requests can't take away a version that was never published, or the ones still to come. In every mode
            if (withdrawn is null || !Approval.WithdrawsWhatWasSigned(request, withdrawn, keys.Select(k => k.PublicKey).ToList()))
            {
                return Refused(request.Id, [Reason.WithdrawalNotProven()]);
            }
            // And only so many an hour
            if (!WithinLimit(request, digest, now, heldAlready, true))
            {
                return Refused(request.Id, [Reason.RateLimited()]);
            }
        }
        // What waits for a person: Live messages and Live delivery settings; previews in a Live app unless the settings say
        // otherwise; Test messages and Test delivery settings only when the settings ask for it. A withdrawal waits only
        // where the settings ask for that
        var waits = request.Mode == "test" ? Rules.ApprovalTestMessages : request.Purpose != "preview" || Rules.ApprovalLivePreviews;
        // A renewal of what this signer signed, with nothing changed but its end, was approved when it was first
        // signed: nobody is asked again, unless the settings want a person every time
        var renewal = Rules.Mode == "approval" && waits && Rules.ApprovalRenewUnchanged && Approval.RenewsWhatWasSigned(request, keys.Select(k => k.PublicKey).ToList(), now);
        if (renewal)
        {
            // The request's ID and nothing of its documents or of a key
            Log("info", "signing_renewed_unchanged", "Clikgate signing: request " + request.Id + " is a renewal of unchanged content and was signed without a second approval");
        }
        if (Rules.Mode == "approval" && request.Purpose != "setup_check" && (request.Purpose != "withdraw" || Rules.ApprovalWithdrawals) && waits && !renewal)
        {
            Approval.Outcome outcome;
            try
            {
                var context = new Approval.Context(request, digest, keys, now, Rules, _approve, _secret, FetchOf, (code, message) =>
                {
                    // A request that waits for its link is offered again every minute: it is told once an hour
                    if (code == "approval_links_limit")
                    {
                        var key = request.Id + ":" + digest;
                        lock (_lock)
                        {
                            if (_waitingForLink.TryGetValue(key, out var told) && told > now - 3600)
                            {
                                return;
                            }
                            Approval.NotifiedMemory.Forget(_waitingForLink, now);
                            _waitingForLink[key] = now;
                        }
                    }
                    Log("warn", code, "Clikgate signing: " + message);
                }, _notified);
                outcome = await Approval.StepAsync(context, ct).ConfigureAwait(false);
            }
            catch (Exception e)
            {
                throw Unavailable(request, e);
            }
            switch (outcome.Kind)
            {
                case "refused":
                    return Refused(request.Id, [Reason.RefusedByApprover()]);
                case "timed_out":
                    return Refused(request.Id, [Reason.ApprovalTimedOut()]);
                case "held":
                    return new SigningResponse(new Dictionary<string, object?>(StringComparer.Ordinal)
                    {
                        ["protocol"] = 1L,
                        ["id"] = request.Id,
                        ["status"] = "held",
                        ["hold"] = new Dictionary<string, object?>(StringComparer.Ordinal)
                        {
                            ["code"] = "waiting_for_approval",
                            ["message"] = "Waiting for approval in your organisation's system",
                            ["retry_after"] = (long)outcome.RetryAfter,
                        },
                        ["signer_state"] = outcome.State,
                        ["signer"] = Info(),
                    });
            }
        }
        var signatures = new List<object?>();
        // A preview lasts half an hour from the moment it is signed, however long it waited for a person: its end is
        // written now, into the text that is signed, and the answer carries that text
        var preview = request.Purpose == "preview";
        var previewEnd = NowSeconds() + Documents.PreviewSeconds;
        var signedDocuments = preview ? request.Documents.Select(text => Documents.PreviewWithEnd(text, previewEnd)).ToList() : request.Documents.ToList();
        try
        {
            foreach (var text in signedDocuments)
            {
                var bytes = SigningBytes.Utf8(text);
                var forDocument = new List<object?>();
                foreach (var key in keys)
                {
                    forDocument.Add((await Signatures.SignAsync(key, purpose, bytes, ct).ConfigureAwait(false)).ToMap());
                }
                signatures.Add(forDocument);
            }
        }
        catch (Exception e)
        {
            throw Unavailable(request, e);
        }
        var signed = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["protocol"] = 1L,
            ["id"] = request.Id,
            ["status"] = "signed",
            ["signatures"] = signatures,
        };
        if (preview)
        {
            signed["signed_documents"] = signedDocuments.Select(text => (object?)text).ToList();
        }
        signed["signer"] = Info();
        return new SigningResponse(signed);
    }

    private SigningUnavailableException Unavailable(SigningRequest request, Exception e)
    {
        // The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is tried again
        var why = SigningRules.Redact(e.Message);
        Log("error", "signing_failed", "Clikgate signing: request " + request.Id + " could not be signed: " + why);
        return new SigningUnavailableException(why);
    }

    internal IHttpFetch FetchOf => _fetch ?? HttpClientFetch.Default;

    /// <summary>A revocation notice: the canonical text, its signature by the backup key, and the revoked key's ID.</summary>
    public sealed class Revocation
    {
        internal Revocation(string signed, IReadOnlyList<DocumentSignature> signatures, string revokedKid)
        {
            Signed = signed;
            Signatures = signatures;
            RevokedKid = revokedKid;
        }

        /// <summary>The notice's canonical text.</summary>
        public string Signed { get; }

        /// <summary>Its signature by the backup key.</summary>
        public IReadOnlyList<DocumentSignature> Signatures { get; }

        /// <summary>The revoked key's ID.</summary>
        public string RevokedKid { get; }

        /// <summary>True once Clikgate has the notice; otherwise send <see cref="ToMap"/> yourself.</summary>
        public bool Sent { get; internal set; }

        /// <summary><c>{"signed", "signatures"}</c>: what goes to Clikgate.</summary>
        public Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
        {
            ["signed"] = Signed,
            ["signatures"] = Signatures.Select(s => (object?)s.ToMap()).ToList(),
        };
    }

    /// <summary>
    /// Revokes the main key: the notice for it, signed with the backup key (which must be loaded), and from then on Live
    /// messages are signed with the backup key in this process. It can't be undone.
    /// </summary>
    public async Task<Revocation> RevokeAsync(SigningKeyRole which, string? organization = null, CancellationToken cancellationToken = default)
    {
        if (which != SigningKeyRole.Live)
        {
            throw new SigningConfigurationException("signing_key_invalid", "Only the main key can be revoked: RevokeAsync(SigningKeyRole.Live)");
        }
        var org = organization ?? Rules.OrganizationId ?? throw new SigningConfigurationException("signing_rules_invalid", "Give your organisation ID: RevokeAsync(SigningKeyRole.Live, \"org_…\"), or set \"organization\" in the signing settings");
        var backup = _slots[SigningKeyRole.Backup].FirstOrDefault()
            ?? throw new SigningConfigurationException("signing_no_keys", "Revoking needs the backup key: set CLIKGATE_SIGNING_BACKUP_KEY (or Signing.BackupKey) where you run this");
        var target = _slots[SigningKeyRole.Live].FirstOrDefault(k => k.PublicKey.Role == SigningKeyRole.Live && !IsRevoked(k.PublicKey.KeyId))
            ?? throw new SigningConfigurationException("signing_no_keys", "There is no main key loaded here to revoke");
        var signed = Documents.WriteRevocation(org, target.PublicKey.KeyId, NowSeconds());
        DocumentSignature signature;
        try
        {
            signature = await Signatures.SignAsync(backup, "revocation", SigningBytes.Utf8(signed), cancellationToken).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            throw new SigningUnavailableException("the backup key could not sign the revocation: " + e.Message);
        }
        lock (_lock)
        {
            _revoked.Add(target.PublicKey.KeyId);
        }
        Log("warn", "signing_key_revoked", "Clikgate signing: key " + target.PublicKey.KeyId + " is revoked. Live messages are now signed with the backup key " + backup.PublicKey.KeyId + ". On every signing server, put the backup key in CLIKGATE_SIGNING_KEY (or signing.key)");
        return new Revocation(signed, [signature], target.PublicKey.KeyId);
    }

    // MAKING ONE

    private sealed record Loaded(Dictionary<SigningKeyRole, List<object>> Slots, string KeysFrom, SigningRules Rules, string RulesName);

    /// <summary>The keys in one text: several may stand in it, separated by commas, spaces, tabs or line breaks.</summary>
    public static List<string> SplitKeyList(string? value) => (value ?? string.Empty).Split(KeySeparators).Where(s => s.Length > 0).ToList();

    private static List<object> FromEnv(string? value) => SplitKeyList(value).Select(s => (object)s).ToList();

    private static Func<string, string?> EnvFor(SigningOptions options) => options.Env ?? Environment.GetEnvironmentVariable;

    private static (SigningRules Rules, string Name) ReadRules(SigningOptions options)
    {
        try
        {
            switch (options.Rules)
            {
                case SigningRules rules:
                    return (rules, rules.Source == "built-in" ? "built-in" : "code");
                case IDictionary map:
                    return (SigningRules.FromMap(map), "code");
            }
            var path = options.Rules as string ?? EnvFor(options)("CLIKGATE_SIGNING_RULES");
            if (string.IsNullOrEmpty(path))
            {
                return (SigningRules.BuiltIn(), "built-in");
            }
            object content;
            try
            {
                // The file's bytes, so that a file that isn't UTF-8 stops the load instead of being read with repairs
                content = options.ReadFile is not null ? options.ReadFile(path!) : (object)File.ReadAllBytes(path!);
            }
            catch (Exception)
            {
                throw new SigningConfigurationException("signing_rules_invalid", "The signing settings file can't be read: " + path);
            }
            return (content is byte[] bytes ? SigningRules.Parse(bytes) : SigningRules.Parse((string)content), SigningRules.RedactKeys(path!));
        }
        catch (RulesException e)
        {
            throw new SigningConfigurationException("signing_rules_invalid", e.Message);
        }
    }

    private static Loaded? Load(SigningOptions options)
    {
        var (rules, name) = ReadRules(options);
        var slots = new Dictionary<SigningKeyRole, List<object>>();
        string keysFrom;
        // First match wins, and sources are never mixed: keys in code, then the settings file's, then the environment's
        var inCode = new Dictionary<SigningKeyRole, List<object>>
        {
            [SigningKeyRole.Live] = FromEnv(options.Key).Concat((options.LiveSigningKeys ?? []).Where(k => k is not null)).ToList(),
            [SigningKeyRole.Backup] = FromEnv(options.BackupKey).Concat((options.BackupSigningKeys ?? []).Where(k => k is not null)).ToList(),
            [SigningKeyRole.Test] = FromEnv(options.TestKey).Concat((options.TestSigningKeys ?? []).Where(k => k is not null)).ToList(),
        };
        if (inCode.Values.Sum(l => l.Count) > 0)
        {
            slots = inCode;
            keysFrom = "code";
        }
        else if (rules.Keys is not null && rules.Keys.Values.Sum(l => l.Count) > 0)
        {
            foreach (var role in rules.Keys.Keys)
            {
                slots[role] = rules.Keys[role].Select(s => (object)s).ToList();
            }
            keysFrom = "the settings file";
        }
        else
        {
            var env = EnvFor(options);
            slots[SigningKeyRole.Live] = FromEnv(env("CLIKGATE_SIGNING_KEY"));
            slots[SigningKeyRole.Backup] = FromEnv(env("CLIKGATE_SIGNING_BACKUP_KEY"));
            slots[SigningKeyRole.Test] = FromEnv(env("CLIKGATE_SIGNING_TEST_KEY"));
            keysFrom = "the environment";
        }
        return slots.Values.Sum(l => l.Count) == 0 ? null : new Loaded(slots, keysFrom, rules, name);
    }

    private static string SlotName(SigningKeyRole slot) => slot switch
    {
        SigningKeyRole.Live => "key",
        SigningKeyRole.Backup => "backup_key",
        _ => "test_key",
    };

    private static SigningKeyRole[] SlotRoles(SigningKeyRole slot) => slot == SigningKeyRole.Live ? [SigningKeyRole.Live, SigningKeyRole.Backup] : [slot];

    private static ISigningKey? LocalKey(object input, SigningKeyRole slot)
    {
        if (input is ISigningKey own)
        {
            if (!SlotRoles(slot).Contains(own.PublicKey.Role))
            {
                throw new SigningConfigurationException("signing_key_wrong_slot", "signing." + SlotName(slot) + " holds a " + own.PublicKey.Role.Wire() + " key. It takes " + string.Join(" or ", SlotRoles(slot).Select(r => r.Wire())) + " keys");
            }
            return own;
        }
        var text = (string)input;
        if (Vault.IsMatch(text))
        {
            return null;
        }
        SigningSecretKey secret;
        try
        {
            secret = Signing.SigningKeys.ParseSecretKey(text);
        }
        catch (KeyException e)
        {
            // The key's own text never reaches the message
            throw new SigningConfigurationException("signing_key_invalid", "signing." + SlotName(slot) + ": " + e.Message);
        }
        if (!SlotRoles(slot).Contains(secret.Role))
        {
            throw new SigningConfigurationException("signing_key_wrong_slot", "signing." + SlotName(slot) + " holds a " + secret.Role.Wire() + " key. It takes " + string.Join(" or ", SlotRoles(slot).Select(r => r.Wire())) + " keys");
        }
        if (!Signing.SigningKeys.Available(secret.Algorithm))
        {
            throw new SigningConfigurationException("signing_unavailable", "signing." + SlotName(slot) + ": " + (secret.Algorithm == KeyAlgorithm.Ed25519 ? SigningCrypto.Ed25519Missing : "this platform has no ECDSA P-256"));
        }
        try
        {
            return Signing.SigningKeys.LocalSigningKey(secret);
        }
        catch (InvalidOperationException e)
        {
            throw new SigningConfigurationException("signing_unavailable", "signing." + SlotName(slot) + ": " + e.Message);
        }
    }

    private static List<AddressRange>? Ranges(SigningOptions options)
    {
        var given = options.AllowedIps?.ToList() ?? FromEnv(EnvFor(options)("CLIKGATE_SIGNING_ALLOWED_IPS")).Select(o => (string)o).ToList();
        if (given.Count == 0)
        {
            return null;
        }
        return given.Select(item => RouteChecks.ReadAddressRange(item)
            ?? throw new SigningConfigurationException("signing_allowed_ips_invalid", "signing.allowed_ips: \"" + item + "\" isn't an address or a range such as 203.0.113.0/24")).ToList();
    }

    private static string? ReadRequestKey(SigningOptions options)
    {
        var key = options.RequestKey ?? EnvFor(options)("CLIKGATE_SIGNING_REQUEST_KEY");
        if (string.IsNullOrEmpty(key))
        {
            return null;
        }
        if (!RequestKeyPattern.IsMatch(key!))
        {
            throw new SigningConfigurationException("signing_request_key_invalid", "signing.request_key must be the request key from Settings › Signing (it starts with \"cgrk\" and an underscore)");
        }
        return key;
    }

    /// <summary>How many proxies of the organisation's own stand in front of the route: the option, else <c>CLIKGATE_SIGNING_TRUSTED_PROXIES</c>.</summary>
    private static int ReadTrustedProxies(SigningOptions options)
    {
        if (options.TrustedProxies is int given)
        {
            return given is >= 0 and <= 9 ? given : 0;
        }
        var text = EnvFor(options)("CLIKGATE_SIGNING_TRUSTED_PROXIES") ?? string.Empty;
        return text.Length == 1 && text[0] >= '0' && text[0] <= '9' ? text[0] - '0' : 0;
    }

    private static void ApprovalReady(SigningRules rules, SigningOptions options)
    {
        if (rules.Mode == "approval" && options.Approve is null && !rules.HasApprovalChannel)
        {
            throw new SigningConfigurationException("signing_approval_not_set_up", "Approval mode needs a way to ask your people: signing.approve in code, or \"approval.webhook\" or \"approval.links\" in the signing settings");
        }
    }

    /// <summary>
    /// Makes the signer from the options, the settings file and the environment; null when signing is off (no keys, or
    /// <c>Enabled = false</c>). Throws <see cref="SigningConfigurationException"/> for a set-up that can't work. Keys come
    /// from one place only: the options, the settings file's <c>keys</c>, or the environment.
    /// </summary>
    public static async Task<Signer?> CreateAsync(SigningOptions given, CancellationToken cancellationToken = default)
    {
        var options = given.Copy();
        if (!options.Enabled)
        {
            return null;
        }
        var loaded = Load(options);
        if (loaded is null)
        {
            return null;
        }
        var allowed = Ranges(options);
        var requestKey = ReadRequestKey(options);
        ApprovalReady(loaded.Rules, options);
        var slots = new Dictionary<SigningKeyRole, List<ISigningKey>>();
        VaultResolver? resolver = null;
        foreach (var role in new[] { SigningKeyRole.Live, SigningKeyRole.Backup, SigningKeyRole.Test })
        {
            var keys = new List<ISigningKey>();
            foreach (var input in loaded.Slots.TryGetValue(role, out var inputs) ? inputs : [])
            {
                var key = LocalKey(input, role);
                if (key is null)
                {
                    resolver ??= options.Vault ?? Vaults.Resolver(options.Fetch ?? HttpClientFetch.Default, EnvFor(options), options.Now, options.ReadFile);
                    try
                    {
                        key = await resolver((string)input, role, cancellationToken).ConfigureAwait(false);
                    }
                    catch (SigningConfigurationException)
                    {
                        throw;
                    }
                    catch (Exception e)
                    {
                        throw new SigningConfigurationException("signing_vault_unavailable", "signing." + SlotName(role) + ": the key vault key can't be used: " + e.Message);
                    }
                }
                if (keys.Any(k => k.PublicKey.KeyId == key.PublicKey.KeyId))
                {
                    continue;
                }
                // A listed key is listed with its role: a key listed as a test key can't be loaded as a live one
                if (loaded.Rules.PublicKeys.Count > 0 && !loaded.Rules.PublicKeys.Any(p => p.KeyId == key.PublicKey.KeyId && p.Role == key.PublicKey.Role))
                {
                    throw new SigningConfigurationException("signing_key_not_listed", "signing." + SlotName(role) + ": key " + key.PublicKey.KeyId + " isn't one of \"public_keys\" in the signing settings as a " + key.PublicKey.Role.Wire() + " key");
                }
                keys.Add(key);
            }
            slots[role] = keys;
        }
        return new Signer(slots, loaded.Rules, loaded.KeysFrom, loaded.RulesName, options, allowed, requestKey, ReadTrustedProxies(options));
    }
}
