using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace Clikgate.Signing;

/// <summary>
/// Why a request isn't signed: a fixed code and one plain sentence for the person who pressed Publish. The sentences
/// are part of the contract: every port writes the same words, and the vectors check them.
/// </summary>
public sealed class Reason
{
    /// <summary>The longest value a reason carries; longer ones are cut.</summary>
    public const int MaxValue = 120;

    /// <summary>The most reasons one answer carries.</summary>
    public const int MaxReasons = 20;

    private Reason(string code, string message, Where where, string? value, string? kind, bool cut = true)
    {
        Code = code;
        Message = message;
        Document = where.Document;
        Path = where.Path;
        Language = where.Language;
        Value = value is null || !cut ? value : Cut(value);
        Kind = kind;
    }

    /// <summary>The code.</summary>
    public string Code { get; }

    /// <summary>One sentence for the person who published the message.</summary>
    public string Message { get; }

    /// <summary>Which document (0 is the first).</summary>
    public int? Document { get; }

    /// <summary>A JSON pointer into that document.</summary>
    public string? Path { get; }

    /// <summary>The language of the text.</summary>
    public string? Language { get; }

    /// <summary>The part that was refused.</summary>
    public string? Value { get; }

    /// <summary>For <c>contact_details</c>: what was found.</summary>
    public string? Kind { get; }

    /// <summary><c>{"code", "message", "document"?, "path"?, "language"?, "value"?, "kind"?}</c>.</summary>
    public Dictionary<string, object?> ToMap()
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal) { ["code"] = Code, ["message"] = Message };
        if (Document is int document)
        {
            output["document"] = (long)document;
        }
        if (Path is not null)
        {
            output["path"] = Path;
        }
        if (Language is not null)
        {
            output["language"] = Language;
        }
        if (Value is not null)
        {
            output["value"] = Value;
        }
        if (Kind is not null)
        {
            output["kind"] = Kind;
        }
        return output;
    }

    /// <inheritdoc/>
    public override string ToString() => Code + ": " + Message;

    internal static string Cut(string value)
    {
        var chars = Js.Chars(value);
        return chars.Count <= MaxValue ? value : string.Concat(chars.Take(MaxValue)) + "\u2026";
    }

    /// <summary>Where a reason points.</summary>
    internal sealed class Where(int? document, string? path, string? language)
    {
        public static readonly Where None = new(null, null, null);

        public int? Document { get; } = document;

        public string? Path { get; } = path;

        public string? Language { get; } = language;

        public static Where Of(int document, string? path = null) => new(document, path, null);
    }

    private static Reason Make(string code, string message, Where where, string? value = null) => new(code, message, where, value, null);

    internal static string LanguageName(string code)
    {
        var names = TextData.Instance.LanguageNames;
        var lower = SigningText.AsciiLower(code);
        if (names.TryGetValue(lower, out var found) || names.TryGetValue(lower.Split('-')[0], out found))
        {
            return found;
        }
        return code;
    }

    private static string TextOf(string? language) => language is null ? "The text" : "The " + LanguageName(language) + " text";

    private static string ContactWords(string kind) => kind switch
    {
        "phone_or_account_number" => "a phone or account number",
        "ussd_code" => "a dial code",
        "email_address" => "an email address",
        "web_address" => "a web address",
        _ => "a social media name",
    };

    internal static Reason InvalidRequest()
    {
        return Make("invalid_request", "Clikgate sent a signing request the signing service can't read", Where.None);
    }

    internal static Reason UnsupportedProtocol()
    {
        return Make("unsupported_protocol", "This request needs a newer version of the signing service", Where.None);
    }

    internal static Reason RequestExpired()
    {
        return Make("request_expired", "This signing request is too old. Publish again", Where.None);
    }

    internal static Reason OrganizationMismatch(Where where)
    {
        return Make("organization_mismatch", "This request is for another organisation", where);
    }

    internal static Reason PublisherNotAllowed()
    {
        return Make("publisher_not_allowed", "Your signing rules don't let this account publish in-app messages", Where.None);
    }

    internal static Reason WithdrawalNotProven()
    {
        return Make("withdrawal_not_proven", "Clikgate asked to take a message away without showing that your signing service signed it", Where.None);
    }

    internal static Reason AnyDomainNotAllowed(Where where)
    {
        return Make("domain_not_allowed", "Your signing rules list the web domains a message may open. These settings would allow every domain", where);
    }

    internal static Reason RateLimited()
    {
        return Make("rate_limited", "Your signing service is receiving too many requests. Try again later", Where.None);
    }

    internal static Reason NoKeyForMode(string mode)
    {
        return Make("no_key_for_mode", "Your signing service has no " + mode + " key", Where.None, mode);
    }

    internal static Reason ModeNotServed(string mode)
    {
        return Make("mode_not_served", "This signing server doesn't take " + mode + " requests: it is connected to Clikgate with a key for the other mode", Where.None, mode);
    }

    internal static Reason SigningKeyRevoked()
    {
        return Make("signing_key_revoked", "Your signing key was replaced. Ask your engineers to finish the key change on the signing server", Where.None);
    }

    internal static Reason NotCanonical(Where where)
    {
        return Make("not_canonical", "Clikgate sent a message the signing service can't read exactly", where);
    }

    internal static Reason UnsupportedDocument(Where where)
    {
        return Make("unsupported_document", "This message needs a newer version of the signing service", where);
    }

    internal static Reason InvalidDocument(Where where)
    {
        return Make("invalid_document", "Clikgate sent a message with a part the signing service can't accept", where);
    }

    internal static Reason ModeMismatch(Where where)
    {
        return Make("mode_mismatch", "A Test message and a Live message can't be signed as each other", where);
    }

    internal static Reason AlreadyEnded(Where where)
    {
        return Make("already_ended", "This message's end date has already passed", where);
    }

    internal static Reason StartTooFar(Where where, long days)
    {
        var text = days.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Make("start_too_far", "Your signing service signs a message at most " + text + " days before it starts. Clikgate asks again nearer the time", where, text);
    }

    internal static Reason WindowTooLong(Where where, long days)
    {
        var text = days.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Make("window_too_long", "Your signing service signs a message for at most " + text + " days at a time. Clikgate asks again before they are over", where, text);
    }

    /// <summary><paramref name="limit"/> is the limit's key in the signed settings: <c>per_day</c>, <c>per_week</c> or <c>overlays_per_session</c>.</summary>
    internal static Reason LimitTooHigh(Where where, string limit, long most)
    {
        var words = limit switch
        {
            "per_day" => "a day",
            "per_week" => "a week",
            "overlays_per_session" => "a session",
            _ => limit,
        };
        var text = most.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Make("limit_too_high", "Your signing rules allow at most " + text + " " + words, where, text);
    }

    internal static Reason QuietDefaultsRequired(Where where)
    {
        return Make("quiet_defaults_required", "Your signing rules keep the built-in quiet screens on", where);
    }

    internal static Reason UnsupportedSchemaVersion(Where where)
    {
        return Make("unsupported_schema_version", "This message uses a newer layout than the signing service knows. Update the Clikgate SDK on your signing server", where);
    }

    internal static Reason AssetNotListed(Where where, string id)
    {
        return Make("asset_not_listed", "An image in this message has no checksum to sign: " + Cut(id), where, id);
    }

    internal static Reason InvalidAsset(Where where, string id)
    {
        return Make("invalid_asset", "An image's details can't be signed: " + Cut(id), where, id);
    }

    internal static Reason LinkNotListed(Where where, string id)
    {
        return Make("link_not_listed", "A Clikgate link in this message has no destination to sign: " + Cut(id), where, id);
    }

    internal static Reason InvalidLink(Where where, string id)
    {
        return Make("invalid_link", "A Clikgate link's destination can't be signed: " + Cut(id), where, id);
    }

    internal static Reason AppLinkOnLinkDomain(Where where, string host, string page)
    {
        return Make("clikgate_link_required", Cut(host) + " is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: " + Cut(page), where, host);
    }

    internal static Reason DomainNotAllowed(Where where, string host)
    {
        return Make("domain_not_allowed", "Link not on your allowed domains: " + Cut(host), where, host);
    }

    internal static Reason ClikgateLinkRequired(Where where, string host)
    {
        return Make("clikgate_link_required", "Use a Clikgate link button for " + Cut(host) + ", so that where it leads is signed with the message", where, host);
    }

    internal static Reason InvalidWebAddress(Where where, string address, string problem)
    {
        var message = problem == "not_https" ? "Only https web addresses can be used: " + Cut(address) : "This web address can't be used: " + Cut(address);
        return Make("invalid_address", message, where, address);
    }

    internal static Reason InvalidAppAddress(Where where, string address)
    {
        return Make("invalid_address", "This app page can't be used: " + Cut(address), where, address);
    }

    internal static Reason WebParameterNotAllowed(Where where, string host, string name)
    {
        return Make("parameter_not_allowed", "The web address on " + Cut(host) + " can't carry \"" + Cut(name) + "\"", where, name);
    }

    internal static Reason PathParameterNotAllowed(Where where, string path, string name)
    {
        return Make("parameter_not_allowed", "The app page " + Cut(path) + " can't carry \"" + Cut(name) + "\"", where, name);
    }

    internal static Reason CustomValueNotAllowed(Where where, string key, string name)
    {
        return Make("parameter_not_allowed", "The custom action " + Cut(key) + " can't carry \"" + Cut(name) + "\"", where, name);
    }

    internal static Reason PathNotAllowed(Where where, string path)
    {
        return Make("path_not_allowed", "App page not on your allowed paths: " + Cut(path), where, path);
    }

    internal static Reason PathNumberNotAllowed(Where where, string path)
    {
        return Make("path_not_allowed", "This app page carries a long number, which your signing rules don't allow: " + Cut(path), where, path);
    }

    internal static Reason SchemeNotAllowed(Where where, string scheme)
    {
        return Make("scheme_not_allowed", "Only your own app's links can be used: " + Cut(scheme) + "://", where, scheme);
    }

    internal static Reason CustomActionNotAllowed(Where where, string key)
    {
        return Make("custom_action_not_allowed", "Custom action not on your allowed list: " + Cut(key), where, key);
    }

    internal static Reason UnknownAction(Where where, string type)
    {
        return Make("unknown_action", "This button has an action the signing service doesn't know: " + Cut(type), where, type);
    }

    internal static Reason InvalidAction(Where where)
    {
        return Make("invalid_action", "This button's action isn't set up correctly", where);
    }

    internal static Reason AddressOutsideAction(Where where, string value)
    {
        return Make("address_outside_action", "An address was found outside a button's action: " + Cut(value), where, value);
    }

    internal static Reason TextDirection(Where where)
    {
        return Make("text_direction", TextOf(where.Language) + " has hidden marks that change the order it is read in", where);
    }

    internal static Reason SecretRequest(Where where, string words)
    {
        return Make("secret_request", TextOf(where.Language) + " asks for a PIN, password or other secret: \"" + Cut(words) + "\"", where, words);
    }

    internal static Reason BlockedWord(Where where, string word)
    {
        return Make("blocked_word", TextOf(where.Language) + " has a blocked word: \"" + Cut(word) + "\"", where, word);
    }

    internal static Reason ContactDetails(Where where, string kind, string value)
    {
        return new Reason("contact_details", TextOf(where.Language) + " has " + ContactWords(kind) + ": " + Cut(value), where, value, kind);
    }

    internal static Reason PlaceholderNotAllowed(Where where, string name)
    {
        return Make("placeholder_not_allowed", TextOf(where.Language) + " uses {" + Cut(name) + "}, which your signing rules don't allow", where, name);
    }

    internal static Reason PlaceholderJoined(Where where, string name)
    {
        return Make("placeholder_not_allowed", TextOf(where.Language) + " has {" + Cut(name) + "} written against the text next to it. Leave a space on both sides of it", where, name);
    }

    /// <summary>The same reason for a text as a phone shows it when a placeholder has no value: with its fallback text in its place.</summary>
    internal Reason AsShown() => new(Code, Message + " (with a fallback text filled in)", new Where(Document, Path, Language), Value, Kind, false);

    internal static Reason TranslationKeyNotAllowed(Where where, string key)
    {
        return Make("translation_key_not_allowed", "This message shows one of your app's own texts, which your signing rules don't list: " + Cut(key), where, key);
    }

    internal static Reason LanguageNotAllowed(Where where, string code)
    {
        return Make("language_not_allowed", "Your signing rules don't cover this language: " + Cut(code), where, code);
    }

    internal static Reason RefusedByApprover()
    {
        return Make("refused_by_approver", "Refused by your organisation's approver", Where.None);
    }

    internal static Reason ApprovalTimedOut()
    {
        return Make("approval_timed_out", "Nobody in your organisation approved this message in time", Where.None);
    }
}
