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
public sealed class SigningConfigurationException(string code, string message) : ConfigurationException(message, code);

/// <summary>The signer couldn't make a signature (its key vault is down). Not an answer: Clikgate offers the request again.</summary>
public sealed class SigningUnavailableException(string message) : Exception(message);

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

/// <summary>Which keys are loaded, where they came from and which rules apply. Never a key.</summary>
public sealed record SigningStatus(IReadOnlyList<SigningKeyStatus> Keys, string KeysFrom, string Mode, string Rules, string RulesDigest);

/// <summary>
/// How message signing is set up (<c>ClikgateOptions.Signing</c>). Nothing is needed when <c>CLIKGATE_SIGNING_KEY</c>
/// (and the backup and test keys) are set: signing turns on by itself. Keys given here win, and then no key variable is
/// read. <see cref="ToString"/> never shows a key, and the key properties are left out of JSON.
/// </summary>
public sealed class SigningOptions
{
    /// <summary>The main key (<c>cgsk_live_…</c>) or a key vault reference; several separated by commas during a key change. Default: <c>CLIKGATE_SIGNING_KEY</c>.</summary>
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

    /// <summary>For the signing route: how many proxies of your own stand in front (<c>X-Forwarded-For</c>).</summary>
    public int TrustedProxies { get; set; }

    /// <summary>Advanced (tests): where environment variables are read. Default: <see cref="Environment.GetEnvironmentVariable(string)"/>.</summary>
    public Func<string, string?>? Env { get; set; }

    /// <summary>Advanced: where the signer logs. Default: the client's logger.</summary>
    public ISigningLogger? Logger { get; set; }

    /// <summary>Advanced (tests): the clock, in milliseconds since 1970.</summary>
    public Func<long>? Now { get; set; }

    /// <summary>Advanced (tests): how the settings file and token files are read.</summary>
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

    private static readonly Regex Vault = new("^(gcp-kms|aws-kms|azure-kv)://", RegexOptions.CultureInvariant);
    private static readonly Regex RequestKeyPattern = new("^cgrk_[a-z2-7]{52}\\z", RegexOptions.CultureInvariant);
    private static readonly char[] EnvSeparators = [' ', ',', '\t', '\n', '\r', '\u000b', '\f', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff'];

    private readonly Dictionary<SigningKeyRole, List<ISigningKey>> _slots;
    private readonly string _keysFrom;
    private readonly string _rulesName;
    private readonly SigningOptions _options;
    private readonly HashSet<string> _revoked = new(StringComparer.Ordinal);
    private readonly Queue<long> _recent = new();
    private readonly object _lock = new();

    private Signer(Dictionary<SigningKeyRole, List<ISigningKey>> slots, SigningRules rules, string keysFrom, string rulesName, SigningOptions options, List<AddressRange>? allowed)
    {
        _slots = slots;
        Rules = rules;
        _keysFrom = keysFrom;
        _rulesName = rulesName;
        _options = options;
        AllowedRanges = allowed;
    }

    /// <summary>The settings in use.</summary>
    public SigningRules Rules { get; }

    internal List<AddressRange>? AllowedRanges { get; }

    internal int TrustedProxies => _options.TrustedProxies;

    private void Log(string level, string code, string message) => _options.Logger?.Log(level, code, message);

    private Func<string, string?> EnvOf => _options.Env ?? Environment.GetEnvironmentVariable;

    /// <summary>Seconds since 1970, from the signer's clock.</summary>
    public long NowSeconds()
    {
        var millis = _options.Now?.Invoke() ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        return (long)Math.Floor(millis / 1000.0);
    }

    /// <summary>The request key of the signing route, or null.</summary>
    public string? RequestKey
    {
        get
        {
            var key = _options.RequestKey ?? EnvOf("CLIKGATE_SIGNING_REQUEST_KEY");
            return string.IsNullOrEmpty(key) ? null : key;
        }
    }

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
        Rules.Source);

    private string Part(SigningKeyRole role, string name) =>
        _slots[role].Count == 0 ? "no " + name + " key" : string.Join(", ", _slots[role].Select(k => name + " key " + k.PublicKey.KeyId + " (" + k.Source + ")"));

    /// <summary>The start-up line: signing is on, which keys (by key ID) and rules; <paramref name="transport"/> says how requests arrive.</summary>
    public string StartupLine(string? transport)
    {
        var line = "Clikgate signing is on: " + Part(SigningKeyRole.Live, "live") + ", " + Part(SigningKeyRole.Backup, "backup") + ", " + Part(SigningKeyRole.Test, "test")
            + "; keys from " + _keysFrom + "; rules " + _rulesName + "; mode " + Rules.Mode;
        return transport is null ? line : line + "; " + transport;
    }

    /// <summary>Logs the start-up line once (and, in automatic mode, its warning).</summary>
    public void Announce(string? transport)
    {
        Log("info", "signing_on", StartupLine(transport));
        if (Rules.Mode == "automatic")
        {
            Log("warn", "signing_automatic_mode", AutomaticWarning);
        }
    }

    private Dictionary<string, object?> Info() => new(StringComparer.Ordinal)
    {
        ["core"] = CoreVersion,
        ["sdk"] = _options.Sdk ?? "clikgate-signing/" + CoreVersion,
        ["mode"] = Rules.Mode,
        ["rules"] = Rules.Source,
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
        Log("debug", "signing_decision", "Clikgate signing: request " + record.RequestId + " " + record.Status);
        try
        {
            _options.OnDecision?.Invoke(record);
        }
        catch (Exception)
        {
            Log("error", "signing_on_decision_failed", "Clikgate signing: the OnDecision callback threw");
        }
    }

    private bool PublisherAllowed(SigningRequest request)
    {
        var publisher = request.Publisher;
        if (publisher.Type == "api_key")
        {
            return Rules.Roles is null || Rules.Roles.Contains("api_key");
        }
        if (Rules.Roles is not null && !Rules.Roles.Contains(publisher.Role ?? string.Empty))
        {
            return false;
        }
        if (Rules.EmailDomains is not null)
        {
            var email = (publisher.Email ?? string.Empty).ToLowerInvariant();
            return Rules.EmailDomains.Contains(email.Substring(email.LastIndexOf('@') + 1));
        }
        return true;
    }

    private bool WithinLimit(long now)
    {
        var limit = Rules.RequestsPerHour;
        if (limit == 0)
        {
            return true;
        }
        lock (_lock)
        {
            while (_recent.Count > 0 && _recent.Peek() <= now - 3600)
            {
                _recent.Dequeue();
            }
            if (_recent.Count >= limit)
            {
                return false;
            }
            _recent.Enqueue(now);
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
    public async Task<SigningResponse> HandleAsync(object? value, CancellationToken cancellationToken = default)
    {
        var read = SigningRequest.Read(value);
        if (read.Request is null)
        {
            var refused = Refused(read.Id, [read.Reason ?? Reason.InvalidRequest()]);
            Record(null, refused);
            return refused;
        }
        var response = await DecideAsync(read.Request, cancellationToken).ConfigureAwait(false);
        Record(read.Request, response);
        return response;
    }

    private async Task<SigningResponse> DecideAsync(SigningRequest request, CancellationToken ct)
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
        if (enforce && request.Purpose != "setup_check" && !PublisherAllowed(request))
        {
            return Refused(request.Id, [Reason.PublisherNotAllowed()]);
        }
        if (!WithinLimit(now))
        {
            return Refused(request.Id, [Reason.RateLimited()]);
        }
        var found = new List<Reason>();
        var purpose = request.Purpose == "setup_check" ? "setup-check" : "inapp-message";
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
        else
        {
            for (var index = 0; index < request.Documents.Count; index++)
            {
                var text = request.Documents[index];
                var document = Documents.ReadMessage(text);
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
                else
                {
                    found.AddRange(MessageChecks.Check(d, Rules, index, enforce));
                }
            }
        }
        if (found.Count > 0)
        {
            return Refused(request.Id, found);
        }
        var keys = SigningKeys(request.Mode);
        if (keys.Count == 0)
        {
            var wasRevoked = request.Mode == "live" && _slots[SigningKeyRole.Live].Any(k => IsRevoked(k.PublicKey.KeyId));
            return Refused(request.Id, [wasRevoked ? Reason.SigningKeyRevoked() : Reason.NoKeyForMode(request.Mode)]);
        }
        if (Rules.Mode == "approval" && request.Purpose != "setup_check" && (request.Mode == "live" || Rules.ApprovalTestMessages))
        {
            Approval.Outcome outcome;
            try
            {
                var context = new Approval.Context(request, Documents.DocumentsDigest(request.Documents), keys, now, Rules, _options.Approve, EnvOf, FetchOf, (code, message) => Log("warn", code, "Clikgate signing: " + message));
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
        try
        {
            foreach (var text in request.Documents)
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
        return new SigningResponse(new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["protocol"] = 1L,
            ["id"] = request.Id,
            ["status"] = "signed",
            ["signatures"] = signatures,
            ["signer"] = Info(),
        });
    }

    private SigningUnavailableException Unavailable(SigningRequest request, Exception e)
    {
        // The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is tried again
        Log("error", "signing_failed", "Clikgate signing: request " + request.Id + " could not be signed: " + e.Message);
        return new SigningUnavailableException(e.Message);
    }

    internal IHttpFetch FetchOf => _options.Fetch ?? HttpClientFetch.Default;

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

    private static List<object> FromEnv(string? value) => (value ?? string.Empty).Split(EnvSeparators).Where(s => s.Length > 0).Select(s => (object)s).ToList();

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
            string text;
            try
            {
                text = options.ReadFile is not null ? options.ReadFile(path!) : File.ReadAllText(path!);
            }
            catch (Exception)
            {
                throw new SigningConfigurationException("signing_rules_invalid", "The signing settings file can't be read: " + path);
            }
            return (SigningRules.Parse(text), path!);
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
        var inCode = options.Key is not null || options.BackupKey is not null || options.TestKey is not null
            || options.LiveSigningKeys is not null || options.BackupSigningKeys is not null || options.TestSigningKeys is not null;
        if (inCode)
        {
            slots[SigningKeyRole.Live] = FromEnv(options.Key).Concat(options.LiveSigningKeys ?? []).ToList();
            slots[SigningKeyRole.Backup] = FromEnv(options.BackupKey).Concat(options.BackupSigningKeys ?? []).ToList();
            slots[SigningKeyRole.Test] = FromEnv(options.TestKey).Concat(options.TestSigningKeys ?? []).ToList();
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
            secret = Signing.SigningKeys.ParseSecretKey(Js.Trim(text));
        }
        catch (KeyException e)
        {
            // The key's own text never reaches the message
            throw new SigningConfigurationException("signing_key_invalid", "signing." + SlotName(slot) + ": " + e.Message);
        }
        if (!SlotRoles(slot).Contains(secret.Role))
        {
            throw new SigningConfigurationException("signing_key_wrong_slot", "signing." + SlotName(slot) + " holds a " + secret.Role.Wire() + " key (cgsk_" + secret.Role.Wire() + "_). It takes " + string.Join(" or ", SlotRoles(slot).Select(r => "cgsk_" + r.Wire() + "_")) + " keys");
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

    private static void CheckRequestKey(SigningOptions options)
    {
        var key = options.RequestKey ?? EnvFor(options)("CLIKGATE_SIGNING_REQUEST_KEY");
        if (!string.IsNullOrEmpty(key) && !RequestKeyPattern.IsMatch(key!))
        {
            throw new SigningConfigurationException("signing_request_key_invalid", "signing.request_key must be the request key from Settings › Signing (it starts with cgrk_)");
        }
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
        CheckRequestKey(options);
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
                if (loaded.Rules.PublicKeys.Count > 0 && loaded.Rules.PublicKeys.All(p => p.KeyId != key.PublicKey.KeyId))
                {
                    throw new SigningConfigurationException("signing_key_not_listed", "signing." + SlotName(role) + ": key " + key.PublicKey.KeyId + " isn't one of \"public_keys\" in the signing settings");
                }
                keys.Add(key);
            }
            slots[role] = keys;
        }
        return new Signer(slots, loaded.Rules, loaded.KeysFrom, loaded.RulesName, options, allowed);
    }
}
