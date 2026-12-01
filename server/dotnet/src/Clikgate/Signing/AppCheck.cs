using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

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

/// <summary>What the app remembers between runs. Both are kept for good.</summary>
public sealed class AppState
{
    /// <summary>Key IDs revoked by a notice. Never cleared.</summary>
    public List<string> Revoked { get; } = [];

    /// <summary>The highest version seen of each message.</summary>
    public Dictionary<string, long> Versions { get; } = new(StringComparer.Ordinal);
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

    /// <summary><c>malformed</c>, <c>unknown_key</c>, <c>key_revoked</c>, <c>wrong_mode</c>, <c>bad_signature</c>, <c>wrong_app</c>, <c>expired</c> or <c>older_version</c>.</summary>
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
    public static AppCheckResult VerifyMessage(object? entry, AppTrust trust, AppState state, long nowSeconds, bool paired = false)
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
        if (document.Preview && (trust.Mode != "test" || !paired))
        {
            return Fail("malformed");
        }
        var outsideWindowAllowed = trust.Mode == "test" && paired;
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

    /// <summary>One manifest: the revocations first, then every message, in order.</summary>
    public static List<AppCheckResult> VerifyManifest(Dictionary<string, object?> manifest, AppTrust trust, AppState state, long nowSeconds)
    {
        if (Js.IsArray(Get(manifest, "revocations")))
        {
            foreach (var notice in Js.Arr(manifest["revocations"]))
            {
                AcceptRevocation(notice, trust, state);
            }
        }
        return Js.Arr(manifest["messages"]).Select(entry => VerifyMessage(entry, trust, state, nowSeconds)).ToList();
    }

    private static bool IsLetter(UnicodeCategory c) => c is UnicodeCategory.UppercaseLetter or UnicodeCategory.LowercaseLetter or UnicodeCategory.TitlecaseLetter or UnicodeCategory.ModifierLetter or UnicodeCategory.OtherLetter;

    private static bool IsMark(UnicodeCategory c) => c is UnicodeCategory.NonSpacingMark or UnicodeCategory.SpacingCombiningMark or UnicodeCategory.EnclosingMark;

    private static UnicodeCategory Category(string c) => CharUnicodeInfo.GetUnicodeCategory(c, 0);

    private static bool AddressLike(List<string> chars)
    {
        // A dot with two letters straight after it: how every web address ends ("example.com", "bit.ly")
        for (var i = 0; i + 2 < chars.Count; i++)
        {
            if (chars[i] == "." && IsLetter(Category(chars[i + 1])) && IsLetter(Category(chars[i + 2])))
            {
                return true;
            }
        }
        return false;
    }

    /// <summary>
    /// Whether an app may put a value it got from Clikgate at delivery into a signed text. Only narrow shapes are let
    /// through; <c>goal_progress</c> is never accepted from outside. Lengths count code points.
    /// </summary>
    public static bool AcceptPlaceholderValue(string name, string? value)
    {
        if (value is null)
        {
            return false;
        }
        var chars = Js.Chars(value);
        var length = chars.Count;
        var digits = value.Count(c => c >= '0' && c <= '9');
        switch (name)
        {
            case "first_name_of_referrer":
                return length >= 1 && length <= 40
                    && chars.All(c => IsLetter(Category(c)) || IsMark(Category(c)) || c is " " or "'" or "’" or "-")
                    && chars.Any(c => IsLetter(Category(c)));
            case "campaign_name" or "partner_display_name":
                return length >= 1 && length <= 60
                    && chars.All(c => IsLetter(Category(c)) || IsMark(Category(c)) || (c.Length == 1 && ((c[0] >= '0' && c[0] <= '9') || " '’.,&()/+!%#-".IndexOf(c[0]) >= 0)))
                    && chars.Any(c => IsLetter(Category(c)) || (c.Length == 1 && c[0] >= '0' && c[0] <= '9'))
                    && digits < 7
                    && value.IndexOf("www.", StringComparison.OrdinalIgnoreCase) < 0
                    && !AddressLike(chars);
            case "reward_amount":
                var others = chars.Count(c => IsLetter(Category(c)) || Category(c) == UnicodeCategory.CurrencySymbol);
                return length >= 1 && length <= 24
                    && chars.All(c => IsLetter(Category(c)) || Category(c) == UnicodeCategory.CurrencySymbol || (c.Length == 1 && ((c[0] >= '0' && c[0] <= '9') || ".,  \u00a0\u202f".IndexOf(c[0]) >= 0)))
                    && digits >= 1 && others <= 4 && !AddressLike(chars);
            default:
                return false;
        }
    }
}
