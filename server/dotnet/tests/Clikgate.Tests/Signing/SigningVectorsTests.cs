using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Signing;
using Xunit;
using static Clikgate.Tests.Signing.Vectors;

namespace Clikgate.Tests.Signing;

/// <summary>
/// Runs every vector file of <c>server/conformance/vectors/signing</c> against this port, the way every port does. The
/// same cases pass in every server SDK and in the standalone service.
/// </summary>
public class SigningVectorsTests
{
    private static string CodeOf(Action run)
    {
        try
        {
            run();
            return "accepted";
        }
        catch (CanonicalException e)
        {
            return e.Code;
        }
        catch (KeyException e)
        {
            return e.Code;
        }
        catch (Exception e)
        {
            return "threw " + e;
        }
    }

    private static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text);

    [Fact]
    public void DataTablesAreTheVectorFiles()
    {
        Assert.Equal(FileBytes("data.json"), TextData.Resource("data.json"));
        Assert.Equal(FileBytes("fold.json"), TextData.Resource("fold.json"));
    }

    private static string FromHexCodePoints(string text) => string.Concat(text.Split(' ').Select(h => char.ConvertFromUtf32(int.Parse(h, NumberStyles.HexNumber, CultureInfo.InvariantCulture))));

    [Fact]
    public void DataAndFold()
    {
        // The tables this port uses are these files, embedded as they are. Here what is made from them is held to them
        var t = new Cases("data.json");
        var f = new Cases("fold.json");
        var data = Load("data.json");
        var fold = Load("fold.json");
        var tables = TextData.Instance;
        t.Equal(data["unicode_version"], tables.UnicodeVersion, "unicode version");
        t.Equal(data["table_version"], tables.TableVersion, "table version");
        t.Equal((string)data["unicode_version"]! + "-" + Convert.ToString(data["table_version"], CultureInfo.InvariantCulture), Signer.Tables, "tables");
        f.Equal(data["unicode_version"], fold["unicode_version"], "fold unicode version");
        f.Equal(data["table_version"], fold["table_version"], "fold table version");
        f.Equal(Arr(fold["remove"]).Count, tables.FoldRemove.Length, "remove");
        var map = Obj(fold["map"]);
        f.Equal((long)map.Count, (long)tables.FoldMap.Count, "map size");
        foreach (var e in map)
        {
            var expected = FromHexCodePoints((string)e.Value!);
            var from = int.Parse(e.Key, NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            f.Equal(expected, tables.FoldMap.TryGetValue(from, out var mapped) ? mapped : null, "map " + e.Key);
            // Folding a folded text changes nothing
            f.Equal(expected, TextRules.Fold(expected), "fold of folded " + e.Key);
        }
        foreach (var item in List(fold, "samples"))
        {
            f.Equal(Get(item, "folded"), TextRules.Fold((string)Get(item, "text")!), "sample " + Get(item, "text"));
        }
        t.Equal(data["value_secret_words"], TextRules.ValueSecretWords().Cast<object?>().ToList(), "value secret words");
        t.Equal(data["value_request_words"], TextRules.ValueRequestWords().Cast<object?>().ToList(), "value request words");
        t.Equal(data["value_contact_words"], TextRules.ValueContactWords().Cast<object?>().ToList(), "value contact words");
        // What a phone reads each letter of a value as
        foreach (var script in List(data, "value_letters"))
        {
            foreach (var range in Arr(script["ranges"]).Select(Obj))
            {
                var low = (int)(long)range["from"]!;
                var high = (int)(long)range["to"]!;
                var bases = Get(range, "bases") is List<object?> list ? list : null;
                for (var point = low; point <= high; point++)
                {
                    t.Equal(bases is null ? "." : bases[point - low], AppCheck.ValueLetterBase(point), "value letter U+" + point.ToString("x", CultureInfo.InvariantCulture));
                }
            }
        }
        t.Done();
        f.Done();
    }

    [Fact]
    public void Canonical()
    {
        var t = new Cases("canonical.json");
        var file = Load("canonical.json");
        foreach (var item in List(file, "valid"))
        {
            var value = Decode(Get(item, "value"));
            var text = (string)Get(item, "text")!;
            t.Equal(text, CanonicalJson.Write(value), "write " + Get(item, "name"));
            t.Equal(value, CanonicalJson.Read(text), "read " + Get(item, "name"));
            t.Equal(value, CanonicalJson.Read(Utf8(text)), "read bytes " + Get(item, "name"));
        }
        foreach (var item in List(file, "invalid"))
        {
            t.Equal(Get(item, "error"), CodeOf(() => CanonicalJson.Read((string)Get(item, "text")!)), "invalid " + Get(item, "name"));
        }
        foreach (var item in List(file, "invalid_bytes"))
        {
            var bytes = Convert.FromBase64String((string)item["bytes_base64"]!);
            t.Equal(Get(item, "error"), CodeOf(() => CanonicalJson.Read(bytes)), "invalid bytes " + Get(item, "name"));
        }
        foreach (var item in List(file, "sizes"))
        {
            var text = "\"" + new StringBuilder().Insert(0, (string)Get(item, "unit")!, (int)(long)Get(item, "times")!) + "\"";
            t.Equal(Get(item, "error") ?? "accepted", CodeOf(() => CanonicalJson.Read(text)), "size " + Get(item, "name"));
        }
        foreach (var item in List(file, "byte_sizes"))
        {
            var bytes = Enumerable.Repeat((byte)(long)Get(item, "byte")!, (int)(long)Get(item, "times")!).ToArray();
            t.Equal(Get(item, "error"), CodeOf(() => CanonicalJson.Read(bytes)), "byte size " + Get(item, "name"));
        }
        foreach (var item in List(file, "numbers"))
        {
            t.Equal(Get(item, "canonical"), CanonicalJson.IsCanonicalNumber((string)Get(item, "literal")!), "number " + Get(item, "literal"));
        }
        var special = new Dictionary<string, object>(StringComparer.Ordinal)
        {
            ["NaN"] = double.NaN,
            ["Infinity"] = double.PositiveInfinity,
            ["-0"] = -0.0,
            ["0.30000000000000004"] = 0.1 + 0.2,
            ["9007199254740992"] = 9007199254740992.0,
        };
        foreach (var item in List(file, "writer_refuses"))
        {
            var raw = Get(item, "value");
            var value = raw is string ? raw : special[(string)Obj(raw)["$special"]!];
            t.Equal(Get(item, "error"), CodeOf(() => CanonicalJson.Write(new Dictionary<string, object?>(StringComparer.Ordinal) { ["value"] = value })), "writer refuses " + Get(item, "name"));
        }
        t.Done();
    }

    [Fact]
    public void Keys()
    {
        var t = new Cases("keys.json");
        var file = Load("keys.json");
        var scanning = new Regex("^" + (string)file["secret_scanning_pattern"]! + "\\z");
        foreach (var item in List(file, "keys"))
        {
            var name = (string)Get(item, "name")!;
            var secret = SigningKeys.MakeSecretKey(Role((string)Get(item, "role")!), Algorithm((string)Get(item, "algorithm")!), Hex((string)Get(item, "secret_hex")!));
            var text = Join(Get(item, "secret_parts"));
            t.Check(scanning.IsMatch(text), "secret scanning pattern " + name);
            t.Equal(text, SigningKeys.FormatSecretKey(secret), "format " + name);
            t.Check(SigningKeys.ParseSecretKey(text).Equals(secret), "parse secret " + name);
            var publicKey = SigningKeys.PublicKeyOf(secret);
            t.Equal(Get(item, "public_hex"), SigningBytes.HexEncode(publicKey.GetBytes()), "public bytes " + name);
            t.Equal(Get(item, "public"), publicKey.Text, "public text " + name);
            t.Equal(Get(item, "key_id"), publicKey.KeyId, "key id " + name);
            t.Check(SigningKeys.ParsePublicKey((string)Get(item, "public")!).Equals(SigningKeys.MakePublicKey(Role((string)Get(item, "role")!), Algorithm((string)Get(item, "algorithm")!), Hex((string)Get(item, "public_hex")!))), "parse public " + name);
        }
        foreach (var item in List(file, "invalid_secret"))
        {
            t.Equal(Get(item, "error"), CodeOf(() => SigningKeys.ParseSecretKey(Join(Get(item, "text_parts")))), "invalid secret " + Get(item, "name"));
        }
        foreach (var item in List(file, "invalid_public"))
        {
            t.Equal(Get(item, "error"), CodeOf(() => SigningKeys.ParsePublicKey(Join(Get(item, "text_parts")))), "invalid public " + Get(item, "name"));
        }
        t.Done();
    }

    [Fact]
    public async Task SignaturesAsync()
    {
        var t = new Cases("signatures.json");
        var file = Load("signatures.json");
        foreach (var item in List(file, "signing_inputs"))
        {
            t.Equal(Get(item, "signing_input"), Encoding.UTF8.GetString(Signatures.SigningInput((string)Get(item, "purpose")!, (string)Get(item, "key_id")!, Utf8((string)Get(item, "document")!))), "signing input");
        }
        foreach (var item in List(file, "signed"))
        {
            var k = KeyNamed((string)Get(item, "key")!);
            var purpose = (string)Get(item, "purpose")!;
            var document = Utf8((string)Get(item, "document")!);
            var made = await Signatures.SignAsync(k.SigningKey, purpose, document, CancellationToken.None);
            if (Get(item, "deterministic") is true)
            {
                t.Equal(Get(item, "signature"), made.ToMap(), "deterministic signature " + k.Name);
            }
            t.Check(Signatures.Verify(k.PublicKey, purpose, document, made), "verify made " + k.Name);
            t.Check(Signatures.Verify(k.PublicKey, purpose, document, DocumentSignature.From(Get(item, "signature"))), "verify given " + k.Name);
        }
        foreach (var item in List(file, "verify"))
        {
            t.Equal(Get(item, "valid"), Signatures.Verify(SigningKeys.ParsePublicKey((string)Get(item, "public_key")!), (string)Get(item, "purpose")!, Utf8((string)Get(item, "document")!), DocumentSignature.From(Get(item, "signature"))), "verify " + Get(item, "name"));
        }
        foreach (var item in List(file, "ecdsa_der"))
        {
            var raw = Signatures.EcdsaDerToRaw(Hex((string)Get(item, "der_hex")!));
            t.Equal(Get(item, "raw_hex"), raw is null ? null : SigningBytes.HexEncode(raw), "der " + Get(item, "name"));
            if (raw is not null)
            {
                t.Equal(Get(item, "der_hex"), SigningBytes.HexEncode(Signatures.EcdsaRawToDer(raw)), "raw to der " + Get(item, "name"));
            }
        }
        foreach (var item in List(file, "low_s"))
        {
            t.Equal(Get(item, "low_s_hex"), SigningBytes.HexEncode(SigningKeys.LowS(Hex((string)Get(item, "signature_hex")!))), "low s");
        }
        var ed = Obj(file["raw_ed25519"]);
        var provider = SigningCrypto.Provider;
        t.Check(provider is not null, "an Ed25519 provider");
        if (provider is not null)
        {
            t.Equal(ed["public_hex"], SigningBytes.HexEncode(provider.Ed25519PublicKey(Hex((string)ed["seed_hex"]!))), "RFC 8032 public key");
            t.Equal(ed["signature_hex"], SigningBytes.HexEncode(provider.Ed25519Sign(Hex((string)ed["seed_hex"]!), Hex((string)ed["message_hex"]!))), "RFC 8032 signature");
        }
        var p = Obj(file["raw_p256"]);
        t.Equal(p["public_hex"], SigningBytes.HexEncode(SigningCrypto.P256Public(Hex((string)p["scalar_hex"]!))), "RFC 6979 public key");
        t.Check(SigningCrypto.P256Verify(Hex((string)p["public_hex"]!), Utf8((string)p["message"]!), Hex((string)p["signature_hex"]!)), "RFC 6979 signature verifies");
        if (provider is not null)
        {
            t.Equal(p["public_hex"], SigningBytes.HexEncode(provider.P256PublicKey(Hex((string)p["scalar_hex"]!))!), "P-256 public key through the provider");
        }
        t.Done();
    }

    private static object? Problem<T>(DocumentRead<T> read)
        where T : class => read.Ok ? null : read.Problem!.ToMap();

    [Fact]
    public void DocumentsFile()
    {
        var t = new Cases("documents.json");
        var file = Load("documents.json");
        foreach (var item in List(file, "messages"))
        {
            t.Equal(Get(item, "text"), CanonicalJson.Write(Decode(Get(item, "document"))), "write " + Get(item, "name"));
            t.Check(Documents.ReadMessage((string)Get(item, "text")!).Ok, "read " + Get(item, "name"));
        }
        foreach (var item in List(file, "invalid_messages"))
        {
            t.Equal(Get(item, "problem"), Problem(Documents.ReadMessage((string)Get(item, "text")!)), "invalid " + Get(item, "name"));
        }
        foreach (var item in List(file, "request_messages"))
        {
            t.Equal(Get(item, "problem"), Problem(Documents.ReadMessage((string)Get(item, "text")!, true)), "request message " + Get(item, "name"));
        }
        foreach (var item in List(file, "signed_previews"))
        {
            t.Equal(Get(item, "signed"), Documents.PreviewWithEnd((string)Get(item, "text")!, (long)Get(item, "not_after")!), "signed preview");
        }
        foreach (var item in List(file, "revocations"))
        {
            t.Equal(Get(item, "problem"), Problem(Documents.ReadRevocation((string)Get(item, "text")!)), "revocation " + Get(item, "name"));
        }
        foreach (var item in List(file, "setup_checks"))
        {
            t.Equal(Get(item, "problem"), Problem(Documents.ReadSetupCheck((string)Get(item, "text")!)), "setup check " + Get(item, "name"));
        }
        foreach (var item in List(file, "digests"))
        {
            t.Equal(item["documents_sha256"], Documents.DocumentsDigest(Strings(Get(item, "documents"))), "digest");
        }
        t.Done();
    }

    [Fact]
    public void BrowserKeygen()
    {
        var t = new Cases("browser-keygen.json");
        var file = Load("browser-keygen.json");
        foreach (var item in List(file, "encode"))
        {
            var role = Role((string)Get(item, "role")!);
            var algorithm = Algorithm((string)Get(item, "algorithm")!);
            var secret = SigningKeys.MakeSecretKey(role, algorithm, Hex((string)Get(item, "secret_hex")!));
            var publicKey = SigningKeys.MakePublicKey(role, algorithm, Hex((string)Get(item, "public_hex")!));
            t.Equal(Join(Get(item, "secret_parts")), SigningKeys.FormatSecretKey(secret), "secret " + Get(item, "role"));
            t.Equal(Get(item, "public"), publicKey.Text, "public " + Get(item, "role"));
            t.Equal(Get(item, "key_id"), publicKey.KeyId, "key id " + Get(item, "role"));
            t.Equal(Get(item, "public"), SigningKeys.PublicKeyOf(secret).Text, "public of secret " + Get(item, "role"));
        }
        foreach (var item in List(file, "read_public_key"))
        {
            object? result;
            try
            {
                var read = SigningKeys.ParsePublicKey(Join(Get(item, "text_parts")));
                result = new Dictionary<string, object?>(StringComparer.Ordinal) { ["role"] = read.Role.Wire(), ["algorithm"] = read.Algorithm.Wire(), ["key_id"] = read.KeyId };
            }
            catch (KeyException)
            {
                result = null;
            }
            t.Equal(Get(item, "result"), result, "read public " + Get(item, "name"));
        }
        t.Done();
    }

    [Fact]
    public void Text()
    {
        var t = new Cases("text.json");
        var file = Load("text.json");
        foreach (var item in List(file, "fold"))
        {
            t.Equal(Get(item, "folded"), TextRules.Fold((string)Get(item, "text")!), "fold " + Get(item, "text"));
        }
        foreach (var item in List(file, "set_apart"))
        {
            var text = (string)Get(item, "text")!;
            t.Equal(Get(item, "apart"), TextRules.CapitalsApart(text), "set apart " + text);
            t.Equal(Get(item, "folded"), TextRules.Fold((string)Get(item, "apart")!, true), "folded apart " + text);
        }
        foreach (var item in List(file, "directions"))
        {
            t.Equal(Get(item, "direction"), TextRules.TextDirection((string)Get(item, "text")!), "direction " + SigningJson.Stringify(Get(item, "text")));
        }
        var everything = TextRules.MakeSecretRequestRules(Strings(Load("data.json")["request_languages"]), [], []);
        var none = TextRules.MakeWordList([], []);
        foreach (var item in List(file, "secret_requests"))
        {
            t.Equal(Get(item, "found"), TextRules.SecretRequests((string)Get(item, "text")!, everything, none).Cast<object?>().ToList(), "secret request " + Get(item, "text"));
        }
        foreach (var item in List(file, "secret_requests_tuned"))
        {
            var rules = TextRules.MakeSecretRequestRules(Strings(Get(item, "languages")), Strings(Get(item, "secret_words")), Strings(Get(item, "request_words")));
            t.Equal(Get(item, "found"), TextRules.SecretRequests((string)Get(item, "text")!, rules, TextRules.MakeWordList([], Strings(Get(item, "allowed_phrases")))).Cast<object?>().ToList(), "tuned " + Get(item, "name"));
        }
        foreach (var item in List(file, "blocked_words"))
        {
            t.Equal(Get(item, "found"), TextRules.BlockedWords((string)Get(item, "text")!, TextRules.MakeWordList(Strings(Get(item, "blocked_words")), Strings(Get(item, "allowed_phrases")))).Cast<object?>().ToList(), "blocked " + Get(item, "text"));
        }
        foreach (var item in List(file, "contact_details"))
        {
            var found = TextRules.ContactDetails((string)Get(item, "text")!, TextRules.MakeContactAllowances(Strings(Get(item, "allow")), Strings(Get(item, "domains"))))
                .Select(f => (object?)new Dictionary<string, object?>(StringComparer.Ordinal) { ["kind"] = f.Kind, ["value"] = f.Value }).ToList();
            t.Equal(Get(item, "found"), found, "contact " + Get(item, "text"));
        }
        foreach (var item in List(file, "placeholders"))
        {
            t.Equal(Get(item, "found"), TextRules.PlaceholdersIn((string)Get(item, "text")!).Cast<object?>().ToList(), "placeholders " + Get(item, "text"));
        }
        foreach (var item in List(file, "display_orders"))
        {
            var orders = TextRules.ShownOrders((string)Get(item, "text")!);
            t.Equal(Get(item, "from_left"), orders.FromLeft.Cast<object?>().ToList(), "from left " + SigningJson.Stringify(Get(item, "text")));
            t.Equal(Get(item, "from_right"), orders.FromRight.Cast<object?>().ToList(), "from right " + SigningJson.Stringify(Get(item, "text")));
        }
        foreach (var item in List(file, "joined_placeholders"))
        {
            t.Equal(Get(item, "joined"), TextRules.JoinedPlaceholders(TextRules.Fold((string)Get(item, "text")!)).Cast<object?>().ToList(), "joined " + Get(item, "text"));
        }
        foreach (var item in List(file, "filled_in"))
        {
            var fallbacks = Obj(Get(item, "fallbacks")).ToDictionary(e => e.Key, e => (string)e.Value!, StringComparer.Ordinal);
            t.Equal(Get(item, "shown"), TextRules.WithFallbacks((string)Get(item, "text")!, fallbacks), "filled in " + Get(item, "text"));
        }
        t.Done();
    }

    private static List<object?> Found(List<ContactFinding> found) =>
        found.Select(f => (object?)new Dictionary<string, object?>(StringComparer.Ordinal) { ["kind"] = f.Kind, ["value"] = f.Value }).ToList();

    [Fact]
    public void Corpus()
    {
        var t = new Cases("corpus.json");
        var file = Load("corpus.json");
        var settings = Obj(file["settings"]);
        var requests = TextRules.MakeSecretRequestRules(Strings(settings["languages"]), Strings(settings["secret_words"]), Strings(settings["request_words"]));
        var lists = TextRules.MakeWordList(Strings(settings["blocked_words"]), Strings(settings["allowed_phrases"]));
        var allow = TextRules.MakeContactAllowances(Strings(settings["contact_details"]), Strings(settings["domains"]));
        foreach (var item in List(file, "texts"))
        {
            var text = (string)Get(item, "text")!;
            var shown = SigningJson.Stringify(text);
            var direction = TextRules.TextDirection(text);
            t.Equal(Get(item, "direction"), direction, "direction " + shown);
            t.Equal(Get(item, "joined_placeholders"), TextRules.JoinedPlaceholders(TextRules.Fold(text)).Cast<object?>().ToList(), "joined " + shown);
            // A text that hides the order it is read in is refused, and no other rule looks at it
            if (direction == "refused")
            {
                continue;
            }
            t.Equal(Get(item, "secret_requests"), TextRules.SecretRequests(text, requests, lists).Cast<object?>().ToList(), "secret requests " + shown);
            t.Equal(Get(item, "blocked_words"), TextRules.BlockedWords(text, lists).Cast<object?>().ToList(), "blocked words " + shown);
            t.Equal(Get(item, "contact_details"), Found(TextRules.ContactDetails(text, allow)), "contact details " + shown);
        }
        foreach (var item in List(file, "values"))
        {
            t.Equal(Get(item, "accepted"), AppCheck.AcceptPlaceholderValue((string)Get(item, "name")!, (string)Get(item, "value")!), "value " + Get(item, "name") + " " + SigningJson.Stringify(Get(item, "value")));
        }
        var everything = TextRules.MakeSecretRequestRules(Strings(Load("data.json")["request_languages"]), [], []);
        var none = TextRules.MakeWordList([], []);
        var nothing = TextRules.MakeContactAllowances([], []);
        foreach (var item in List(file, "edges"))
        {
            var text = (string)Get(item, "text")!;
            var name = "edge " + Get(item, "name");
            switch (Get(item, "rule"))
            {
                case "secret_requests":
                    t.Equal(Get(item, "found"), TextRules.SecretRequests(text, everything, none).Cast<object?>().ToList(), name);
                    break;
                case "blocked_words":
                    t.Equal(Get(item, "found"), TextRules.BlockedWords(text, TextRules.MakeWordList(Strings(Get(item, "blocked_words")), [])).Cast<object?>().ToList(), name);
                    break;
                case "contact_details":
                    t.Equal(Get(item, "found"), Found(TextRules.ContactDetails(text, nothing)), name);
                    break;
                default:
                    t.Check(false, "an edge of an unknown rule: " + Get(item, "rule"));
                    break;
            }
        }
        t.Done();
    }

    [Fact]
    public void AddressesFile()
    {
        var t = new Cases("addresses.json");
        var file = Load("addresses.json");
        foreach (var item in List(file, "web"))
        {
            var read = Addresses.ReadWebAddress((string)Get(item, "address")!);
            t.Equal(Get(item, "read") ?? Get(item, "problem"), read.Ok ? read.Value!.ToMap() : read.Problem, "web " + Get(item, "address"));
        }
        foreach (var item in List(file, "app_paths"))
        {
            var read = Addresses.ReadAppPath((string)Get(item, "path")!);
            t.Equal(Get(item, "read") ?? Get(item, "problem"), read.Ok ? read.Value!.ToMap() : read.Problem, "app path " + Get(item, "path"));
        }
        foreach (var item in List(file, "app_links"))
        {
            var link = (string)Get(item, "link")!;
            t.Equal(Get(item, "scheme"), Addresses.SchemeOf(link), "scheme " + link);
            var read = Addresses.ReadAppLink(link);
            t.Equal(Get(item, "read") ?? Get(item, "problem"), read.Ok ? read.Value!.ToMap() : read.Problem, "app link " + link);
        }
        var domains = Strings(file["domain_patterns"]).Select(p => Addresses.ReadDomainPattern(p)!).ToList();
        foreach (var item in List(file, "domains"))
        {
            t.Equal(Get(item, "allowed"), Addresses.DomainAllowed((string)Get(item, "host")!, domains), "domain " + Get(item, "host"));
        }
        foreach (var item in Strings(file["invalid_domain_patterns"]))
        {
            t.Check(Addresses.ReadDomainPattern(item) is null, "invalid domain pattern " + item);
        }
        var patterns = Strings(file["path_patterns"]).Select(p => Addresses.ReadPathPattern(p)!).ToList();
        foreach (var item in List(file, "path_matches"))
        {
            var path = Addresses.ReadAppPath((string)Get(item, "path")!);
            t.Check(path.Ok, "path reads " + Get(item, "path"));
            var names = Addresses.PathParameters(path.Value!.Segments, patterns);
            t.Equal(Get(item, "parameters"), names?.Cast<object?>().ToList(), "path match " + Get(item, "path"));
        }
        foreach (var item in Strings(file["invalid_path_patterns"]))
        {
            t.Check(Addresses.ReadPathPattern(item) is null, "invalid path pattern " + item);
        }
        foreach (var item in List(file, "action_patterns"))
        {
            t.Equal(Get(item, "read"), Addresses.ReadActionPattern((string)Get(item, "pattern")!)?.ToMap(), "action pattern " + Get(item, "pattern"));
        }
        foreach (var item in List(file, "service_addresses"))
        {
            var read = Addresses.ReadServiceAddress((string)Get(item, "address")!);
            var shown = read.Ok
                ? new Dictionary<string, object?>(StringComparer.Ordinal) { ["host"] = read.Value!.Host, ["port"] = read.Value.Port is int port ? (long)port : null, ["path"] = read.Value.Path }
                : null;
            t.Equal(Get(item, "read"), shown, "service address " + Get(item, "address"));
        }
        foreach (var item in List(file, "shared_suffixes"))
        {
            t.Equal(Get(item, "shared"), Addresses.IsSharedSuffix((string)Get(item, "host")!), "shared suffix " + Get(item, "host"));
        }
        foreach (var item in List(file, "clikgate_link_hosts"))
        {
            t.Equal(Get(item, "clikgate_link_host"), Addresses.IsClikgateLinkHost((string)Get(item, "host")!), "clikgate link host " + Get(item, "host"));
        }
        t.Done();
    }

    [Fact]
    public void Rules()
    {
        var t = new Cases("rules.json");
        var file = Load("rules.json");
        foreach (var item in List(file, "settings"))
        {
            try
            {
                t.Equal(Get(item, "settings"), SigningRules.Parse((string)Get(item, "yaml")!).Summary(), "settings " + Get(item, "name"));
            }
            catch (Exception e)
            {
                t.Check(false, "settings " + Get(item, "name") + " threw " + e.Message);
            }
        }
        t.Equal(file["defaults"], SigningRules.BuiltIn().Summary(), "defaults");
        foreach (var item in List(file, "invalid_settings_bytes"))
        {
            long? line = null;
            try
            {
                SigningRules.Parse(Convert.FromBase64String((string)Get(item, "bytes_base64")!));
            }
            catch (RulesException e)
            {
                line = e.Line;
            }
            catch (Exception)
            {
                line = -1;
            }
            t.Equal(Get(item, "error_line"), line, "settings bytes " + Get(item, "name"));
        }
        foreach (var item in List(file, "settings_in_code"))
        {
            try
            {
                var read = SigningRules.FromMap(Obj(Get(item, "settings")));
                t.Equal(Get(item, "digest"), read.Source, "settings in code digest " + Get(item, "name"));
                t.Equal(Get(item, "read"), read.Summary(), "settings in code " + Get(item, "name"));
            }
            catch (Exception e)
            {
                t.Check(false, "settings in code " + Get(item, "name") + " threw " + e.Message);
            }
        }
        foreach (var item in List(file, "invalid_settings_in_code"))
        {
            var given = Obj(Get(item, "settings"));
            if (Get(given, "keys") is Dictionary<string, object?> keys && keys.ContainsKey("live_parts"))
            {
                given = new Dictionary<string, object?>(StringComparer.Ordinal) { ["keys"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["live"] = Join(keys["live_parts"]) } };
            }
            string? message = null;
            try
            {
                SigningRules.FromMap(given);
            }
            catch (RulesException e)
            {
                message = e.Message;
            }
            t.Equal(Get(item, "error"), message, "invalid settings in code " + Get(item, "name"));
        }
        foreach (var item in List(file, "redacted_messages"))
        {
            t.Equal(Get(item, "redacted"), SigningRules.Redact(Join(Get(item, "message_parts"))), "redacted");
        }
        foreach (var item in List(file, "invalid_settings"))
        {
            var yaml = Get(item, "yaml") as string ?? Join(Get(item, "yaml_parts"));
            try
            {
                SigningRules.Parse(yaml);
                t.Check(false, "invalid settings " + Get(item, "name") + " were accepted");
            }
            catch (RulesException e)
            {
                t.Equal(Get(item, "error"), new Dictionary<string, object?>(StringComparer.Ordinal) { ["line"] = (long)e.Line, ["message"] = e.Message }, "invalid settings " + Get(item, "name"));
            }
        }
        foreach (var item in List(file, "delivery_settings"))
        {
            foreach (var read in new[] { SigningRules.Parse((string)Get(item, "yaml")!), Get(item, "settings_in_code") is null ? SigningRules.BuiltIn() : SigningRules.FromMap(Obj(Get(item, "settings_in_code"))) })
            {
                var delivery = new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["max_per_day"] = (long)read.MaxPerDay,
                    ["max_per_week"] = (long)read.MaxPerWeek,
                    ["max_overlays_per_session"] = (long)read.MaxOverlaysPerSession,
                    ["allow_quiet_defaults_off"] = read.AllowQuietDefaultsOff,
                };
                t.Equal(Get(item, "delivery"), delivery, "delivery " + Get(item, "name"));
            }
        }
        foreach (var item in List(file, "checks"))
        {
            var read = Documents.ReadMessage((string)Get(item, "document")!);
            t.Check(read.Ok, "check document reads " + Get(item, "name"));
            if (!read.Ok)
            {
                continue;
            }
            var rules = Get(item, "settings") is string settings ? SigningRules.Parse(settings) : SigningRules.BuiltIn();
            var reasons = MessageChecks.Check(read.Document!, rules, 0, Get(item, "enforce") is true, Arr(Get(item, "link_domains")).OfType<string>().ToList());
            t.Equal(Get(item, "reasons"), reasons.Select(r => (object?)r.ToMap()).ToList(), "check " + Get(item, "name"));
        }
        t.Done();
    }

    /// <summary>What the approval callback of a case answers: see the description of requests.json.</summary>
    private static ApprovalAnswer AnswerFor(string answer, ApprovalView view) => answer switch
    {
        "approved" => view.Approve(view.DocumentsSha256, "ngozi@payease.com"),
        "refused" => view.Refuse(view.DocumentsSha256, "ngozi@payease.com"),
        "approved_earlier_for_other_documents" => view.Approve(new string('0', 64), "ngozi@payease.com"),
        "approved_with_no_hash" => view.Approve(null, "ngozi@payease.com"),
        "approved_without_the_documents" => ApprovalAnswer.Bare("approved"),
        "approved_for_other_documents" => ApprovalAnswer.Approved(new string('0', 64)),
        "pending" => ApprovalAnswer.Pending(),
        _ => ApprovalAnswer.Bare(answer),
    };

    internal static async Task<Signer> SignerAsync(Dictionary<string, object?> spec, long now, Action<SigningOptions>? more = null)
    {
        // The clock reads the case's "now" until the approver is asked, and "now_at_signing" from then on, when the
        // case has one: the approver may take its time
        long[] clock = [now];
        var options = new SigningOptions
        {
            LiveSigningKeys = Pick(Get(spec, "key")),
            BackupSigningKeys = Pick(Get(spec, "backup_key")),
            TestSigningKeys = Pick(Get(spec, "test_key")),
            Now = () => clock[0] * 1000,
            Env = _ => null,
            Sdk = "vectors",
        };
        if (Get(spec, "settings") is string settings)
        {
            options.Rules = SigningRules.Parse(settings);
        }
        if (Get(spec, "approve") is string answer)
        {
            options.Approve = view =>
            {
                if (Get(spec, "now_at_signing") is long atSigning)
                {
                    clock[0] = atSigning;
                }
                return Task.FromResult(AnswerFor(answer, view));
            };
        }
        more?.Invoke(options);
        return await Signer.CreateAsync(options) ?? throw new InvalidOperationException("signing is off");
    }

    private static byte[] BodyOf(Dictionary<string, object?> request)
    {
        if (Get(request, "body_filler") is Dictionary<string, object?> filler)
        {
            return Enumerable.Repeat((byte)(long)filler["byte"]!, (int)(long)filler["times"]!).ToArray();
        }
        if (Get(request, "body_base64") is string base64)
        {
            return Convert.FromBase64String(base64);
        }
        return Utf8((string)request["body"]!);
    }

    [Fact]
    public async Task RequestsAsync()
    {
        var t = new Cases("requests.json");
        var file = Load("requests.json");
        foreach (var item in List(file, "cases"))
        {
            var name = (string)Get(item, "name")!;
            var spec = Obj(Get(item, "signer"));
            var signer = await SignerAsync(spec, (long)spec["now"]!);
            signer.NoteRevoked(Strings(spec["revoked_key_ids"]));
            var modes = Get(spec, "modes") is List<object?> m ? m.Select(x => (string)x!).ToList() : null;
            foreach (var id in Strings(spec["earlier_request_ids"]))
            {
                var copy = new Dictionary<string, object?>(Obj(Get(item, "request")), StringComparer.Ordinal) { ["id"] = id };
                await signer.HandleAsync(copy, modes);
            }
            foreach (var earlier in Arr(Get(spec, "earlier_documents") ?? new List<object?>()))
            {
                var copy = new Dictionary<string, object?>(Obj(Get(item, "request")), StringComparer.Ordinal) { ["documents"] = earlier };
                await signer.HandleAsync(copy, modes);
            }
            var response = Obj(SigningJson.Parse((await signer.HandleAsync(Get(item, "request"), modes)).ToJson()));
            var expected = Obj(Get(item, "response"));
            if (Get(item, "deterministic") is true)
            {
                t.Equal(expected, response, "case " + name);
                continue;
            }
            // ECDSA: the signatures differ every time; everything else is the same, and both sets verify
            var a = new Dictionary<string, object?>(response, StringComparer.Ordinal) { ["signatures"] = null };
            var b = new Dictionary<string, object?>(expected, StringComparer.Ordinal) { ["signatures"] = null };
            t.Equal(b, a, "case " + name);
            // For a preview the signatures are for the text the answer carries: the document with its end written in
            var documents = Strings(Get(response, "signed_documents") ?? Obj(Get(item, "request"))["documents"]);
            foreach (var signatures in new[] { response["signatures"], expected["signatures"] })
            {
                var perDocument = Arr(signatures);
                for (var index = 0; index < perDocument.Count; index++)
                {
                    foreach (var one in Arr(perDocument[index]))
                    {
                        var s = DocumentSignature.From(one)!;
                        var publicKey = signer.PublicKeys().FirstOrDefault(k => k.KeyId == s.Kid);
                        var purpose = Get(Obj(Get(item, "request")), "purpose") switch
                        {
                            "setup_check" => "setup-check",
                            "settings" => "inapp-settings",
                            "withdraw" => "withdrawal",
                            _ => "inapp-message",
                        };
                        t.Check(publicKey is not null && Signatures.Verify(publicKey, purpose, Utf8(documents[index]), s), "signature verifies " + name);
                    }
                }
            }
        }
        foreach (var item in List(file, "startup_lines"))
        {
            var spec = Obj(Get(item, "signer"));
            // Settings read from a file are named by the file's path; settings given as text here stand for settings in code
            var signer = Get(spec, "settings_path") is string settingsPath
                ? await SignerAsync(new Dictionary<string, object?>(spec, StringComparer.Ordinal) { ["settings"] = null }, 0, o =>
                {
                    o.Rules = settingsPath;
                    o.ReadFile = _ => (string)spec["settings"]!;
                })
                : await SignerAsync(spec, 0);
            t.Equal(Get(item, "line"), signer.StartupLine(Get(item, "transport") as string), "startup line");
        }
        t.Check(Regex.IsMatch((string)file["route_request_key"]!, "^" + (string)file["request_key_pattern"]! + "\\z"), "request key pattern");
        foreach (var item in List(file, "route_signatures"))
        {
            t.Equal(Get(item, "problem"), RouteChecks.CheckRequestSignature(Utf8((string)Get(item, "body")!), Get(item, "header") as string, (string)Get(item, "request_key")!, (long)Get(item, "now")!), "route signature " + Get(item, "name"));
        }
        var now = (long)file["now"]!;
        var requestKey = (string)file["route_request_key"]!;
        var single = new Dictionary<string, object?>(StringComparer.Ordinal) { ["key"] = new List<object?> { "ed25519 live key 1" } };
        // Signing is off: no keys anywhere
        t.Check(await Signer.CreateAsync(new SigningOptions { Env = _ => null }) is null, "no keys, no signer");
        var routes = new Dictionary<string, SigningRoute>(StringComparer.Ordinal)
        {
            ["open"] = new(await SignerAsync(single, now, o => o.RequestKey = requestKey)),
            ["address_list"] = new(await SignerAsync(single, now, o =>
            {
                o.RequestKey = requestKey;
                o.AllowedIps = ["203.0.113.0/24", "2001:db8::/32"];
                o.TrustedProxies = 1;
            })),
            ["no_request_key"] = new(await SignerAsync(single, now)),
            ["off"] = new(null),
        };
        foreach (var item in List(file, "route"))
        {
            var request = Obj(Get(item, "request"));
            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (Get(request, "headers") is Dictionary<string, object?> h)
            {
                foreach (var e in h)
                {
                    headers[e.Key] = (string)e.Value!;
                }
            }
            var answer = await routes[(string)Get(item, "route")!].HandleAsync((string)request["method"]!, n => headers.TryGetValue(n, out var v) ? v : null, BodyOf(request), Get(request, "remote_address") as string);
            var body = Obj(SigningJson.Parse(answer.Body));
            var code = Get(body, "error") is Dictionary<string, object?> error ? error["code"] : null;
            t.Equal(new List<object?> { Get(item, "status"), Get(item, "error"), Get(item, "response_status") }, new List<object?> { (long)answer.Status, code, answer.Status == 200 ? body["status"] : null }, "route " + Get(item, "name"));
            t.Equal("no-store", answer.Headers["Cache-Control"], "route no-store " + Get(item, "name"));
        }
        var ranges = Strings(file["address_ranges"]).Select(r => RouteChecks.ReadAddressRange(r)!).ToList();
        foreach (var item in List(file, "addresses"))
        {
            t.Equal(Get(item, "allowed"), RouteChecks.AddressAllowed((string)Get(item, "address")!, ranges), "address " + Get(item, "address"));
        }
        foreach (var item in Strings(file["invalid_address_ranges"]))
        {
            t.Check(RouteChecks.ReadAddressRange(item) is null, "invalid range " + item);
        }
        foreach (var item in List(file, "client_addresses"))
        {
            t.Equal(Get(item, "address"), RouteChecks.ClientAddress(Get(item, "remote_address") as string, Get(item, "forwarded_for") as string, (int)(long)Get(item, "trusted_proxies")!), "client address");
        }
        foreach (var item in List(file, "key_lists"))
        {
            t.Equal(Get(item, "items"), Signer.SplitKeyList((string)Get(item, "value")!).Cast<object?>().ToList(), "key list " + SigningJson.Stringify(Get(item, "value")));
        }
        foreach (var item in List(file, "emails"))
        {
            t.Equal(Get(item, "accepted"), SigningRequest.IsEmail((string)Get(item, "email")!), "email " + SigningJson.Stringify(Get(item, "email")));
        }
        foreach (var item in List(file, "chat_texts"))
        {
            t.Equal(Get(item, "chat"), Approval.ChatText((string)Get(item, "text")!), "chat text " + SigningJson.Stringify(Get(item, "text")));
        }
        t.Done();
    }

    private static AppState StateOf(Dictionary<string, object?> spec)
    {
        var state = new AppState();
        state.Revoked.AddRange(Strings(spec["revoked_key_ids"]));
        foreach (var e in Obj(spec["versions"]))
        {
            state.Versions[e.Key] = (long)e.Value!;
        }
        if (Get(spec, "held") is Dictionary<string, object?> held)
        {
            state.Settings = held;
        }
        return state;
    }

    private static Dictionary<string, object?> StateAs(AppState state) => new(StringComparer.Ordinal)
    {
        ["revoked_key_ids"] = state.Revoked.Cast<object?>().ToList(),
        ["versions"] = state.Versions.ToDictionary(e => e.Key, e => (object?)e.Value, StringComparer.Ordinal),
    };

    private static Dictionary<string, object?> ResultAs(AppCheckResult result) => result.Ok
        ? new(StringComparer.Ordinal) { ["ok"] = true, ["key_id"] = result.KeyId }
        : new(StringComparer.Ordinal) { ["ok"] = false, ["failure"] = result.Failure };

    [Fact]
    public void VerificationAndRevocations()
    {
        var t = new Cases("verification.json");
        var file = Load("verification.json");
        foreach (var item in List(file, "cases"))
        {
            var state = StateOf(Obj(Get(item, "state")));
            var app = Obj(Get(item, "app"));
            var trust = new AppTrust(AppCheck.TrustedKeys(Strings(app["signing_keys"])), (string)app["mode"]!, (string)app["platform"]!, (string)app["identifier"]!);
            var paired = Get(item, "paired") is true;
            var previewId = Get(item, "preview_id") as string;
            var now = (long)Get(item, "now")!;
            var result = AppCheck.VerifyMessage(Get(item, "entry"), trust, state, now, paired, previewId);
            t.Equal(Get(item, "result"), ResultAs(result), "case " + Get(item, "name"));
            t.Equal(Get(item, "may_show"), result.Ok && AppCheck.MayShowNow(result.Document!, trust, now, paired), "may show " + Get(item, "name"));
            t.Equal(Get(item, "state_after"), StateAs(state), "state after " + Get(item, "name"));
        }
        var texts = new[] { "ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1" }.Select(n => KeyNamed(n).PublicKey.Text);
        var shared = new AppTrust(AppCheck.TrustedKeys(texts), "live", "android", "com.payease.app");
        var sequence = new AppState();
        foreach (var item in List(file, "manifests"))
        {
            t.Equal(Get(item, "results"), AppCheck.VerifyManifest(Obj(Get(item, "manifest")), shared, sequence, (long)Get(item, "now")!).Select(r => (object?)ResultAs(r)).ToList(), "manifest " + Get(item, "name"));
            // From the first manifest that carried signed settings, the state names the ones the app holds
            var after = StateAs(sequence);
            if (sequence.Versions.ContainsKey(AppCheck.SettingsName))
            {
                after["signed_settings"] = sequence.Settings;
            }
            t.Equal(Get(item, "state_after"), after, "manifest state " + Get(item, "name"));
        }
        foreach (var item in List(file, "deep_links"))
        {
            t.Equal(Get(item, "open"), AppCheck.DeepLinkTargetOf(Get(item, "path"), Strings(Get(item, "app_schemes")))?.ToMap(), "deep link " + Get(item, "path"));
        }
        foreach (var item in List(file, "placeholder_values"))
        {
            t.Equal(Get(item, "accepted"), AppCheck.AcceptPlaceholderValue((string)Get(item, "name")!, Get(item, "value") as string), "placeholder " + Get(item, "name") + ": " + Get(item, "value"));
        }
        t.Done();
        var r = new Cases("revocations.json");
        foreach (var item in List(Load("revocations.json"), "notices"))
        {
            var fresh = new AppState();
            var trust = new AppTrust(AppCheck.TrustedKeys(Strings(Get(item, "signing_keys"))), "live", "android", "com.payease.app");
            r.Equal(Get(item, "revoked_key_id"), AppCheck.AcceptRevocation(Get(item, "notice"), trust, fresh), "notice " + Get(item, "name"));
            r.Equal(Get(item, "revoked_key_id") is null ? new List<object?>() : new List<object?> { Get(item, "revoked_key_id") }, fresh.Revoked.Cast<object?>().ToList(), "revoked set " + Get(item, "name"));
        }
        r.Done();
    }

    private static AppTrust AppOf(object? spec) => new(AppCheck.TrustedKeys(Strings(Obj(spec)["signing_keys"])), (string)Obj(spec)["mode"]!, "android", "com.payease.app");

    private static Dictionary<string, object?> VersionsOf(AppState state) => state.Versions.ToDictionary(e => e.Key, e => (object?)e.Value, StringComparer.Ordinal);

    private static Dictionary<string, object?> SettingsStateAs(AppState state) => new(StringComparer.Ordinal) { ["versions"] = VersionsOf(state), ["held"] = state.Settings };

    [Fact]
    public void SettingsFile()
    {
        var t = new Cases("settings.json");
        var file = Load("settings.json");
        foreach (var item in List(file, "documents"))
        {
            var text = (string)Get(item, "text")!;
            t.Check(Documents.ReadSettings(text).Ok, "reads " + Get(item, "name"));
            t.Equal(Get(item, "sha256"), SigningBytes.HexEncode(SigningBytes.Sha256(Utf8(text))), "sha256 " + Get(item, "name"));
        }
        foreach (var item in List(file, "invalid_documents"))
        {
            var read = Documents.ReadSettings((string)Get(item, "text")!);
            t.Equal(Get(item, "problem"), read.Ok ? "accepted" : read.Problem!.ToMap(), "invalid " + Get(item, "name"));
        }
        var input = Obj(Get(file, "signing_input"));
        t.Equal(input["input"], Encoding.UTF8.GetString(Signatures.SigningInput((string)input["purpose"]!, (string)input["key_id"]!, Utf8((string)input["text"]!))), "signing input");
        foreach (var item in List(file, "cases"))
        {
            var name = Get(item, "name");
            var app = AppOf(Get(item, "app"));
            var now = (long)Get(item, "now")!;
            var given = Obj(Get(item, "unsigned"));
            var unsigned = new UnsignedSettings(
                given["limits"] is null ? null : Obj(given["limits"]),
                Strings(given["quiet_screens"]),
                Strings(given["quiet_words"]),
                given["web_domains"] is null ? null : Strings(given["web_domains"]));
            var state = StateOf(Obj(Get(item, "state")));
            Dictionary<string, object?>? shown = null;
            if (Get(item, "signed_settings") is { } notice)
            {
                var result = AppCheck.AcceptSettings(notice, app, state, now);
                shown = result.Ok
                    ? new(StringComparer.Ordinal) { ["ok"] = true, ["key_id"] = result.KeyId, ["version"] = result.Document!.Version }
                    : new(StringComparer.Ordinal) { ["ok"] = false, ["failure"] = result.Failure };
            }
            t.Equal(Get(item, "result"), shown, "result " + name);
            t.Equal(Get(item, "in_force"), AppCheck.SettingsInForceOf(unsigned, app, state, now).ToMap(), "in force " + name);
            t.Equal(Get(item, "state_after"), SettingsStateAs(state), "state " + name);
            // The same through a manifest
            var again = StateOf(Obj(Get(item, "state")));
            AppCheck.VerifyManifest(new Dictionary<string, object?>(StringComparer.Ordinal) { ["signed_settings"] = Get(item, "signed_settings"), ["messages"] = new List<object?>() }, app, again, now);
            t.Equal(Get(item, "state_after"), SettingsStateAs(again), "state through a manifest " + name);
        }
        foreach (var item in List(file, "message_limits"))
        {
            t.Equal(Get(item, "limit"), AppCheck.MessageLimit(Get(item, "own"), (long)Get(item, "organisation")!), "message limit " + SigningJson.Stringify(Get(item, "own")));
        }
        t.Done();
    }

    [Fact]
    public void WithdrawalsFile()
    {
        var t = new Cases("withdrawals.json");
        var file = Load("withdrawals.json");
        var now = (long)Get(file, "now")!;
        foreach (var item in List(file, "notices"))
        {
            t.Equal(Get(item, "problem"), Documents.ReadWithdrawal((string)Get(item, "text")!).Problem?.ToMap(), "notice " + Get(item, "name"));
        }
        var input = Obj(Get(file, "signing_input"));
        t.Equal(input["input"], Encoding.UTF8.GetString(Signatures.SigningInput((string)input["purpose"]!, (string)input["key_id"]!, Utf8((string)input["text"]!))), "signing input");
        foreach (var item in List(file, "accept"))
        {
            var name = Get(item, "name");
            var app = AppOf(Get(item, "app"));
            var state = StateOf(Obj(Get(item, "state")));
            var taken = AppCheck.AcceptWithdrawal(Get(item, "notice"), app, state);
            t.Equal(Get(item, "withdrawn"), taken is null ? null : new Dictionary<string, object?>(StringComparer.Ordinal) { ["message_id"] = taken.MessageId, ["through_version"] = taken.ThroughVersion }, "accept " + name);
            t.Equal(Get(item, "versions_after"), VersionsOf(state), "versions " + name);
            // The same through a manifest
            var again = StateOf(Obj(Get(item, "state")));
            AppCheck.VerifyManifest(new Dictionary<string, object?>(StringComparer.Ordinal) { ["withdrawals"] = new List<object?> { Get(item, "notice") }, ["messages"] = new List<object?>() }, app, again, now);
            t.Equal(Get(item, "versions_after"), VersionsOf(again), "versions through a manifest " + name);
        }
        var texts = new[] { "ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1" }.Select(n => KeyNamed(n).PublicKey.Text);
        var shared = new AppTrust(AppCheck.TrustedKeys(texts), "live", "android", "com.payease.app");
        foreach (var item in List(file, "after"))
        {
            var state = new AppState();
            t.Check(AppCheck.AcceptWithdrawal(Get(file, "example"), shared, state) is not null, "the example is accepted");
            t.Equal(Get(item, "result"), ResultAs(AppCheck.VerifyMessage(Get(item, "entry"), shared, state, now, false, Get(item, "preview_id") as string)), "after " + Get(item, "name"));
        }
        t.Done();
    }

    /// <summary>A stand-in for Clikgate's signing calls that keeps what it was sent and has no work.</summary>
    internal sealed class FakeApi(string mode, List<Dictionary<string, object?>> sent, IReadOnlyList<string>? revoked = null) : ISigningApi
    {
        public string Mode { get; } = mode;

        public Task<LeaseAnswer> LeaseAsync(Dictionary<string, object?> body, CancellationToken cancellationToken)
        {
            lock (sent)
            {
                sent.Add(body);
            }
            return Task.FromResult(new LeaseAnswer([], revoked ?? []));
        }

        public Task<string> ResultAsync(string requestId, string leaseId, SigningResponse response, CancellationToken cancellationToken) => Task.FromResult("accepted");

        public Task<object?> GetRequestAsync(string requestId, CancellationToken cancellationToken) => Task.FromResult<object?>(null);

        public Task SubmitApprovalAsync(string requestId, string token, CancellationToken cancellationToken) => Task.CompletedTask;

        public Task SubmitRevocationAsync(Dictionary<string, object?> notice, CancellationToken cancellationToken) => Task.CompletedTask;
    }

    /// <summary>A stand-in for Clikgate that hands out the requests it was given and keeps the answers.</summary>
    private sealed class OfferingApi(string mode, List<object?> offered, List<object?> answers) : ISigningApi
    {
        public string Mode { get; } = mode;

        public Task<LeaseAnswer> LeaseAsync(Dictionary<string, object?> body, CancellationToken cancellationToken) =>
            Task.FromResult(new LeaseAnswer(offered.Select((request, index) => new LeasedRequest("lse_" + index.ToString(CultureInfo.InvariantCulture), 30, request)).ToList(), []));

        public Task<string> ResultAsync(string requestId, string leaseId, SigningResponse response, CancellationToken cancellationToken)
        {
            var reason = response.Status == "refused" && Arr(response.Body["reasons"]).FirstOrDefault() is Dictionary<string, object?> first ? first["code"] : null;
            answers.Add(new Dictionary<string, object?>(StringComparer.Ordinal) { ["id"] = requestId, ["status"] = response.Status, ["reason"] = reason });
            return Task.FromResult("accepted");
        }

        public Task<object?> GetRequestAsync(string requestId, CancellationToken cancellationToken) => Task.FromResult<object?>(null);

        public Task SubmitApprovalAsync(string requestId, string token, CancellationToken cancellationToken) => Task.CompletedTask;

        public Task SubmitRevocationAsync(Dictionary<string, object?> notice, CancellationToken cancellationToken) => Task.CompletedTask;
    }

    private static Dictionary<string, object?>? LeaseAnswerAs(LeaseAnswer? read)
    {
        if (read is null)
        {
            return null;
        }
        var requests = read.Requests.Select(r =>
        {
            var map = new Dictionary<string, object?>(StringComparer.Ordinal) { ["lease_id"] = r.LeaseId, ["lease_seconds"] = r.LeaseSeconds };
            if (r.HasRequest)
            {
                map["request"] = r.Request;
            }
            return (object?)map;
        }).ToList();
        return new Dictionary<string, object?>(StringComparer.Ordinal) { ["requests"] = requests, ["revoked_key_ids"] = read.RevokedKeyIds.Cast<object?>().ToList() };
    }

    [Fact]
    public async Task TransportAsync()
    {
        var t = new Cases("transport.json");
        var file = Load("transport.json");
        foreach (var item in List(file, "backoff"))
        {
            t.Equal(Get(item, "wait_ms"), (long)SigningWorker.BackoffMs((int)(long)Get(item, "failures_in_a_row")!, Convert.ToDouble(Get(item, "random"), CultureInfo.InvariantCulture)), "backoff " + Get(item, "failures_in_a_row"));
        }
        foreach (var item in List(file, "lease_answers"))
        {
            t.Equal(Get(item, "read"), LeaseAnswerAs(HttpSigningApi.ReadLeaseAnswer((string)Get(item, "body")!, (int)(long)Get(item, "max_requests")!)), "lease answer " + Get(item, "name"));
        }
        var keys = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["key"] = new List<object?> { "ed25519 live key 1" },
            ["backup_key"] = new List<object?> { "ed25519 backup key 1" },
            ["test_key"] = new List<object?> { "ed25519 test key 1" },
        };
        var signer = await SignerAsync(keys, 0);
        foreach (var item in List(file, "lease_bodies"))
        {
            var sent = new List<Dictionary<string, object?>>();
            var worker = new SigningWorker(signer, new FakeApi((string)Get(item, "api_key_mode")!, sent), null, "vectors");
            await worker.PollOnceAsync();
            var body = sent[0];
            t.Check(Regex.IsMatch((string)body["worker_id"]!, "^[0-9a-f]{32}\\z"), "worker id");
            var copy = new Dictionary<string, object?>(body, StringComparer.Ordinal) { ["worker_id"] = Obj(Get(item, "body"))["worker_id"] };
            t.Equal(Get(item, "body"), SigningJson.Parse(SigningJson.Stringify(copy)), "lease body " + Get(item, "api_key_mode"));
        }
        var clocked = await SignerAsync(keys, (long)Load("requests.json")["now"]!);
        foreach (var item in List(file, "polls"))
        {
            var answers = new List<object?>();
            var api = new OfferingApi((string)Get(item, "api_key_mode")!, Arr(Get(item, "offered")), answers);
            var worker = new SigningWorker(clocked, api, null, "vectors", waitSeconds: 0, maxRequests: (int)(long)Get(item, "max_requests")!);
            await worker.PollOnceAsync();
            t.Equal(Get(item, "answers"), answers, "poll " + Get(item, "name"));
        }
        t.Done();
    }

    [Fact]
    public async Task VaultsAsync()
    {
        var t = new Cases("vaults.json");
        var file = Load("vaults.json");
        foreach (var item in List(file, "references"))
        {
            t.Equal(Get(item, "read"), Vaults.ReadReference((string)Get(item, "reference")!), "reference " + Get(item, "reference"));
        }
        var sigv4 = Obj(file["sigv4"]);
        var request = Obj(sigv4["request"]);
        var signed = Vaults.SignAwsRequest(
            (string)request["method"]!,
            (string)request["url"]!,
            new Dictionary<string, string>(),
            string.Empty,
            (string)request["region"]!,
            (string)request["service"]!,
            new AwsCredentials((string)request["access_key_id"]!, Join(request["secret_access_key_parts"])),
            DateTimeOffset.Parse((string)request["time"]!, CultureInfo.InvariantCulture).ToUnixTimeMilliseconds());
        t.Equal(sigv4["authorization"], signed["authorization"], "sigv4 authorization");
        t.Equal(sigv4["x_amz_date"], signed["x-amz-date"], "sigv4 date");
        foreach (var item in List(file, "exchanges"))
        {
            var vault = new FakeVault(item);
            var key = await vault.KeyAsync();
            var input = Utf8((string)Get(item, "signing_input")!);
            var made = await key.SignAsync(input);
            t.Equal(Get(item, "signature_hex"), SigningBytes.HexEncode(made), "exchange " + Get(item, "name"));
            t.Equal(Obj(Get(item, "sign_request"))["url"], vault.SignUrl, "exchange url " + Get(item, "name"));
            t.Equal(Obj(Get(item, "sign_request"))["body"], vault.SignBody, "exchange body " + Get(item, "name"));
            t.Check(Signatures.VerifyBytes(key.PublicKey, input, made), "exchange verifies " + Get(item, "name"));
        }
        t.Done();
    }
}
