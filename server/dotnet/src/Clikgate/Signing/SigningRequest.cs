using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>Who Clikgate says published or approved the message. A claim, never proof.</summary>
public sealed record SigningPerson(string Type, string? Id, string? Email, string? Role, string? ApiKeyPrefix)
{
    internal Dictionary<string, object?> ToMap()
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal) { ["type"] = Type };
        if (Id is not null)
        {
            output["id"] = Id;
        }
        if (Email is not null)
        {
            output["email"] = Email;
        }
        if (Role is not null)
        {
            output["role"] = Role;
        }
        if (ApiKeyPrefix is not null)
        {
            output["api_key_prefix"] = ApiKeyPrefix;
        }
        return output;
    }
}

/// <summary>A signing request from Clikgate, checked by <see cref="Read"/>.</summary>
public sealed class SigningRequest
{
    /// <summary>The protocol version.</summary>
    public const int Protocol = 1;

    /// <summary>The largest request body, in bytes.</summary>
    public const int MaxRequestBytes = 4_194_304;

    /// <summary>The most link domains a request may name under <c>info.link_domains</c>.</summary>
    public const int MaxLinkDomains = 50;

    /// <summary>The most documents in one request.</summary>
    public const int MaxDocuments = 10;

    /// <summary>The most code points an approval token or a state token holds.</summary>
    private const int MaxTokenLength = 4096;

    /// <summary>The most code points an email address holds.</summary>
    private const int MaxEmailLength = 254;

    private static readonly Regex RolePattern = new("^[a-z][a-z0-9_]{0,39}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex ApiKeyPrefixPattern = new("^[A-Za-z0-9_]{1,40}\\z", RegexOptions.CultureInvariant);

    private SigningRequest(string id, string purpose, string organizationId, string mode, long expiresAt, SigningPerson publisher, SigningPerson? approver, List<string> documents, Dictionary<string, object?> info, List<string> approvals, string? signerState, SigningRenews? renews, SigningRenews? withdraws)
    {
        Id = id;
        Purpose = purpose;
        OrganizationId = organizationId;
        Mode = mode;
        ExpiresAt = expiresAt;
        Publisher = publisher;
        Approver = approver;
        Documents = documents;
        Info = info;
        Approvals = approvals;
        SignerState = signerState;
        Renews = renews;
        Withdraws = withdraws;
    }

    /// <summary>The request ID.</summary>
    public string Id { get; }

    /// <summary><c>publish</c>, <c>preview</c>, <c>setup_check</c>, <c>settings</c> or <c>withdraw</c>.</summary>
    public string Purpose { get; }

    /// <summary>The organisation.</summary>
    public string OrganizationId { get; }

    /// <summary><c>live</c> or <c>test</c>.</summary>
    public string Mode { get; }

    /// <summary>Unix seconds.</summary>
    public long ExpiresAt { get; }

    /// <summary>Who published it.</summary>
    public SigningPerson Publisher { get; }

    /// <summary>Who approved it in Clikgate.</summary>
    public SigningPerson? Approver { get; }

    /// <summary>The canonical text of each document.</summary>
    public IReadOnlyList<string> Documents { get; }

    /// <summary>For people to read.</summary>
    public Dictionary<string, object?> Info { get; }

    internal IReadOnlyList<string> Approvals { get; }

    internal string? SignerState { get; }

    /// <summary>For a renewal: what it renews. Null when the request brought none, or one that doesn't read.</summary>
    internal SigningRenews? Renews { get; }

    /// <summary>
    /// For a withdrawal: the message it takes away, as it was signed, and its signatures (one document). Null when the
    /// request brought none, or one that doesn't read.
    /// </summary>
    internal SigningRenews? Withdraws { get; }

    /// <summary>The most signatures of one renewed document a signer looks at.</summary>
    internal const int MaxRenewedSignatures = 8;

    /// <summary>
    /// Reads <c>renews</c> of a request with <paramref name="count"/> documents. Anything but the shape it must have is
    /// null: what a renewal brings is never a reason to refuse it, and a request without it is an ordinary one.
    /// </summary>
    internal static SigningRenews? ReadRenews(object? value, int count)
    {
        if (!Js.IsObject(value))
        {
            return null;
        }
        var documents = Get(Js.Obj(value), "documents");
        var signatures = Get(Js.Obj(value), "signatures");
        if (!Js.IsArray(documents) || !Js.IsArray(signatures) || Js.Arr(documents).Count != count || Js.Arr(signatures).Count != count)
        {
            return null;
        }
        var texts = new List<string>();
        var lists = new List<IReadOnlyList<DocumentSignature>>();
        for (var index = 0; index < count; index++)
        {
            var list = Js.Arr(signatures)[index];
            if (Js.Arr(documents)[index] is not string text || !Js.IsArray(list) || Js.Arr(list).Count < 1 || Js.Arr(list).Count > MaxRenewedSignatures)
            {
                return null;
            }
            var read = new List<DocumentSignature>();
            foreach (var item in Js.Arr(list))
            {
                var signature = DocumentSignature.From(item);
                if (signature is null)
                {
                    return null;
                }
                read.Add(signature);
            }
            texts.Add(text);
            lists.Add(read);
        }
        return new SigningRenews(texts, lists);
    }

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    /// <summary>
    /// An email address as a request may carry it: 3 to 254 code points, one <c>@</c> with something on both sides, and
    /// no character that a log, a chat message or a page can't show as it is: nothing below U+0021, nothing from U+007F
    /// to U+009F, no other kind of space, and no invisible character. The tables decide, never the runtime.
    /// </summary>
    public static bool IsEmail(string value)
    {
        if (!SigningBytes.IsWellFormed(value))
        {
            return false;
        }
        var data = TextData.Instance;
        var length = 0;
        var at = -1;
        foreach (var codePoint in TextRules.CodePoints(value))
        {
            if (codePoint < 0x21 || (codePoint >= 0x7f && codePoint <= 0x9f))
            {
                return false;
            }
            if (codePoint >= 0x80 && (TextData.InRanges(codePoint, data.OtherSpaces) || TextData.InRanges(codePoint, data.FoldRemove)))
            {
                return false;
            }
            if (codePoint == 0x40)
            {
                if (at >= 0)
                {
                    return false;
                }
                at = length;
            }
            length++;
        }
        return length <= MaxEmailLength && at > 0 && at < length - 1;
    }

    /// <summary>True when every text in a parsed JSON value, keys included, is valid Unicode (no lone surrogate from an escape).</summary>
    internal static bool IsUnicodeJson(object? value, int depth = 0)
    {
        switch (value)
        {
            case string text:
                return SigningBytes.IsWellFormed(text);
            case List<object?> list:
                return depth <= 64 && list.All(item => IsUnicodeJson(item, depth + 1));
            case Dictionary<string, object?> map:
                return depth <= 64 && map.All(e => SigningBytes.IsWellFormed(e.Key) && IsUnicodeJson(e.Value, depth + 1));
            default:
                return true;
        }
    }

    private static SigningPerson? ReadPerson(object? value)
    {
        if (!Js.IsObject(value))
        {
            return null;
        }
        var v = Js.Obj(value);
        var type = Get(v, "type");
        if (!Equals(type, "user") && !Equals(type, "api_key"))
        {
            return null;
        }
        string? id = null;
        if (v.ContainsKey("id"))
        {
            if (!Signing.Documents.Matches(Signing.Documents.Id, v["id"]))
            {
                return null;
            }
            id = (string)v["id"]!;
        }
        if (Equals(type, "user"))
        {
            // Printable characters only: an email goes into logs, chat messages and pages
            if (Get(v, "email") is not string email || !IsEmail(email))
            {
                return null;
            }
            if (Get(v, "role") is not string role || !RolePattern.IsMatch(role))
            {
                return null;
            }
            return new SigningPerson("user", id, email, role, null);
        }
        return Get(v, "api_key_prefix") is string prefix && ApiKeyPrefixPattern.IsMatch(prefix) ? new SigningPerson("api_key", id, null, null, prefix) : null;
    }

    /// <summary>A request that was read, or the reason it can't be.</summary>
    public sealed class ReadResult
    {
        internal ReadResult(SigningRequest? request, string id, Reason? reason)
        {
            Request = request;
            Id = id;
            Reason = reason;
        }

        /// <summary>The request.</summary>
        public SigningRequest? Request { get; }

        internal string Id { get; }

        internal Reason? Reason { get; }
    }

    /// <summary>Reads a signing request from parsed JSON. Anything missing or of the wrong type is <c>invalid_request</c>.</summary>
    public static ReadResult Read(object? value)
    {
        var id = Js.IsObject(value) && Signing.Documents.Matches(Signing.Documents.Id, Get(Js.Obj(value), "id")) ? (string)Js.Obj(value)["id"]! : string.Empty;
        var invalid = new ReadResult(null, id, Reason.InvalidRequest());
        if (!Js.IsObject(value) || id.Length == 0 || !IsUnicodeJson(value))
        {
            return invalid;
        }
        var v = Js.Obj(value);
        var protocol = Get(v, "protocol");
        if (!Js.Same(protocol, (long)Protocol))
        {
            return Js.IsInteger(protocol) && Js.Number(protocol) > Protocol ? new ReadResult(null, id, Reason.UnsupportedProtocol()) : invalid;
        }
        var purpose = Get(v, "purpose");
        if (purpose is not ("publish" or "preview" or "setup_check" or "settings" or "withdraw"))
        {
            return invalid;
        }
        if (!Signing.Documents.Matches(Signing.Documents.Id, Get(v, "organization_id")))
        {
            return invalid;
        }
        var mode = Get(v, "mode");
        if (mode is not ("live" or "test"))
        {
            return invalid;
        }
        var created = Get(v, "created_at");
        var expires = Get(v, "expires_at");
        if (!Js.IsInteger(created, 0, Signing.Documents.MaxTime) || !Js.IsInteger(expires, 0, Signing.Documents.MaxTime) || Js.Number(created) > Js.Number(expires))
        {
            return invalid;
        }
        var publisher = ReadPerson(Get(v, "publisher"));
        if (publisher is null)
        {
            return invalid;
        }
        var approverRaw = Get(v, "approver");
        var approver = approverRaw is null ? null : ReadPerson(approverRaw);
        if (approverRaw is not null && approver is null)
        {
            return invalid;
        }
        var documents = Get(v, "documents");
        if (!Js.IsArray(documents) || Js.Arr(documents).Count < 1 || Js.Arr(documents).Count > MaxDocuments)
        {
            return invalid;
        }
        var texts = new List<string>();
        foreach (var text in Js.Arr(documents))
        {
            // Only the type matters here: a text that is too long is refused as a document that isn't canonical
            if (text is not string t)
            {
                return invalid;
            }
            texts.Add(t);
        }
        if (v.ContainsKey("info") && !Js.IsObject(v["info"]))
        {
            return invalid;
        }
        // What Clikgate reports about the organisation's link domains is a short list of texts, or nothing
        var linkDomains = Js.IsObject(Get(v, "info")) ? Get(Js.Obj(v["info"]), "link_domains") : null;
        if (linkDomains is not null && (linkDomains is not List<object?> domainList || domainList.Count > MaxLinkDomains))
        {
            return invalid;
        }
        var tokens = new List<string>();
        var approvals = Get(v, "approvals");
        if (approvals is not null)
        {
            if (!Js.IsArray(approvals) || Js.Arr(approvals).Count > 5)
            {
                return invalid;
            }
            foreach (var token in Js.Arr(approvals))
            {
                if (token is not string t || SigningText.CodePointLength(t) > MaxTokenLength)
                {
                    return invalid;
                }
                tokens.Add(t);
            }
        }
        var state = Get(v, "signer_state");
        if (state is not null && (state is not string s || SigningText.CodePointLength(s) > MaxTokenLength))
        {
            return invalid;
        }
        var info = Js.IsObject(Get(v, "info")) ? Js.Obj(v["info"]) : new Dictionary<string, object?>(StringComparer.Ordinal);
        return new ReadResult(new SigningRequest(id, (string)purpose, (string)v["organization_id"]!, (string)mode, Js.Whole(expires), publisher, approver, texts, info, tokens, state as string, ReadRenews(Get(v, "renews"), texts.Count), (string)purpose == "withdraw" ? ReadRenews(Get(v, "withdraws"), 1) : null), id, null);
    }
}

/// <summary>An address range: <c>203.0.113.0/24</c>, <c>2001:db8::/32</c>, or one address.</summary>
public sealed class AddressRange
{
    internal AddressRange(byte[] address, int bits)
    {
        Address = address;
        Bits = bits;
    }

    internal byte[] Address { get; }

    internal int Bits { get; }
}

/// <summary>The signing route's own checks: the request key's signature and where the request came from.</summary>
public static class RouteChecks
{
    private static readonly Regex Timestamp = new("^[0-9]{1,12}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex V4 = new("^([0-9]{1,3})\\.([0-9]{1,3})\\.([0-9]{1,3})\\.([0-9]{1,3})\\z", RegexOptions.CultureInvariant);
    private static readonly Regex V6Characters = new("^[0-9A-Fa-f:.]{2,45}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Group = new("^[0-9A-Fa-f]{1,4}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Bits = new("^[0-9]{1,3}\\z", RegexOptions.CultureInvariant);

    /// <summary>How old or how far ahead the timestamp of a request to the signing route may be, in seconds.</summary>
    public const long ToleranceSeconds = 300;

    /// <summary>The <c>Clikgate-Signature</c> value for a body.</summary>
    public static string RequestSignature(byte[] body, string requestKey, long timestamp)
    {
        var t = timestamp.ToString(CultureInfo.InvariantCulture);
        return "t=" + t + ",v1=" + SigningBytes.HexEncode(SigningBytes.HmacSha256(SigningBytes.Utf8(requestKey), SigningBytes.Concat(SigningBytes.Utf8(t + "."), body)));
    }

    /// <summary>
    /// Checks the <c>Clikgate-Signature</c> header: null when good, else <c>missing_signature</c>,
    /// <c>malformed_signature</c>, <c>timestamp_outside_tolerance</c> or <c>no_matching_signature</c>.
    /// </summary>
    public static string? CheckRequestSignature(byte[] body, string? header, string requestKey, long nowSeconds)
    {
        // Spaces and tabs only: what may stand around a part of a header never depends on the runtime
        if (header is null || SigningText.TrimSpaces(header).Length == 0)
        {
            return "missing_signature";
        }
        string? timestamp = null;
        var candidates = new List<string>();
        foreach (var part in header.Split(','))
        {
            var trimmed = SigningText.TrimSpaces(part);
            var equals = trimmed.IndexOf('=');
            if (equals < 0)
            {
                continue;
            }
            var name = trimmed.Substring(0, equals);
            var value = trimmed.Substring(equals + 1);
            if (name == "t")
            {
                timestamp = value;
            }
            else if (name == "v1")
            {
                candidates.Add(value);
            }
        }
        if (timestamp is null || !Timestamp.IsMatch(timestamp) || candidates.Count == 0)
        {
            return "malformed_signature";
        }
        // Five minutes either way, always: the time check can't be turned off
        if (Math.Abs(nowSeconds - long.Parse(timestamp, CultureInfo.InvariantCulture)) > ToleranceSeconds)
        {
            return "timestamp_outside_tolerance";
        }
        var expected = SigningBytes.Utf8(SigningBytes.HexEncode(SigningBytes.HmacSha256(SigningBytes.Utf8(requestKey), SigningBytes.Concat(SigningBytes.Utf8(timestamp + "."), body))));
        var match = false;
        foreach (var candidate in candidates)
        {
            match |= SigningBytes.ConstantTimeEqual(expected, SigningBytes.Utf8(candidate));
        }
        return match ? null : "no_matching_signature";
    }

    /// <summary>An IP address as bytes (4 for IPv4, 16 for IPv6; a mapped IPv4 address comes back as 4), or null.</summary>
    public static byte[]? ReadIpAddress(string text)
    {
        var v4 = V4.Match(text);
        if (v4.Success)
        {
            var output = new byte[4];
            for (var i = 0; i < 4; i++)
            {
                var part = v4.Groups[i + 1].Value;
                var value = int.Parse(part, CultureInfo.InvariantCulture);
                if (value > 255 || (part.Length > 1 && part[0] == '0'))
                {
                    return null;
                }
                output[i] = (byte)value;
            }
            return output;
        }
        var address = text;
        if (address.Length >= 2 && address[0] == '[' && address[address.Length - 1] == ']')
        {
            address = address.Substring(1, address.Length - 2);
        }
        var zone = address.IndexOf('%');
        if (zone >= 0)
        {
            address = address.Substring(0, zone);
        }
        if (!V6Characters.IsMatch(address))
        {
            return null;
        }
        var tail = new List<int>();
        var lastColon = address.LastIndexOf(':');
        if (address.IndexOf('.') >= 0)
        {
            if (lastColon < 0)
            {
                return null;
            }
            var embedded = ReadIpAddress(address.Substring(lastColon + 1));
            if (embedded is null || embedded.Length != 4)
            {
                return null;
            }
            tail.Add((embedded[0] << 8) | embedded[1]);
            tail.Add((embedded[2] << 8) | embedded[3]);
            address = address.Substring(0, lastColon + 1);
            if (!address.EndsWith("::", StringComparison.Ordinal))
            {
                address = address.Substring(0, address.Length - 1);
            }
        }
        var halves = Js.Split(address, "::");
        if (halves.Length > 2)
        {
            return null;
        }
        var head = Groups(halves[0]);
        var rest = halves.Length == 2 ? Groups(halves[1]) : [];
        if (head is null || rest is null)
        {
            return null;
        }
        var total = head.Count + rest.Count + tail.Count;
        if (halves.Length == 2 ? total > 7 : total != 8)
        {
            return null;
        }
        var all = head.Concat(Enumerable.Repeat(0, 8 - total)).Concat(rest).Concat(tail).ToList();
        var bytes = new byte[16];
        for (var i = 0; i < 8; i++)
        {
            bytes[i * 2] = (byte)(all[i] >> 8);
            bytes[i * 2 + 1] = (byte)(all[i] & 255);
        }
        if (bytes.Take(10).All(b => b == 0) && bytes[10] == 255 && bytes[11] == 255)
        {
            return SigningBytes.Slice(bytes, 12, 16);
        }
        return bytes;
    }

    private static List<int>? Groups(string part)
    {
        var output = new List<int>();
        if (part.Length == 0)
        {
            return output;
        }
        foreach (var group in part.Split(':'))
        {
            if (!Group.IsMatch(group))
            {
                return null;
            }
            output.Add(int.Parse(group, NumberStyles.HexNumber, CultureInfo.InvariantCulture));
        }
        return output;
    }

    /// <summary>Reads an address range, or null.</summary>
    public static AddressRange? ReadAddressRange(string text)
    {
        var slash = text.IndexOf('/');
        var address = ReadIpAddress(slash < 0 ? text : text.Substring(0, slash));
        if (address is null)
        {
            return null;
        }
        var size = address.Length * 8;
        var bits = slash < 0 ? size : Bits.IsMatch(text.Substring(slash + 1)) ? int.Parse(text.Substring(slash + 1), CultureInfo.InvariantCulture) : -1;
        return bits < 0 || bits > size ? null : new AddressRange(address, bits);
    }

    private static bool InRange(byte[] address, AddressRange range)
    {
        if (address.Length != range.Address.Length)
        {
            return false;
        }
        for (var bit = 0; bit < range.Bits; bit += 8)
        {
            var width = Math.Min(8, range.Bits - bit);
            var mask = (0xff << (8 - width)) & 0xff;
            if ((address[bit >> 3] & mask) != (range.Address[bit >> 3] & mask))
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>The address a request came from: the connection's, or the n-th from the right of <c>X-Forwarded-For</c>.</summary>
    public static string? ClientAddress(string? remoteAddress, string? forwardedFor, int trustedProxies)
    {
        if (trustedProxies <= 0)
        {
            return remoteAddress;
        }
        var entries = (forwardedFor ?? string.Empty).Split(',').Select(SigningText.TrimSpaces).Where(e => e.Length > 0).ToList();
        var index = entries.Count - trustedProxies;
        return index >= 0 && index < entries.Count ? entries[index] : null;
    }

    /// <summary>True when the address is inside one of the ranges.</summary>
    public static bool AddressAllowed(string? address, IEnumerable<AddressRange> ranges)
    {
        var bytes = address is null ? null : ReadIpAddress(address);
        return bytes is not null && ranges.Any(r => InRange(bytes, r));
    }
}

/// <summary>
/// What a renewal brings with it: the documents it renews, as they were signed, and their signatures.
/// <c>Documents[i]</c> is what the request's document <c>i</c> renews; <c>Signatures[i]</c> are signatures of it.
/// </summary>
internal sealed record SigningRenews(IReadOnlyList<string> Documents, IReadOnlyList<IReadOnlyList<DocumentSignature>> Signatures);
