using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>What the app is and what it trusts: known for certain, none of it from Clikgate.</summary>
public sealed class AppTrust(IReadOnlyList<SigningPublicKey> keys, string mode, string platform, string identifier)
{
    /// <summary>The keys built into the app.</summary>
    public IReadOnlyList<SigningPublicKey> Keys { get; } = keys.ToList();

    /// <summary><c>live</c> or <c>test</c>.</summary>
    public string Mode { get; } = mode;

    /// <summary><c>android</c> or <c>ios</c>.</summary>
    public string Platform { get; } = platform;

    /// <summary>The package name or bundle ID.</summary>
    public string Identifier { get; } = identifier;

    internal SigningPublicKey? Find(string? keyId) => Keys.FirstOrDefault(k => k.KeyId == keyId);
}

/// <summary>What a phone opens for a deep link: a <c>page</c> of the app (<see cref="Path"/>) or an <c>app_link</c> on its own scheme (<see cref="Address"/>).</summary>
public sealed record DeepLinkTarget(string Kind, string? Path, string? Address)
{
    internal Dictionary<string, object?> ToMap()
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal) { ["kind"] = Kind };
        if (Path is not null)
        {
            output["path"] = Path;
        }
        if (Address is not null)
        {
            output["address"] = Address;
        }
        return output;
    }
}

/// <summary>What the app remembers between runs. All of it is kept for good.</summary>
public sealed class AppState
{
    /// <summary>Key IDs revoked by a notice. Never cleared.</summary>
    public List<string> Revoked { get; } = [];

    /// <summary>
    /// The lowest version of each message the app still accepts: the highest one it has seen, or one above the version a
    /// withdrawal covers. The version of the signed settings is kept here too, under <see cref="AppCheck.SettingsName"/>.
    /// </summary>
    public Dictionary<string, long> Versions { get; } = new(StringComparer.Ordinal);

    /// <summary>
    /// The last signed settings that passed every check, as they arrived (<c>{"signed", "signatures"}</c>), or null.
    /// Replaced only by newer ones.
    /// </summary>
    public Dictionary<string, object?>? Settings { get; set; }
}

/// <summary>The outcome of checking signed settings: accepted with the key that verified, or the failure.</summary>
public sealed class SettingsCheckResult
{
    internal SettingsCheckResult(string? keyId, string? failure, SettingsDocument? document)
    {
        KeyId = keyId;
        Failure = failure;
        Document = document;
    }

    /// <summary>True when the settings were accepted.</summary>
    public bool Ok => Failure is null;

    /// <summary>The key that verified.</summary>
    public string? KeyId { get; }

    /// <summary><c>malformed</c>, <c>unknown_key</c>, <c>key_revoked</c>, <c>wrong_mode</c>, <c>bad_signature</c>, <c>expired</c> or <c>older_version</c>.</summary>
    public string? Failure { get; }

    /// <summary>The document.</summary>
    public SettingsDocument? Document { get; }
}

/// <summary>The settings a manifest carries without a signature, as far as the signed ones can replace them.</summary>
/// <param name="Limits"><c>per_day</c>, <c>per_week</c> and <c>overlays_per_session</c> as the manifest gives them, or null when it gives none.</param>
/// <param name="QuietScreens">The quiet screens.</param>
/// <param name="QuietWords">The quiet words.</param>
/// <param name="WebDomains">The web domains, or null when the manifest gives no list.</param>
public sealed record UnsignedSettings(Dictionary<string, object?>? Limits, IReadOnlyList<string> QuietScreens, IReadOnlyList<string> QuietWords, IReadOnlyList<string>? WebDomains);

/// <summary>The settings an app works with.</summary>
/// <param name="Source">
/// <c>signed</c>: the signed settings the app holds. <c>floor</c>: the app has held signed settings before and holds no
/// valid ones now. <c>unsigned</c>: the app has never held signed settings.
/// </param>
/// <param name="Limits">The limits.</param>
/// <param name="QuietDefaults">Whether the built-in quiet words apply. Only signed settings can turn them off.</param>
/// <param name="QuietScreens">The quiet screens.</param>
/// <param name="QuietWords">Words on top of the built-in ones.</param>
/// <param name="WebDomains">The web domains, or null for no list.</param>
public sealed record SettingsInForce(string Source, DeliveryLimits Limits, bool QuietDefaults, IReadOnlyList<string> QuietScreens, IReadOnlyList<string> QuietWords, IReadOnlyList<string>? WebDomains)
{
    /// <summary><c>{"source", "limits", "quiet_defaults", "quiet_screens", "quiet_words", "web_domains"}</c>.</summary>
    public Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
    {
        ["source"] = Source,
        ["limits"] = Limits.ToMap(),
        ["quiet_defaults"] = QuietDefaults,
        ["quiet_screens"] = QuietScreens.Cast<object?>().ToList(),
        ["quiet_words"] = QuietWords.Cast<object?>().ToList(),
        ["web_domains"] = WebDomains?.Cast<object?>().ToList(),
    };
}

/// <summary>The outcome of checking one message.</summary>
public sealed class AppCheckResult
{
    internal AppCheckResult(bool ok, string? keyId, string? failure, MessageDocument? document)
    {
        Ok = ok;
        KeyId = keyId;
        Failure = failure;
        Document = document;
    }

    /// <summary>True when the message may be shown.</summary>
    public bool Ok { get; }

    /// <summary>The key that verified.</summary>
    public string? KeyId { get; }

    /// <summary><c>malformed</c>, <c>unknown_key</c>, <c>key_revoked</c>, <c>wrong_mode</c>, <c>bad_signature</c>, <c>wrong_app</c>, <c>wrong_device</c>, <c>expired</c> or <c>older_version</c>.</summary>
    public string? Failure { get; }

    /// <summary>The document.</summary>
    public MessageDocument? Document { get; }
}

/// <summary>
/// What an app does with a signed message, written out as a reference: the mobile SDKs, Clikgate's delivery and the
/// vectors are all held to it. A server SDK uses it to check what it signed and in its tests. Nothing here signs.
/// </summary>
public static class AppCheck
{
    /// <summary>The most signatures a message or a notice carries.</summary>
    public const int MaxSignatures = 8;

    /// <summary>The most keys an app trusts.</summary>
    public const int MaxTrustedKeys = 8;

    /// <summary>The name the version of the signed settings is remembered under. No message ID can be this.</summary>
    public const string SettingsName = "~settings";

    /// <summary>The limits of an app that holds no settings it can trust: 1 a day, 3 a week, 1 pop-up in a session.</summary>
    public static DeliveryLimits FloorLimits { get; } = new(1, 3, 1);

    private static AppCheckResult Fail(string failure) => new(false, null, failure, null);

    /// <summary>Reads the keys given at setup; a text that isn't a public key is left out; at most eight.</summary>
    public static List<SigningPublicKey> TrustedKeys(IEnumerable<string> texts)
    {
        var output = new List<SigningPublicKey>();
        foreach (var text in texts)
        {
            try
            {
                var key = SigningKeys.ParsePublicKey(text);
                if (output.All(k => k.KeyId != key.KeyId) && output.Count < MaxTrustedKeys)
                {
                    output.Add(key);
                }
            }
            catch (KeyException)
            {
                // Not a key: ignored
            }
        }
        return output;
    }

    private static bool FitsMode(SigningPublicKey key, string mode) => mode == "live" ? key.Role is SigningKeyRole.Live or SigningKeyRole.Backup : key.Role == SigningKeyRole.Test;

    private static List<DocumentSignature?> SignaturesOf(object? value) => Js.Arr(value).Take(MaxSignatures).Select(DocumentSignature.From).ToList();

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    /// <summary>
    /// Takes in one revocation notice (<c>{"signed", "signatures"}</c>); returns the revoked key ID, or null when it has no effect.
    /// </summary>
    public static string? AcceptRevocation(object? notice, AppTrust trust, AppState state)
    {
        if (!Js.IsObject(notice))
        {
            return null;
        }
        var n = Js.Obj(notice);
        if (Get(n, "signed") is not string signed || !Js.IsArray(Get(n, "signatures")))
        {
            return null;
        }
        var bytes = SigningBytes.Utf8(signed);
        if (bytes.Length > CanonicalJson.MaxBytes)
        {
            return null;
        }
        var signer = SignaturesOf(n["signatures"]).Any(signature =>
        {
            var key = trust.Find(signature?.Kid);
            return key is not null && key.Role == SigningKeyRole.Backup && Signatures.Verify(key, "revocation", bytes, signature);
        });
        if (!signer)
        {
            return null;
        }
        var read = Documents.ReadRevocation(signed);
        if (!read.Ok)
        {
            return null;
        }
        var target = trust.Find(read.Document!.RevokedKid);
        if (target is null || target.Role != SigningKeyRole.Live)
        {
            return null;
        }
        if (!state.Revoked.Contains(target.KeyId))
        {
            state.Revoked.Add(target.KeyId);
        }
        return target.KeyId;
    }

    /// <summary>Checks one message of a manifest, in the order every app follows. Never throws.</summary>
    /// <param name="entry">The manifest entry: <c>{"id", "version", "variant", "signed", "signatures"}</c>.</param>
    /// <param name="trust">What the app is and what it trusts.</param>
    /// <param name="state">What the app remembers; a shown message's version is added to it.</param>
    /// <param name="nowSeconds">The app's clock, in Unix seconds.</param>
    /// <param name="paired">The message was asked for by a paired test phone ("Show now"). Test mode only.</param>
    /// <param name="previewId">This phone's own preview ID, when it is paired as a preview phone. A preview is shown only on the phone it names.</param>
    public static AppCheckResult VerifyMessage(object? entry, AppTrust trust, AppState state, long nowSeconds, bool paired = false, string? previewId = null)
    {
        if (!Js.IsObject(entry))
        {
            return Fail("malformed");
        }
        var e = Js.Obj(entry);
        if (Get(e, "signed") is not string signed || !Js.IsArray(Get(e, "signatures")))
        {
            return Fail("malformed");
        }
        var bytes = SigningBytes.Utf8(signed);
        if (bytes.Length > CanonicalJson.MaxBytes)
        {
            return Fail("malformed");
        }
        var list = SignaturesOf(e["signatures"]);
        string? keyId = null;
        bool sawKnown = false, sawRevoked = false, sawOtherMode = false;
        foreach (var signature in list)
        {
            var key = trust.Find(signature?.Kid);
            if (key is null)
            {
                continue;
            }
            sawKnown = true;
            if (state.Revoked.Contains(key.KeyId))
            {
                sawRevoked = true;
                continue;
            }
            if (!FitsMode(key, trust.Mode))
            {
                sawOtherMode = true;
                continue;
            }
            if (Signatures.Verify(key, "inapp-message", bytes, signature))
            {
                keyId = key.KeyId;
                break;
            }
        }
        if (keyId is null)
        {
            if (!sawKnown)
            {
                return Fail("unknown_key");
            }
            var tried = list.Any(signature =>
            {
                var key = trust.Find(signature?.Kid);
                return key is not null && !state.Revoked.Contains(key.KeyId) && FitsMode(key, trust.Mode);
            });
            if (tried)
            {
                return Fail("bad_signature");
            }
            return Fail(sawRevoked ? "key_revoked" : sawOtherMode ? "wrong_mode" : "bad_signature");
        }
        var read = Documents.ReadMessage(signed);
        if (!read.Ok)
        {
            return Fail("malformed");
        }
        var document = read.Document!;
        if (document.Mode != trust.Mode)
        {
            return Fail("wrong_mode");
        }
        if (!document.AllApps && !document.Apps.Any(app => app.Platform == trust.Platform && app.Identifier == trust.Identifier))
        {
            return Fail("wrong_app");
        }
        if (!Js.Same(document.MessageId, Get(e, "id")) || !Js.Same(document.Version, Get(e, "version")) || !Js.Same(document.Variant, Get(e, "variant")))
        {
            return Fail("malformed");
        }
        // A preview is for one phone: the one whose preview ID it names
        if (document.Preview && (previewId is null || previewId != document.PreviewDevice))
        {
            return Fail("wrong_device");
        }
        // A paired test phone may be shown a Test message outside its window ("Show now"); a preview, and anything in a
        // Live app, never
        var outsideWindowAllowed = trust.Mode == "test" && paired && !document.Preview;
        if (!outsideWindowAllowed && document.NotAfter is long notAfter && nowSeconds >= notAfter)
        {
            return Fail("expired");
        }
        if (!document.Preview)
        {
            if (state.Versions.TryGetValue(document.MessageId, out var seen) && document.Version < seen)
            {
                return Fail("older_version");
            }
            state.Versions[document.MessageId] = document.Version;
        }
        return new AppCheckResult(true, keyId, null, document);
    }

    /// <summary>
    /// The key that signed a notice for <paramref name="purpose"/>: the first of up to eight signatures made by a trusted
    /// key that isn't revoked and fits the app's mode. The same search as for a message.
    /// </summary>
    private static (string? KeyId, string? Failure) SignerOf(object? notice, string purpose, AppTrust trust, AppState state)
    {
        if (!Js.IsObject(notice) || Get(Js.Obj(notice), "signed") is not string signed || !Js.IsArray(Get(Js.Obj(notice), "signatures")))
        {
            return (null, "malformed");
        }
        var bytes = SigningBytes.Utf8(signed);
        if (bytes.Length > CanonicalJson.MaxBytes)
        {
            return (null, "malformed");
        }
        bool sawKnown = false, sawRevoked = false, sawOtherMode = false, tried = false;
        foreach (var signature in SignaturesOf(Js.Obj(notice)["signatures"]))
        {
            var key = trust.Find(signature?.Kid);
            if (key is null)
            {
                continue;
            }
            sawKnown = true;
            if (state.Revoked.Contains(key.KeyId))
            {
                sawRevoked = true;
            }
            else if (!FitsMode(key, trust.Mode))
            {
                sawOtherMode = true;
            }
            else if (Signatures.Verify(key, purpose, bytes, signature))
            {
                return (key.KeyId, null);
            }
            else
            {
                tried = true;
            }
        }
        if (!sawKnown)
        {
            return (null, "unknown_key");
        }
        // A signature that was tried and failed outranks the reasons for not trying the others
        if (tried)
        {
            return (null, "bad_signature");
        }
        return (null, sawRevoked ? "key_revoked" : sawOtherMode ? "wrong_mode" : "bad_signature");
    }

    /// <summary>
    /// Takes in one withdrawal notice (<c>{"signed", "signatures"}</c>). It counts only when a key the app trusts for its
    /// mode signed it, for the purpose <c>withdrawal</c>, and the notice is for the app's mode. From then on no version of
    /// that message up to <c>through_version</c> is shown: the app remembers the next version as the lowest it accepts,
    /// for good. A later version, signed after the notice, is shown as usual. Returns what was withdrawn, or null when the
    /// notice has no effect. Previews are not affected.
    /// </summary>
    public static WithdrawalNotice? AcceptWithdrawal(object? notice, AppTrust trust, AppState state)
    {
        if (SignerOf(notice, "withdrawal", trust, state).KeyId is null)
        {
            return null;
        }
        var read = Documents.ReadWithdrawal((string)Js.Obj(notice)["signed"]!);
        if (!read.Ok || read.Document!.Mode != trust.Mode)
        {
            return null;
        }
        var document = read.Document;
        if (!state.Versions.TryGetValue(document.MessageId, out var seen) || seen <= document.ThroughVersion)
        {
            state.Versions[document.MessageId] = document.ThroughVersion + 1;
        }
        return document;
    }

    /// <summary>Checks signed settings without remembering anything: signature, shape, mode, end and version.</summary>
    private static SettingsCheckResult CheckSettings(object? notice, AppTrust trust, AppState state, long nowSeconds)
    {
        var signer = SignerOf(notice, "inapp-settings", trust, state);
        if (signer.KeyId is null)
        {
            return new SettingsCheckResult(null, signer.Failure, null);
        }
        var read = Documents.ReadSettings((string)Js.Obj(notice)["signed"]!);
        if (!read.Ok)
        {
            return new SettingsCheckResult(null, "malformed", null);
        }
        var document = read.Document!;
        if (document.Mode != trust.Mode)
        {
            return new SettingsCheckResult(null, "wrong_mode", null);
        }
        if (nowSeconds >= document.NotAfter)
        {
            return new SettingsCheckResult(null, "expired", null);
        }
        if (state.Versions.TryGetValue(SettingsName, out var seen) && document.Version < seen)
        {
            return new SettingsCheckResult(null, "older_version", null);
        }
        return new SettingsCheckResult(signer.KeyId, null, document);
    }

    /// <summary>
    /// Takes in the signed settings of a manifest. When they pass every check the app remembers their version and keeps
    /// them, in place of the ones it held. When they don't, nothing changes: what the app held stays. Never throws.
    /// </summary>
    public static SettingsCheckResult AcceptSettings(object? notice, AppTrust trust, AppState state, long nowSeconds)
    {
        var result = CheckSettings(notice, trust, state, nowSeconds);
        if (result.Document is not null)
        {
            var given = Js.Obj(notice);
            state.Versions[SettingsName] = result.Document.Version;
            state.Settings = new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["signed"] = given["signed"],
                ["signatures"] = Js.Arr(given["signatures"]).Take(MaxSignatures).ToList(),
            };
        }
        return result;
    }

    private static long Capped(Dictionary<string, object?> limits, string name, int most)
    {
        var value = Get(limits, name);
        return Js.IsInteger(value) && Js.Number(value) >= 1 ? (long)Math.Min(Js.Number(value), most) : 1;
    }

    /// <summary>
    /// The settings in force after a manifest was taken in. First, signed settings the app holds that still pass every
    /// check: used whole, and nothing unsigned is. Otherwise, when the app has held signed settings before: the built-in
    /// quiet words, the lowest limits, and the unsigned web domains only where they narrow the last signed ones.
    /// Otherwise the unsigned settings, with the built-in quiet words always on and the limits capped.
    /// </summary>
    public static SettingsInForce SettingsInForceOf(UnsignedSettings unsigned, AppTrust trust, AppState state, long nowSeconds)
    {
        SettingsDocument? held = null;
        if (state.Settings is not null && Get(state.Settings, "signed") is string text)
        {
            held = Documents.ReadSettings(text).Document;
        }
        if (held is not null && CheckSettings(state.Settings, trust, state, nowSeconds).Ok)
        {
            return new SettingsInForce("signed", held.Limits, held.QuietDefaults, held.QuietScreens, held.QuietWords, held.WebDomains);
        }
        if (state.Versions.ContainsKey(SettingsName))
        {
            // The last signed list still narrows, though its other settings ended with it
            var last = held?.WebDomains;
            var given = unsigned.WebDomains;
            var domains = last is null ? given : given is null ? last : given.Where(host => last.Contains(host)).ToList();
            return new SettingsInForce("floor", FloorLimits, true, unsigned.QuietScreens, unsigned.QuietWords, domains);
        }
        var limits = unsigned.Limits is null
            ? FloorLimits
            : new DeliveryLimits(
                Capped(unsigned.Limits, "per_day", Documents.MaxPerDay),
                Capped(unsigned.Limits, "per_week", Documents.MaxPerWeek),
                Capped(unsigned.Limits, "overlays_per_session", Documents.MaxOverlaysPerSession));
        return new SettingsInForce("unsigned", limits, true, unsigned.QuietScreens, unsigned.QuietWords, unsigned.WebDomains);
    }

    /// <summary>
    /// A limit a message carries for itself only ever narrows the organisation's: the lower of the two counts. A missing
    /// limit, or one that isn't a whole number of at least 1, is no limit of its own.
    /// </summary>
    public static long MessageLimit(object? own, long organisation) =>
        Js.IsInteger(own) && Js.Number(own) >= 1 ? (long)Math.Min(Js.Number(own), organisation) : organisation;

    /// <summary>One manifest: the revocations first, then the withdrawals, then the signed settings, then every message, in order.</summary>
    public static List<AppCheckResult> VerifyManifest(Dictionary<string, object?> manifest, AppTrust trust, AppState state, long nowSeconds, bool paired = false, string? previewId = null)
    {
        if (Js.IsArray(Get(manifest, "revocations")))
        {
            foreach (var notice in Js.Arr(manifest["revocations"]))
            {
                AcceptRevocation(notice, trust, state);
            }
        }
        if (Js.IsArray(Get(manifest, "withdrawals")))
        {
            foreach (var notice in Js.Arr(manifest["withdrawals"]))
            {
                AcceptWithdrawal(notice, trust, state);
            }
        }
        if (Get(manifest, "signed_settings") is { } settings)
        {
            AcceptSettings(settings, trust, state, nowSeconds);
        }
        return Js.Arr(manifest["messages"]).Select(entry => VerifyMessage(entry, trust, state, nowSeconds, paired, previewId)).ToList();
    }

    // OPENING A DEEP LINK

    /// <summary>
    /// What a phone opens for the <c>path</c> of a <c>deep_link</c> action or of its fallback, or null when it opens
    /// nothing and goes on to the fallback. <paramref name="appSchemes"/> are the link schemes this app registered. An app
    /// link in its web form (<c>https://host/page</c>) is opened as the page it names: the host is compared with
    /// nothing, nothing is asked of it, and no browser is opened.
    /// </summary>
    public static DeepLinkTarget? DeepLinkTargetOf(object? path, IReadOnlyCollection<string> appSchemes)
    {
        if (path is not string text)
        {
            return null;
        }
        if (text.StartsWith("/", StringComparison.Ordinal))
        {
            return Addresses.ReadAppPath(text).Ok ? new DeepLinkTarget("page", text, null) : null;
        }
        if (text.StartsWith("https://", StringComparison.Ordinal))
        {
            var link = Addresses.ReadHttpsAppLink(text);
            return link.Ok ? new DeepLinkTarget("page", link.Value!.Path, null) : null;
        }
        var scheme = Addresses.SchemeOf(text);
        if (scheme is null || Data.UnsafeSchemes.Contains(scheme) || !appSchemes.Contains(scheme) || !Addresses.ReadAppLink(text).Ok)
        {
            return null;
        }
        return new DeepLinkTarget("app_link", null, text);
    }

    // VALUES FILLED IN ON THE PHONE

    private static TextData Data => TextData.Instance;

    /// <summary>The script a value's letter belongs to, or null when the code point isn't a letter a value may hold.</summary>
    private static TextData.ValueScript? ScriptOf(int codePoint)
    {
        foreach (var script in Data.ValueScripts)
        {
            if (TextData.InRanges(codePoint, script.Letters))
            {
                return script;
            }
        }
        return null;
    }

    /// <summary>
    /// What a letter of a value is read as when the value is searched for secret words: its Latin letter or letters, or
    /// <c>.</c> for a letter with no Latin reading. The <c>value_letters</c> table of data.json is made with this.
    /// </summary>
    public static string ValueLetterBase(int codePoint)
    {
        var letters = new StringBuilder();
        foreach (var c in TextRules.Fold(char.ConvertFromUtf32(codePoint)))
        {
            if (c >= 'a' && c <= 'z')
            {
                letters.Append(c);
            }
        }
        return letters.Length == 0 ? "." : letters.ToString();
    }

    private static readonly Lazy<List<string[]>> ValueSecrets = new(() => TextRules.ValueSecretWords().Select(item => item.Split(' ')).ToList());

    private static readonly int[] ValueSpaces = [0x20, 0xa0, 0x202f];

    private static bool IsAsciiDigit(int? codePoint) => codePoint is >= 0x30 and <= 0x39;

    private static bool SameOrPlural(string unit, string word) => unit == word || unit == word + "s" || unit == word + "es";

    private static string Char(int codePoint) => codePoint >= 0xd800 && codePoint <= 0xdfff ? ((char)codePoint).ToString() : char.ConvertFromUtf32(codePoint);

    private static string Skeleton(string c) => Data.Skeleton.TryGetValue(c, out var replaced) ? replaced : c;

    /// <summary>True when the words of a value, as a phone reads them, hold one of the built-in secret words.</summary>
    /// <summary>What a name of several words may not hold: the request words of one word and the contact words.</summary>
    private static readonly Lazy<List<string[]>> ValuePhraseWords = new(() => TextRules.ValueRequestWords().Concat(TextRules.ValueContactWords()).Select(item => new[] { item }).ToList());

    private static bool HoldsWord(List<string> units, List<string[]> words)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            var pair = i + 1 < units.Count ? unit + units[i + 1] : null;
            // A run of single characters reads as one word: "P I N", "O.T.P"
            var run = string.Empty;
            if (unit.Length == 1 && (i == 0 || units[i - 1].Length != 1))
            {
                for (var j = i; j < units.Count && units[j].Length == 1; j++)
                {
                    run += units[j];
                }
            }
            foreach (var secret in words)
            {
                if (secret.Length == 1)
                {
                    var word = secret[0];
                    if (SameOrPlural(unit, word) || (pair is not null && SameOrPlural(pair, word)) || (run.Length >= 2 && SameOrPlural(run, word)))
                    {
                        return true;
                    }
                }
                else if (i + secret.Length <= units.Count && secret.Select((word, index) => SameOrPlural(units[i + index], word)).All(x => x))
                {
                    return true;
                }
            }
        }
        return false;
    }

    private static readonly Regex DotTwoLetters = new("\\.[a-z]{2}", RegexOptions.CultureInvariant);
    private static readonly Regex LetterDotTwo = new("[a-z]\\.[a-z013457]{2}", RegexOptions.CultureInvariant);

    /// <summary>A name: letters of one script with their marks, spaces between words, and the punctuation its kind allows.</summary>
    private static bool AcceptName(string value, TextData.ValueShape shape)
    {
        var points = TextRules.CodePoints(value);
        if (points.Count < 1 || points.Count > shape.MaxCharacters)
        {
            return false;
        }
        TextData.ValueScript? script = null;
        var letters = 0;
        // The runs of digits, for the limit on digits and the one year
        var runs = new List<string>();
        // The letters since the last character that wasn't a letter or a mark: how many, and what they are read as
        var run = 0;
        var runBase = string.Empty;
        var words = 1;
        var marks = 0;
        var previous = "start";
        // For the address shapes: one character per code point, marks left out
        var plain = new StringBuilder();
        // For the secret words: the value's words as a phone reads them. A word also ends where its case changes
        var units = new List<string>();
        var unit = string.Empty;
        // How many capital letters the unit ends with, and the case of its last letter (ASCII letters only)
        var capitals = 0;
        var lastCase = "none";
        void EndUnit()
        {
            if (unit.Length > 0)
            {
                units.Add(unit);
            }
            unit = string.Empty;
            capitals = 0;
            lastCase = "none";
        }
        bool IsLetterOrDigit(int index) => index < points.Count && (IsAsciiDigit(points[index]) || ScriptOf(points[index]) is not null);
        for (var i = 0; i < points.Count; i++)
        {
            var point = points[i];
            var c = point >= 0xd800 && point <= 0xdfff ? ((char)point).ToString() : char.ConvertFromUtf32(point);
            if (point == 0x20)
            {
                if (previous is "start" or "space")
                {
                    return false;
                }
                words++;
                plain.Append(' ');
                EndUnit();
                previous = "space";
            }
            else if (IsAsciiDigit(point))
            {
                if (previous == "digit")
                {
                    runs[runs.Count - 1] += c;
                }
                else
                {
                    runs.Add(c);
                }
                plain.Append(c);
                unit += Skeleton(c);
                capitals = 0;
                lastCase = "none";
                previous = "digit";
            }
            else if (shape.Punctuation.Contains(c))
            {
                // A sign between two letters or digits is read as the letter it is drawn as: "P!N", "passw()rd"
                var end = i;
                while (end < points.Count && Data.InnerSigns.Contains(Char(points[end])) && shape.Punctuation.Contains(Char(points[end])))
                {
                    end++;
                }
                if (end > i && previous is "letter" or "mark" or "digit" && IsLetterOrDigit(end))
                {
                    for (var j = i; j < end; j++)
                    {
                        var sign = Char(points[j]);
                        unit += Data.Skeleton.TryGetValue(sign, out var read) ? read : string.Empty;
                        plain.Append(sign);
                    }
                    capitals = 0;
                    lastCase = "none";
                    previous = "punctuation";
                    i = end - 1;
                }
                else
                {
                    // A full stop ends an abbreviation or stands inside a number: after one letter ("J."), after a listed
                    // abbreviation ("Ltd."), or between two digits ("2.5")
                    if (c == ".")
                    {
                        var isDecimal = previous == "digit" && i + 1 < points.Count && IsAsciiDigit(points[i + 1]);
                        var isShort = previous is "letter" or "mark" && (run == 1 || Data.ValueAbbreviations.Contains(runBase));
                        if (!isDecimal && !isShort)
                        {
                            return false;
                        }
                    }
                    plain.Append(c);
                    EndUnit();
                    previous = "punctuation";
                }
            }
            else if (TextData.InRanges(point, Data.ValueMarks) || (script is not null && TextData.InRanges(point, script.Marks)))
            {
                // A mark stands on a letter, and a letter carries only a few
                if (previous is not ("letter" or "mark"))
                {
                    return false;
                }
                marks++;
                if (marks > Data.ValueMaxMarks)
                {
                    return false;
                }
                previous = "mark";
            }
            else
            {
                var own = ScriptOf(point);
                // Every letter of a value is of one script: a look-alike from another script has no place in it
                if (own is null || (script is not null && !ReferenceEquals(own, script)))
                {
                    return false;
                }
                script = own;
                letters++;
                marks = 0;
                var letterBase = ValueLetterBase(point);
                var letterCase = point is >= 0x41 and <= 0x5a ? "upper" : point is >= 0x61 and <= 0x7a ? "lower" : "none";
                if (lastCase == "lower" && letterCase == "upper")
                {
                    // A capital after a small letter starts a word: "EnterPIN" is "Enter", "PIN"
                    EndUnit();
                }
                else if (letterCase == "lower" && capitals >= 2)
                {
                    // After a run of capitals, the last capital may end that word or start the next, so it stands alone
                    var last = unit.Substring(unit.Length - 1);
                    unit = unit.Substring(0, unit.Length - 1);
                    EndUnit();
                    units.Add(last);
                }
                unit += string.Concat(letterBase.Select(item => Skeleton(item.ToString())));
                capitals = letterCase == "upper" ? capitals + 1 : 0;
                lastCase = letterCase;
                plain.Append(letterBase == "." ? 'x' : letterBase[0]);
                if (previous is not ("letter" or "mark"))
                {
                    run = 0;
                    runBase = string.Empty;
                }
                run++;
                runBase += letterBase;
                previous = "letter";
            }
        }
        EndUnit();
        if (previous == "space" || letters < 1 || words > shape.MaxWords)
        {
            return false;
        }
        // Digits: a few, or one year and nothing else
        var digits = runs.Sum(r => r.Length);
        var year = shape.Year && runs.Count == 1 && digits == 4 && int.Parse(runs[0], System.Globalization.CultureInfo.InvariantCulture) is var y && y >= Data.ValueYears[0] && y <= Data.ValueYears[1];
        if (digits > shape.MaxDigits && !year)
        {
            return false;
        }
        // How a web address is written: "www." in any case; a "." with two letters straight after it; or a "." between
        // a letter and two characters that read as letters ("help.c0m", "help.1o")
        var written = plain.ToString();
        if (written.IndexOf("www.", StringComparison.Ordinal) >= 0 || DotTwoLetters.IsMatch(written) || LetterDotTwo.IsMatch(written))
        {
            return false;
        }
        if (HoldsWord(units, ValueSecrets.Value))
        {
            return false;
        }
        // A name of several words may not tell the reader to do something, or how to reach somebody
        return !(shape.Phrase && HoldsWord(units, ValuePhraseWords.Value));
    }

    private static bool CurrencyWord(string word) => Data.CurrencyWords.Contains(SigningText.AsciiLower(word));

    /// <summary>From this many digits on, a number could be a phone or account number (the same count the text rules use).</summary>
    private const int LongNumberDigits = 7;

    /// <summary>
    /// An amount: a number, with a currency before it, after it or both. The number has no leading zero, at most nine
    /// digits before its decimal mark, thousands in threes when it is grouped, and at most two digits after the mark.
    /// Letters appear only as a currency word. Seven or more digits are an amount only next to a currency or with their
    /// thousands grouped by commas.
    /// </summary>
    private static bool AcceptAmount(string value)
    {
        var points = TextRules.CodePoints(value);
        if (points.Count < 1 || points.Count > 24)
        {
            return false;
        }
        var at = 0;
        int? Point(int index) => index >= 0 && index < points.Count ? points[index] : null;
        static bool IsLetter(int? point) => point is (>= 0x41 and <= 0x5a) or (>= 0x61 and <= 0x7a);
        bool Sign()
        {
            if (Point(at) is int p && Data.CurrencySigns.Contains(p >= 0xd800 && p <= 0xdfff ? ((char)p).ToString() : char.ConvertFromUtf32(p)))
            {
                at++;
                return true;
            }
            return false;
        }
        string Word()
        {
            var end = at;
            while (IsLetter(Point(end)))
            {
                end++;
            }
            var text = new string(points.Skip(at).Take(end - at).Select(p => (char)p).ToArray());
            at = end;
            return text;
        }
        bool Space()
        {
            if (Point(at) is int p && Array.IndexOf(ValueSpaces, p) >= 0)
            {
                at++;
                return true;
            }
            return false;
        }
        // Before the number: a sign, a currency word, or a prefix letter straight before the digits ("N5,000")
        var currency = false;
        if (Sign())
        {
            Space();
            currency = true;
        }
        else if (IsLetter(Point(at)))
        {
            var text = Word();
            var spacedBefore = Space();
            if (!(CurrencyWord(text) || (!spacedBefore && Data.CurrencyPrefixes.Contains(SigningText.AsciiLower(text)))))
            {
                return false;
            }
            currency = true;
        }
        // The number
        var digitsFrom = at;
        while (IsAsciiDigit(Point(at)))
        {
            at++;
        }
        var whole = at - digitsFrom;
        if (whole < 1)
        {
            return false;
        }
        var first = whole;
        if (Point(digitsFrom) == 0x30 && first > 1)
        {
            return false;
        }
        bool Three(int from) => IsAsciiDigit(Point(from)) && IsAsciiDigit(Point(from + 1)) && IsAsciiDigit(Point(from + 2)) && !IsAsciiDigit(Point(from + 3));
        var separator = Point(at);
        int[] groupSeparators = [0x2c, 0x2e, 0x20, 0xa0, 0x202f];
        var grouped = false;
        if (first <= 3 && Point(digitsFrom) != 0x30 && separator is int sep && Array.IndexOf(groupSeparators, sep) >= 0)
        {
            while (Point(at) == separator && Three(at + 1))
            {
                at += 4;
                whole += 3;
                grouped = true;
            }
        }
        if (whole > 9)
        {
            return false;
        }
        // The decimal part: a mark that isn't the grouping separator, then one or two digits
        var mark = Point(at);
        if ((mark == 0x2e || mark == 0x2c) && !(grouped && mark == separator) && IsAsciiDigit(Point(at + 1)))
        {
            var decimals = IsAsciiDigit(Point(at + 2)) ? 2 : 1;
            if (IsAsciiDigit(Point(at + 1 + decimals)))
            {
                return false;
            }
            at += 1 + decimals;
        }
        // After the number: nothing, or a currency with at most one space before it
        var spaced = Space();
        if (Sign())
        {
            currency = true;
        }
        else if (IsLetter(Point(at)))
        {
            if (!CurrencyWord(Word()))
            {
                return false;
            }
            currency = true;
        }
        else if (spaced)
        {
            return false;
        }
        if (at != points.Count)
        {
            return false;
        }
        // A long number is an amount only when something says so: a currency next to it, or commas between its thousands
        return whole < LongNumberDigits || currency || (grouped && separator == 0x2c);
    }

    /// <summary>
    /// Whether an app may put a value it got from Clikgate at delivery into a signed text. Such values aren't signed, so
    /// only narrow shapes are let through; for anything else the app uses the signed fallback text.
    /// <c>goal_progress</c> is made by the app itself and is never accepted from outside. Everything here is decided by
    /// the tables of data.json: nothing asks the platform about Unicode.
    /// </summary>
    public static bool AcceptPlaceholderValue(string name, string? value)
    {
        if (value is null)
        {
            return false;
        }
        if (name == "reward_amount")
        {
            return AcceptAmount(value);
        }
        if (name is "first_name_of_referrer" or "campaign_name" or "partner_display_name")
        {
            return AcceptName(value, Data.ValueShapes[name]);
        }
        return false;
    }

    /// <summary>
    /// Whether an app may show a verified message at this moment: not before its start, by the app's own clock. A paired
    /// test phone may be shown a Test message outside its window; a preview follows its window like any other.
    /// </summary>
    public static bool MayShowNow(MessageDocument document, AppTrust trust, long nowSeconds, bool paired = false)
    {
        if (trust.Mode == "test" && paired && !document.Preview)
        {
            return true;
        }
        return document.NotBefore is not long notBefore || nowSeconds >= notBefore;
    }
}
