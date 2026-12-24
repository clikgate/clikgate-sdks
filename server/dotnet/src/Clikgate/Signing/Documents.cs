using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>Why a document can't be read: <c>not_canonical</c>, <c>unsupported_document</c> or <c>invalid_document</c>.</summary>
public sealed record DocumentProblem(string Code, string? Path, string? Detail)
{
    /// <summary><c>{"code", "path"?, "detail"?}</c>.</summary>
    public Dictionary<string, object?> ToMap()
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal) { ["code"] = Code };
        if (Path is not null)
        {
            output["path"] = Path;
        }
        if (Detail is not null)
        {
            output["detail"] = Detail;
        }
        return output;
    }
}

/// <summary>A document that was read, or why not.</summary>
public sealed class DocumentRead<T>
    where T : class
{
    internal DocumentRead(T? document, DocumentProblem? problem)
    {
        Document = document;
        Problem = problem;
    }

    /// <summary>True when the document was read.</summary>
    public bool Ok => Problem is null;

    /// <summary>The document, when it was read.</summary>
    public T? Document { get; }

    /// <summary>Why not.</summary>
    public DocumentProblem? Problem { get; }
}

/// <summary>A platform and identifier a message is for.</summary>
public sealed record AppRef(string Id, string Platform, string Identifier);

/// <summary>A message as it is signed: who it is for, which version, when it may show, and the whole message.</summary>
public sealed class MessageDocument
{
    internal MessageDocument(Dictionary<string, object?> raw)
    {
        Raw = raw;
    }

    internal Dictionary<string, object?> Raw { get; }

    /// <summary>The organisation's ID.</summary>
    public string Org => (string)Raw["org"]!;

    /// <summary><c>live</c> or <c>test</c>.</summary>
    public string Mode => (string)Raw["mode"]!;

    /// <summary>True when the document is for every app of the organisation.</summary>
    public bool AllApps => Raw["apps"] is string;

    /// <summary>The apps (empty for every app).</summary>
    public IReadOnlyList<AppRef> Apps => AllApps
        ? []
        : Js.Arr(Raw["apps"]).Select(item => Js.Obj(item)).Select(a => new AppRef((string)a["id"]!, (string)a["platform"]!, (string)a["identifier"]!)).ToList();

    /// <summary>The message ID.</summary>
    public string MessageId => (string)Raw["message_id"]!;

    /// <summary>The version.</summary>
    public long Version => Js.Whole(Raw["version"]);

    /// <summary>The A/B variant, or null.</summary>
    public string? Variant => Raw["variant"] as string;

    /// <summary>True for a preview of a draft on one paired phone.</summary>
    public bool Preview => Raw["preview"] is not false;

    /// <summary>For a preview, the preview ID of the one phone it is for; null for a published message.</summary>
    public string? PreviewDevice => Raw["preview"] is Dictionary<string, object?> preview ? preview["device"] as string : null;

    /// <summary>Unix seconds, or null.</summary>
    public long? NotBefore => Raw["not_before"] is null ? null : Js.Whole(Raw["not_before"]);

    /// <summary>Unix seconds, or null for no end.</summary>
    public long? NotAfter => Raw["not_after"] is null ? null : Js.Whole(Raw["not_after"]);

    /// <summary>Everything the app draws and does, as read.</summary>
    public Dictionary<string, object?> Message => Js.Obj(Raw["message"]);
}

/// <summary>A revocation notice: exactly <c>issued_at</c>, <c>org</c>, <c>revoked_kid</c>, <c>type</c>, <c>v</c>.</summary>
public sealed class RevocationNotice
{
    internal RevocationNotice(Dictionary<string, object?> raw)
    {
        Org = (string)raw["org"]!;
        RevokedKid = (string)raw["revoked_kid"]!;
        IssuedAt = Js.Whole(raw["issued_at"]);
    }

    /// <summary>The organisation.</summary>
    public string Org { get; }

    /// <summary>The revoked key's ID.</summary>
    public string RevokedKid { get; }

    /// <summary>Unix seconds.</summary>
    public long IssuedAt { get; }
}

/// <summary>A "Check my setup" document: exactly <c>mode</c>, <c>nonce</c>, <c>org</c>, <c>type</c>, <c>v</c>.</summary>
public sealed class SetupCheck
{
    internal SetupCheck(Dictionary<string, object?> raw)
    {
        Org = (string)raw["org"]!;
        Mode = (string)raw["mode"]!;
        Nonce = (string)raw["nonce"]!;
    }

    /// <summary>The organisation.</summary>
    public string Org { get; }

    /// <summary><c>live</c> or <c>test</c>.</summary>
    public string Mode { get; }

    /// <summary>The nonce.</summary>
    public string Nonce { get; }
}

/// <summary>The most messages and pop-ups an organisation's settings allow.</summary>
public sealed record DeliveryLimits(long PerDay, long PerWeek, long OverlaysPerSession)
{
    /// <summary><c>{"per_day", "per_week", "overlays_per_session"}</c>.</summary>
    public Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
    {
        ["per_day"] = PerDay,
        ["per_week"] = PerWeek,
        ["overlays_per_session"] = OverlaysPerSession,
    };
}

/// <summary>
/// The delivery settings of an organisation as they are signed: how often messages may show, where they stay quiet and
/// which web domains they may open. One document serves every app of a mode.
/// </summary>
public sealed class SettingsDocument
{
    internal SettingsDocument(Dictionary<string, object?> raw)
    {
        var settings = Js.Obj(raw["settings"]);
        var limits = Js.Obj(settings["limits"]);
        var quiet = Js.Obj(settings["quiet"]);
        Org = (string)raw["org"]!;
        Mode = (string)raw["mode"]!;
        Version = Js.Whole(raw["version"]);
        NotAfter = Js.Whole(raw["not_after"]);
        Limits = new DeliveryLimits(Js.Whole(limits["per_day"]), Js.Whole(limits["per_week"]), Js.Whole(limits["overlays_per_session"]));
        QuietDefaults = quiet["defaults"] is true;
        QuietScreens = Js.Arr(quiet["screens"]).Select(item => (string)item!).ToList();
        QuietWords = Js.Arr(quiet["words"]).Select(item => (string)item!).ToList();
        WebDomains = settings["web_domains"] is null ? null : Js.Arr(settings["web_domains"]).Select(item => (string)item!).ToList();
    }

    /// <summary>The organisation.</summary>
    public string Org { get; }

    /// <summary><c>live</c> or <c>test</c>.</summary>
    public string Mode { get; }

    /// <summary>The version. It goes up by one with every change of the settings.</summary>
    public long Version { get; }

    /// <summary>Unix seconds. Signed settings always end.</summary>
    public long NotAfter { get; }

    /// <summary>The limits.</summary>
    public DeliveryLimits Limits { get; }

    /// <summary>Whether the quiet words built into the SDK apply.</summary>
    public bool QuietDefaults { get; }

    /// <summary>The screens that stay quiet.</summary>
    public IReadOnlyList<string> QuietScreens { get; }

    /// <summary>Words on top of the built-in ones.</summary>
    public IReadOnlyList<string> QuietWords { get; }

    /// <summary>The hosts web pages may be on, or null when the settings give no list.</summary>
    public IReadOnlyList<string>? WebDomains { get; }
}

/// <summary>
/// A withdrawal notice: exactly <c>issued_at</c>, <c>message_id</c>, <c>mode</c>, <c>org</c>, <c>through_version</c>,
/// <c>type</c>, <c>v</c>.
/// </summary>
public sealed class WithdrawalNotice
{
    internal WithdrawalNotice(Dictionary<string, object?> raw)
    {
        Org = (string)raw["org"]!;
        Mode = (string)raw["mode"]!;
        MessageId = (string)raw["message_id"]!;
        ThroughVersion = Js.Whole(raw["through_version"]);
        IssuedAt = Js.Whole(raw["issued_at"]);
    }

    /// <summary>The organisation.</summary>
    public string Org { get; }

    /// <summary><c>live</c> or <c>test</c>.</summary>
    public string Mode { get; }

    /// <summary>The message that is withdrawn.</summary>
    public string MessageId { get; }

    /// <summary>Every version of the message up to this one is withdrawn.</summary>
    public long ThroughVersion { get; }

    /// <summary>Unix seconds.</summary>
    public long IssuedAt { get; }
}

/// <summary>The documents that get signed, read from canonical text.</summary>
public static class Documents
{
    /// <summary>The most apps a message names.</summary>
    public const int MaxApps = 50;

    /// <summary>9999-12-31T23:59:59Z.</summary>
    public const long MaxTime = 253_402_300_799L;

    /// <summary>The largest version.</summary>
    public const long MaxVersion = 2_147_483_647L;

    /// <summary>The highest version of signed settings and of a withdrawal: an app remembers one above it.</summary>
    public const long MaxSignedVersion = MaxVersion - 1;

    /// <summary>The most messages a day signed settings allow.</summary>
    public const int MaxPerDay = 50;

    /// <summary>The most messages a week signed settings allow.</summary>
    public const int MaxPerWeek = 200;

    /// <summary>The most pop-ups in one session signed settings allow.</summary>
    public const int MaxOverlaysPerSession = 5;

    /// <summary>The most quiet screens.</summary>
    public const int MaxQuietScreens = 200;

    /// <summary>The longest quiet screen name, in code points.</summary>
    public const int MaxQuietScreenLength = 100;

    /// <summary>The most quiet words.</summary>
    public const int MaxQuietWords = 50;

    /// <summary>The longest quiet word, in code points.</summary>
    public const int MaxQuietWordLength = 40;

    /// <summary>The most web domains.</summary>
    public const int MaxWebDomains = 200;

    internal static readonly Regex Id = new("^[A-Za-z0-9_-]{1,64}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Identifier = new("^[A-Za-z0-9._-]{1,255}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex VariantPattern = new("^[a-z0-9_]{1,20}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex KeyIdPattern = new("^[a-z2-7]{16}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex PreviewDevicePattern = new("^[A-Za-z0-9_-]{16,64}\\z", RegexOptions.CultureInvariant);

    /// <summary>How long a preview lasts after it is signed, in seconds. A signer sets a preview's end itself, when it signs.</summary>
    public const long PreviewSeconds = 1800;

    /// <summary>What a signer allows for clocks that differ, in seconds, when it holds a window to its limits.</summary>
    public const long ClockSeconds = 300;

    private static readonly Regex NoncePattern = new("^[A-Za-z0-9_-]{16,64}\\z", RegexOptions.CultureInvariant);
    private static readonly string[] MessageKeys = ["apps", "message", "message_id", "mode", "not_after", "not_before", "org", "preview", "type", "v", "variant", "version"];
    private static readonly string[] RevocationKeys = ["issued_at", "org", "revoked_kid", "type", "v"];
    private static readonly string[] SetupCheckKeys = ["mode", "nonce", "org", "type", "v"];
    private static readonly string[] SettingsKeys = ["mode", "not_after", "org", "settings", "type", "v", "version"];
    private static readonly string[] SettingsParts = ["limits", "quiet", "web_domains"];
    private static readonly string[] LimitKeys = ["overlays_per_session", "per_day", "per_week"];
    private static readonly string[] QuietKeys = ["defaults", "screens", "words"];
    private static readonly string[] WithdrawalKeys = ["issued_at", "message_id", "mode", "org", "through_version", "type", "v"];
    private static readonly string[] AppKeys = ["id", "identifier", "platform"];

    private static DocumentRead<T> Bad<T>(string path)
        where T : class => new(null, new DocumentProblem("invalid_document", path, null));

    private static bool HasExactly(Dictionary<string, object?> map, string[] keys) => map.Count == keys.Length && keys.All(map.ContainsKey);

    internal static bool Matches(Regex pattern, object? value) => value is string s && pattern.IsMatch(s);

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    private static DocumentRead<Dictionary<string, object?>> ParseText(string text)
    {
        object? value;
        try
        {
            value = CanonicalJson.Read(text);
        }
        catch (CanonicalException e)
        {
            return new DocumentRead<Dictionary<string, object?>>(null, new DocumentProblem("not_canonical", null, e.Code));
        }
        return Js.IsObject(value) ? new DocumentRead<Dictionary<string, object?>>(Js.Obj(value), null) : Bad<Dictionary<string, object?>>(string.Empty);
    }

    private static DocumentProblem? Header(Dictionary<string, object?> map, string type)
    {
        var version = Js.Same(Get(map, "v"), 1L);
        if (!version || !Equals(Get(map, "type"), type))
        {
            return new DocumentProblem("unsupported_document", !version ? "/v" : "/type", null);
        }
        return null;
    }

    /// <summary>The type a canonical document says it is, or null.</summary>
    public static string? DocumentType(string text)
    {
        var parsed = ParseText(text);
        return parsed.Ok ? Get(parsed.Document!, "type") as string : null;
    }

    /// <summary>Reads a message document from its canonical text, in its signed form (what an app reads).</summary>
    public static DocumentRead<MessageDocument> ReadMessage(string text) => ReadMessage(text, false);

    /// <summary>
    /// Reads a message document from its canonical text. With <paramref name="request"/>, the form a signer is asked to
    /// sign: a preview then has no end yet, since the signer writes it when it signs.
    /// </summary>
    public static DocumentRead<MessageDocument> ReadMessage(string text, bool request)
    {
        var parsed = ParseText(text);
        if (!parsed.Ok)
        {
            return new DocumentRead<MessageDocument>(null, parsed.Problem);
        }
        var d = parsed.Document!;
        var unsupported = Header(d, "inapp_message");
        if (unsupported is not null)
        {
            return new DocumentRead<MessageDocument>(null, unsupported);
        }
        if (!HasExactly(d, MessageKeys))
        {
            return Bad<MessageDocument>(string.Empty);
        }
        if (!Matches(Id, d["org"]))
        {
            return Bad<MessageDocument>("/org");
        }
        if (!Equals(d["mode"], "live") && !Equals(d["mode"], "test"))
        {
            return Bad<MessageDocument>("/mode");
        }
        var apps = d["apps"];
        if (!Equals(apps, "all"))
        {
            if (!Js.IsArray(apps) || Js.Arr(apps).Count < 1 || Js.Arr(apps).Count > MaxApps)
            {
                return Bad<MessageDocument>("/apps");
            }
            var list = Js.Arr(apps);
            for (var i = 0; i < list.Count; i++)
            {
                var index = i.ToString(CultureInfo.InvariantCulture);
                if (!Js.IsObject(list[i]) || !HasExactly(Js.Obj(list[i]), AppKeys))
                {
                    return Bad<MessageDocument>("/apps/" + index);
                }
                var a = Js.Obj(list[i]);
                if (!Matches(Id, a["id"]))
                {
                    return Bad<MessageDocument>("/apps/" + index + "/id");
                }
                if (!Equals(a["platform"], "android") && !Equals(a["platform"], "ios"))
                {
                    return Bad<MessageDocument>("/apps/" + index + "/platform");
                }
                if (!Matches(Identifier, a["identifier"]))
                {
                    return Bad<MessageDocument>("/apps/" + index + "/identifier");
                }
            }
        }
        if (!Matches(Id, d["message_id"]))
        {
            return Bad<MessageDocument>("/message_id");
        }
        if (!Js.IsInteger(d["version"], 1, MaxVersion))
        {
            return Bad<MessageDocument>("/version");
        }
        if (d["variant"] is not null && !Matches(VariantPattern, d["variant"]))
        {
            return Bad<MessageDocument>("/variant");
        }
        // false, or the one phone a preview is for
        if (d["preview"] is not false)
        {
            if (!Js.IsObject(d["preview"]) || !HasExactly(Js.Obj(d["preview"]), ["device"]))
            {
                return Bad<MessageDocument>("/preview");
            }
            if (!Matches(PreviewDevicePattern, Js.Obj(d["preview"])["device"]))
            {
                return Bad<MessageDocument>("/preview/device");
            }
        }
        var notBefore = d["not_before"];
        var notAfter = d["not_after"];
        if (notBefore is not null && !Js.IsInteger(notBefore, 0, MaxTime))
        {
            return Bad<MessageDocument>("/not_before");
        }
        if (notAfter is not null && !Js.IsInteger(notAfter, 0, MaxTime))
        {
            return Bad<MessageDocument>("/not_after");
        }
        if (notBefore is not null && notAfter is not null && Js.Number(notBefore) >= Js.Number(notAfter))
        {
            return Bad<MessageDocument>("/not_after");
        }
        // A preview is shown at once and always ends: it has no start, and it has an end
        if (d["preview"] is not false && notBefore is not null)
        {
            return Bad<MessageDocument>("/not_before");
        }
        if (d["preview"] is not false && (notAfter is null) != request)
        {
            return Bad<MessageDocument>("/not_after");
        }
        if (!Js.IsObject(d["message"]))
        {
            return Bad<MessageDocument>("/message");
        }
        if (!Js.IsInteger(Get(Js.Obj(d["message"]), "schema_version"), 1, MaxVersion))
        {
            return Bad<MessageDocument>("/message/schema_version");
        }
        return new DocumentRead<MessageDocument>(new MessageDocument(d), null);
    }

    /// <summary>Reads a revocation notice from its canonical text.</summary>
    public static DocumentRead<RevocationNotice> ReadRevocation(string text)
    {
        var parsed = ParseText(text);
        if (!parsed.Ok)
        {
            return new DocumentRead<RevocationNotice>(null, parsed.Problem);
        }
        var d = parsed.Document!;
        var unsupported = Header(d, "revocation");
        if (unsupported is not null)
        {
            return new DocumentRead<RevocationNotice>(null, unsupported);
        }
        if (!HasExactly(d, RevocationKeys))
        {
            return Bad<RevocationNotice>(string.Empty);
        }
        if (!Matches(Id, d["org"]))
        {
            return Bad<RevocationNotice>("/org");
        }
        if (!Matches(KeyIdPattern, d["revoked_kid"]))
        {
            return Bad<RevocationNotice>("/revoked_kid");
        }
        if (!Js.IsInteger(d["issued_at"], 0, MaxTime))
        {
            return Bad<RevocationNotice>("/issued_at");
        }
        return new DocumentRead<RevocationNotice>(new RevocationNotice(d), null);
    }

    /// <summary>The canonical text of a revocation notice.</summary>
    public static string WriteRevocation(string org, string revokedKeyId, long issuedAt)
    {
        var text = CanonicalJson.Write(new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["v"] = 1L,
            ["type"] = "revocation",
            ["org"] = org,
            ["revoked_kid"] = revokedKeyId,
            ["issued_at"] = issuedAt,
        });
        if (!ReadRevocation(text).Ok)
        {
            throw new ArgumentException("not a valid revocation notice", nameof(org));
        }
        return text;
    }

    /// <summary>A text of 1 to <paramref name="most"/> code points with no control character (U+0000 to U+001F, U+007F).</summary>
    private static bool IsName(object? value, int most)
    {
        if (value is not string text || text.Length == 0 || text.Length > most * 2)
        {
            return false;
        }
        foreach (var c in text)
        {
            if (c <= '\u001f' || c == '\u007f')
            {
                return false;
            }
        }
        return Js.CodePoints(text) <= most;
    }

    private static bool HasCapital(string text) => text.Any(c => c is >= 'A' and <= 'Z');

    /// <summary>
    /// Reads a settings document from its canonical text: exactly the seven keys, the three limits inside their ranges,
    /// the quiet screens and words, and the web domains as plain hosts. The first part that is wrong is reported.
    /// </summary>
    public static DocumentRead<SettingsDocument> ReadSettings(string text)
    {
        var parsed = ParseText(text);
        if (!parsed.Ok)
        {
            return new DocumentRead<SettingsDocument>(null, parsed.Problem);
        }
        var d = parsed.Document!;
        var unsupported = Header(d, "inapp_settings");
        if (unsupported is not null)
        {
            return new DocumentRead<SettingsDocument>(null, unsupported);
        }
        if (!HasExactly(d, SettingsKeys))
        {
            return Bad<SettingsDocument>(string.Empty);
        }
        if (!Matches(Id, d["org"]))
        {
            return Bad<SettingsDocument>("/org");
        }
        if (!Equals(d["mode"], "live") && !Equals(d["mode"], "test"))
        {
            return Bad<SettingsDocument>("/mode");
        }
        if (!Js.IsInteger(d["version"], 1, MaxSignedVersion))
        {
            return Bad<SettingsDocument>("/version");
        }
        if (!Js.IsInteger(d["not_after"], 0, MaxTime))
        {
            return Bad<SettingsDocument>("/not_after");
        }
        if (!Js.IsObject(d["settings"]) || !HasExactly(Js.Obj(d["settings"]), SettingsParts))
        {
            return Bad<SettingsDocument>("/settings");
        }
        var settings = Js.Obj(d["settings"]);
        if (!Js.IsObject(settings["limits"]) || !HasExactly(Js.Obj(settings["limits"]), LimitKeys))
        {
            return Bad<SettingsDocument>("/settings/limits");
        }
        var limits = Js.Obj(settings["limits"]);
        if (!Js.IsInteger(limits["per_day"], 1, MaxPerDay))
        {
            return Bad<SettingsDocument>("/settings/limits/per_day");
        }
        if (!Js.IsInteger(limits["per_week"], 1, MaxPerWeek))
        {
            return Bad<SettingsDocument>("/settings/limits/per_week");
        }
        if (!Js.IsInteger(limits["overlays_per_session"], 1, MaxOverlaysPerSession))
        {
            return Bad<SettingsDocument>("/settings/limits/overlays_per_session");
        }
        if (!Js.IsObject(settings["quiet"]) || !HasExactly(Js.Obj(settings["quiet"]), QuietKeys))
        {
            return Bad<SettingsDocument>("/settings/quiet");
        }
        var quiet = Js.Obj(settings["quiet"]);
        if (quiet["defaults"] is not bool)
        {
            return Bad<SettingsDocument>("/settings/quiet/defaults");
        }
        if (!Js.IsArray(quiet["screens"]) || Js.Arr(quiet["screens"]).Count > MaxQuietScreens)
        {
            return Bad<SettingsDocument>("/settings/quiet/screens");
        }
        var screens = Js.Arr(quiet["screens"]);
        for (var i = 0; i < screens.Count; i++)
        {
            if (!IsName(screens[i], MaxQuietScreenLength))
            {
                return Bad<SettingsDocument>("/settings/quiet/screens/" + i.ToString(CultureInfo.InvariantCulture));
            }
        }
        if (!Js.IsArray(quiet["words"]) || Js.Arr(quiet["words"]).Count > MaxQuietWords)
        {
            return Bad<SettingsDocument>("/settings/quiet/words");
        }
        var words = Js.Arr(quiet["words"]);
        for (var i = 0; i < words.Count; i++)
        {
            if (!IsName(words[i], MaxQuietWordLength) || HasCapital((string)words[i]!))
            {
                return Bad<SettingsDocument>("/settings/quiet/words/" + i.ToString(CultureInfo.InvariantCulture));
            }
        }
        var domains = settings["web_domains"];
        if (domains is not null)
        {
            if (!Js.IsArray(domains) || Js.Arr(domains).Count > MaxWebDomains)
            {
                return Bad<SettingsDocument>("/settings/web_domains");
            }
            var hosts = Js.Arr(domains);
            for (var i = 0; i < hosts.Count; i++)
            {
                if (hosts[i] is not string host || !Addresses.IsHost(host))
                {
                    return Bad<SettingsDocument>("/settings/web_domains/" + i.ToString(CultureInfo.InvariantCulture));
                }
            }
        }
        return new DocumentRead<SettingsDocument>(new SettingsDocument(d), null);
    }

    /// <summary>Reads a withdrawal notice from its canonical text.</summary>
    public static DocumentRead<WithdrawalNotice> ReadWithdrawal(string text)
    {
        var parsed = ParseText(text);
        if (!parsed.Ok)
        {
            return new DocumentRead<WithdrawalNotice>(null, parsed.Problem);
        }
        var d = parsed.Document!;
        var unsupported = Header(d, "withdrawal");
        if (unsupported is not null)
        {
            return new DocumentRead<WithdrawalNotice>(null, unsupported);
        }
        if (!HasExactly(d, WithdrawalKeys))
        {
            return Bad<WithdrawalNotice>(string.Empty);
        }
        if (!Matches(Id, d["org"]))
        {
            return Bad<WithdrawalNotice>("/org");
        }
        if (!Equals(d["mode"], "live") && !Equals(d["mode"], "test"))
        {
            return Bad<WithdrawalNotice>("/mode");
        }
        if (!Matches(Id, d["message_id"]))
        {
            return Bad<WithdrawalNotice>("/message_id");
        }
        if (!Js.IsInteger(d["through_version"], 1, MaxSignedVersion))
        {
            return Bad<WithdrawalNotice>("/through_version");
        }
        if (!Js.IsInteger(d["issued_at"], 0, MaxTime))
        {
            return Bad<WithdrawalNotice>("/issued_at");
        }
        return new DocumentRead<WithdrawalNotice>(new WithdrawalNotice(d), null);
    }

    /// <summary>The canonical text of a withdrawal notice: every version of the message up to <paramref name="throughVersion"/> is withdrawn.</summary>
    public static string WriteWithdrawal(string org, string mode, string messageId, long throughVersion, long issuedAt)
    {
        var text = CanonicalJson.Write(new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["v"] = 1L,
            ["type"] = "withdrawal",
            ["org"] = org,
            ["mode"] = mode,
            ["message_id"] = messageId,
            ["through_version"] = throughVersion,
            ["issued_at"] = issuedAt,
        });
        if (!ReadWithdrawal(text).Ok)
        {
            throw new ArgumentException("not a valid withdrawal notice", nameof(org));
        }
        return text;
    }

    /// <summary>Reads a "Check my setup" document.</summary>
    public static DocumentRead<SetupCheck> ReadSetupCheck(string text)
    {
        var parsed = ParseText(text);
        if (!parsed.Ok)
        {
            return new DocumentRead<SetupCheck>(null, parsed.Problem);
        }
        var d = parsed.Document!;
        var unsupported = Header(d, "setup_check");
        if (unsupported is not null)
        {
            return new DocumentRead<SetupCheck>(null, unsupported);
        }
        if (!HasExactly(d, SetupCheckKeys))
        {
            return Bad<SetupCheck>(string.Empty);
        }
        if (!Matches(Id, d["org"]))
        {
            return Bad<SetupCheck>("/org");
        }
        if (!Equals(d["mode"], "live") && !Equals(d["mode"], "test"))
        {
            return Bad<SetupCheck>("/mode");
        }
        if (!Matches(NoncePattern, d["nonce"]))
        {
            return Bad<SetupCheck>("/nonce");
        }
        return new DocumentRead<SetupCheck>(new SetupCheck(d), null);
    }

    /// <summary>A preview as it is signed: the document a signer was asked for, with its end written in.</summary>
    public static string PreviewWithEnd(string text, long notAfter)
    {
        if (!Js.IsObject(CanonicalJson.Read(text)))
        {
            throw new ArgumentException("not a document", nameof(text));
        }
        var value = new Dictionary<string, object?>(Js.Obj(CanonicalJson.Read(text)), StringComparer.Ordinal) { ["not_after"] = notAfter };
        var signed = CanonicalJson.Write(value);
        if (!ReadMessage(signed).Ok)
        {
            throw new ArgumentException("not a valid preview", nameof(text));
        }
        return signed;
    }

    /// <summary>SHA-256 over the SHA-256 of each document, in order: what an approval names.</summary>
    public static string DocumentsDigest(IReadOnlyList<string> documents) =>
        SigningBytes.HexEncode(SigningBytes.Sha256(documents.Select(text => SigningBytes.Sha256(SigningBytes.Utf8(text))).ToArray()));

    /// <summary>One step of a JSON pointer (RFC 6901).</summary>
    internal static string Pointer(string path, object key) =>
        path + "/" + Convert.ToString(key, CultureInfo.InvariantCulture)!.Replace("~", "~0").Replace("/", "~1");
}
