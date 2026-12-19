using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using Clikgate.Messaging;
using Clikgate.Signing;
using Clikgate.Tests.Signing;
using Xunit;
using static Clikgate.Tests.Messaging.Wire;

namespace Clikgate.Tests.Messaging;

/// <summary>The text rules on a message's content, and filling, next to what the conformance suite covers.</summary>
public sealed class ContentTests : IDisposable
{
    private static readonly FillVariable Name = new("first_name") { Fallback = "-" };
    private readonly ClikgateClient _client = Client(FakeMessages.Of());

    public void Dispose() => _client.Dispose();

    private static SendRequest? Request(Dictionary<string, object?> item)
    {
        var channel = (string)item["channel"]!;
        return SendRequest.Read(Json(
            "id", "srq_1", "protocol", 1L, "livemode", false, "channel", channel, "customer_id", "user_1", "expires_at", "2030-01-01T00:00:00Z",
            "variable_style", item["variable_style"], "variables", item["variables"], channel, item["content"]));
    }

    private static string? Check(object? settings, Dictionary<string, object?> item)
    {
        var request = Request(item);
        Assert.NotNull(request);
        var checks = ContentRules.Of(SigningRules.FromMap(Vectors.Obj(settings)));
        Assert.NotNull(checks);
        return checks.Refused(request);
    }

    private static Dictionary<string, object?> Email(string html, params object?[] variables) =>
        Json("channel", "email", "variable_style", "{{ }}", "variables", variables.ToList(), "content", Json("subject", "Hello", "html", html));

    private static Dictionary<string, object?> Text(string text) =>
        Json("channel", "sms", "variable_style", "{{ }}", "variables", new List<object?>(), "content", Json("text", text));

    [Fact]
    public void ContentCases()
    {
        var file = Load("message-content-cases.json");
        var cases = Vectors.List(file, "cases");
        var wrong = new List<string>();
        foreach (var item in cases)
        {
            var code = Check(Vectors.Obj(file["settings"])[(string)item["settings"]!], item);
            if (code != (string?)item["code"])
            {
                wrong.Add(item["id"] + ": " + code + ", not " + item["code"]);
            }
        }
        Assert.Empty(wrong);
        Assert.True(cases.Count >= 90);
    }

    private static FillVariable Variable(Dictionary<string, object?> v) => new((string)v["name"]!)
    {
        IsLink = (string?)Vectors.Get(v, "kind") == "link",
        Fallback = (string?)Vectors.Get(v, "fallback"),
        FromClikgate = (string?)Vectors.Get(v, "source") == "clikgate",
        Value = Filler.Plain(Vectors.Get(v, "value")),
    };

    private List<string> FillWrong(out int count)
    {
        var cases = Vectors.List(Load("message-fill-cases.json"), "cases");
        count = cases.Count;
        var wrong = new List<string>();
        foreach (var item in cases)
        {
            string? filled = null;
            IReadOnlyList<string>? missing = null;
            var options = new FillOptions { Style = (string?)Vectors.Get(item, "style"), Variables = Vectors.Get(item, "variables") is { } v ? Vectors.Arr(v).Select(one => Variable(Vectors.Obj(one))).ToList() : null };
            try
            {
                filled = _client.Messages.Fill((string)item["content"]!, Vectors.Get(item, "values") as Dictionary<string, object?>, (FillFormat)Enum.Parse(typeof(FillFormat), (string)item["format"]!, true), options);
            }
            catch (MissingVariablesException e)
            {
                missing = e.Names;
            }
            if (Vectors.Get(item, "missing") is { } names ? missing is null || !Vectors.Strings(names).SequenceEqual(missing) : filled != (string?)item["filled"])
            {
                wrong.Add(item["id"] + ": " + filled + " " + string.Join(",", missing ?? []));
            }
        }
        return wrong;
    }

    [Fact]
    public void FillCases()
    {
        Assert.Empty(FillWrong(out var count));
        Assert.True(count >= 80);
    }

    [Theory]
    [InlineData("tr-TR")] // I without a dot
    [InlineData("ar-SA")] // another calendar, other digits
    [InlineData("sv-SE")] // another minus sign
    public void AnotherCultureChangesNothing(string culture)
    {
        var before = CultureInfo.CurrentCulture;
        try
        {
            CultureInfo.CurrentCulture = new CultureInfo(culture);
            Assert.Empty(FillWrong(out _));
            ContentCases();
            Assert.Equal("-12", One(-12));
        }
        finally
        {
            CultureInfo.CurrentCulture = before;
        }
    }

    private static void InTime(string what, Action work)
    {
        var clock = Stopwatch.StartNew();
        work();
        Assert.True(clock.ElapsedMilliseconds < 5000, what + " took " + clock.ElapsedMilliseconds + " ms");
    }

    private static string Repeat(string text, int times) => string.Concat(Enumerable.Repeat(text, times));

    [Fact]
    public void TheTextRulesTakeALongEmailInReasonableTime()
    {
        var settings = Vectors.Obj(Load("message-content-cases.json")["settings"]);
        var html = Repeat("<table><tr><td style=\"color:#333\">Hi {{first_name}}, your order number 12 is on its way &amp; will be there soon.</td></tr></table>", 800);
        InTime("a long email", () => Assert.Null(Check(settings["own"], Email(html, FirstName()))));
        // Markup that is never closed is read once, not again from every place it starts at
        foreach (var piece in new[] { "<", "&#", "<a b={{first_name}} ", "<a title=\"{{first_name}}\" " })
        {
            InTime("fill " + piece, () => Fill(Repeat(piece, 20_000) + "{{first_name}}", Json("first_name", "Ada"), FillFormat.Html, Name));
        }
        foreach (var piece in new[] { "<", "<a ", "<!--", "<a href=\"", "&#", "{{", "<style>", "\u0001", "://" })
        {
            InTime(piece, () => Check(settings["built_in"], Email(Repeat(piece, 20_000), FirstName())));
        }
    }

    private string Fill(string content, Dictionary<string, object?>? values, FillFormat format, params FillVariable[] variables) =>
        _client.Messages.Fill(content, values, format, new FillOptions { Variables = variables, Style = VariableStyles.DoubleBraces });

    private string One(object? value) => Fill("{{first_name}}", Json("first_name", value), FillFormat.Text, Name);

    [Fact]
    public void WholeNumbersOnly()
    {
        Assert.Equal("12", One(12));
        Assert.Equal("-3", One(-3L));
        Assert.Equal("7", One((byte)7));
        Assert.Equal("18446744073709551615", One(ulong.MaxValue));
        Assert.Equal("12345678901234567890123", One(BigInteger.Parse("12345678901234567890123", CultureInfo.InvariantCulture)));
        Assert.Equal("12", One(JsonDocument.Parse("12").RootElement));
        Assert.Equal("Ada", One(JsonValue.Create("Ada")));
        object?[] refused =
        [
            1.5, 2.0, 1f, 2m, 1.50m, double.NaN, double.PositiveInfinity, true, 'a', DayOfWeek.Friday, new[] { "a" }, new List<string> { "a" }, Json(), DateTime.UtcNow, Guid.Empty, null,
            JsonDocument.Parse("2.0").RootElement, JsonDocument.Parse("1e3").RootElement, JsonDocument.Parse("true").RootElement, "\ud800",
        ];
        foreach (var value in refused)
        {
            Assert.Equal("-", One(value));
        }
        Assert.Equal(string.Empty, Fill("{{first_name}}", null, FillFormat.Text, new FillVariable("first_name") { Fallback = string.Empty }));
    }

#if !NET472
    [Fact]
    public void HtmlThatIsAlreadySafeIsEscapedLikeAnyOtherText()
    {
        Assert.Equal("&lt;b&gt;Ada&lt;/b&gt;", Fill("{{first_name}}", Json("first_name", new Microsoft.AspNetCore.Html.HtmlString("<b>Ada</b>")), FillFormat.Html, Name));
        Assert.Equal("&lt;b&gt;Ada&lt;/b&gt;", Fill("{{first_name}}", Json("first_name", new Microsoft.AspNetCore.Components.MarkupString("<b>Ada</b>")), FillFormat.Html, Name));
        Assert.Equal("-", Fill("{{first_name}}", Json("first_name", new Microsoft.AspNetCore.Html.HtmlContentBuilder()), FillFormat.Html, Name));
    }
#endif

    [Fact]
    public void WhatCleaningRemovesMustNotHideALink()
    {
        foreach (var value in new[] { "www\u202e.bad.example", "https:\u2066//bad.example", "www\u0000.bad.example", "http:\u0085//bad.example", "WWW\u007f.bad.example", "www\u2028.bad.example", "bad.com" })
        {
            foreach (var format in new[] { FillFormat.Html, FillFormat.Text, FillFormat.Line })
            {
                Assert.Equal("-", Fill("{{first_name}}", Json("first_name", value), format, Name));
            }
        }
    }

    [Fact]
    public void AValueThatLooksLikeAVariableOrAPatternIsText()
    {
        var a = new FillVariable("a");
        var b = new FillVariable("b");
        Assert.Equal("{{b}}$&$1$`\\1{{a}}", Fill("{{a}}{{b}}", Json("a", "{{b}}", "b", "$&$1$`\\1{{a}}"), FillFormat.Text, a, b));
        Assert.Equal("{{b}}", Fill("{{a}}b}}", Json("a", "{{", "b", "x"), FillFormat.Text, a, b));
        Assert.Equal("%b%", _client.Messages.Fill("%a%b%", Json("a", "%", "b", "x"), FillFormat.Text, new FillOptions { Variables = [a, b], Style = VariableStyles.Percent }));
    }

    [Theory]
    [InlineData("<p>bad&#{{a}}</p>", "46;com", "<p>bad&amp;#46;com</p>")]
    [InlineData("<p>x </{{a}}></p>", "p", "<p>x &lt;/p></p>")]
    [InlineData("<{{a}}", "!--", "&lt;!--")]
    [InlineData("&{{a}}", "lt;", "&amp;lt;")]
    [InlineData("<img alt='{{a}}' title=\"{{a}}\">", "zq", "<img alt='zq' title=\"zq\">")]
    [InlineData("<img alt={{a}}> {{a}}", "zq", "<img alt=-> -")] // everywhere in the content
    [InlineData("<p>b</p title=\"{{a}}\">", "zq", "<p>b</p title=\"-\">")]
    [InlineData("<p title=\"{{a}}", "zq", "<p title=\"zq")] // never closed
    [InlineData("<p {{a}}", "zq", "<p -")]
    [InlineData("<style>{{a}}", "zq", "<style>-")]
    [InlineData("<?{{a}}", "zq", "<?-")]
    [InlineData("<!--{{a}}", "zq", "<!--zq")]
    [InlineData("<!-- {{a}}> b", "zq-\u202e-", "<!-- -> b")] // two hyphens once it is cleaned, in a comment without an end
    [InlineData("<!--{{a}}> {{a}}", "!", "<!---> -")]
    [InlineData("<!-- {{a}} -->", "Ada-Lu", "<!-- Ada-Lu -->")]
    [InlineData("<!-->{{a}}", "zq--", "<!-->zq--")] // a whole comment
    [InlineData("<!-- b --!>{{a}}", "zq--", "<!-- b --!>zq--")]
    [InlineData("{{a}}", "bad.com\u0436", "-")]
    [InlineData("{{a}}", "\ud83d\ude00bad.com\ud83d\ude00", "-")]
    [InlineData("{{a}}", "192.0.2.7:8080", "-")]
    [InlineData("{{a}}", "1.250.000.000", "1.250.000.000")]
    public void WhereAValueStandsInHtml(string content, string value, string filled) =>
        Assert.Equal(filled, Fill(content, Json("a", value), FillFormat.Html, new FillVariable("a") { Fallback = "-" }));

    [Fact]
    public void ARequestsIdIsAnId()
    {
        foreach (var id in new[] { "../../v1/links", "srq_1>\r\nBcc: eve@shop.example", "srq_1\n", "srq_\u0661", new string('a', 65), string.Empty })
        {
            Assert.Null(SendRequest.IdOf(Json("id", id)));
        }
        Assert.Equal(new string('a', 64), SendRequest.IdOf(Json("id", new string('a', 64))));
    }

    [Fact]
    public void OnlyAsciiNamesAreVariables()
    {
        var fullWidth = "{{first_n\uff41me}} {{first_name\n}}";
        Assert.Equal("{{first_n\uff41me}}", Fill(fullWidth, null, FillFormat.Text, Name).Split(' ')[0]);
    }

    [Fact]
    public void TheErrorsHoldNamesOnly()
    {
        var error = Assert.Throws<MissingVariablesException>(() => Fill(
            "Dear {{first_name}}, your balance is {{balance}} and {{first_name}}", Json("first_name", "https://secret.example", "balance", 1.5), FillFormat.Html, new FillVariable("first_name"), new FillVariable("balance")));
        Assert.Equal(["first_name", "balance"], error.Names);
        Assert.Equal("missing_variable", error.Code);
        Assert.Null(error.HttpStatus);
        foreach (var hidden in new[] { "secret.example", "Dear", "1.5" })
        {
            Assert.DoesNotContain(hidden, error.ToString(), StringComparison.Ordinal);
        }
        Action[] wrong =
        [
            () => _client.Messages.Fill("x", null, default), () => _client.Messages.Fill(null!, null, FillFormat.Text), () => _client.Messages.Fill("x", null, FillFormat.Text, new FillOptions { Style = "<>" }),
            () => Fill("x", null, FillFormat.Text, (FillVariable)null!),
        ];
        Assert.All(wrong, run => Assert.Equal("invalid_argument", Assert.ThrowsAny<ClikgateException>(run).Code));
    }

    [Fact]
    public void ARequestWithHalfOfACharacterCannotBeRead()
    {
        Assert.NotNull(Request(Text("Hi \ud83d\ude00")));
        Assert.Null(Request(Text("Hi \ud800")));
    }

    [Fact]
    public void LookingForLinksThatValuesMakeTakesALongContentInReasonableTime()
    {
        var variables = new FillVariable[200];
        Dictionary<string, object?> values = [], addresses = [], hebrew = [];
        var every = new List<string>();
        for (var i = 0; i < variables.Length; i++)
        {
            var name = "v" + i.ToString(CultureInfo.InvariantCulture);
            variables[i] = new FillVariable(name) { Fallback = "-" };
            values[name] = i % 2 == 0 ? "bad" : ".com";
            addresses[name] = Repeat("a.b@", 250);
            hebrew[name] = Repeat("\u05d0\u3002", 500);
            every.Add("{{" + name + "}}");
        }
        InTime("one piece", () => Assert.Equal(new string('-', 8000), Fill(Repeat(string.Concat(every), 40), values, FillFormat.Html, variables)));
        var pieces = string.Concat(Enumerable.Range(0, 20_000).Select(i => every[i % 200] + every[((i * 7) + 1) % 200] + "/" + i.ToString(CultureInfo.InvariantCulture) + " "));
        InTime("many pieces", () => Assert.DoesNotContain("bad.com", Fill(pieces, values, FillFormat.Text, variables), StringComparison.Ordinal));
        InTime("long values", () => Fill(string.Concat(every), addresses, FillFormat.Text, variables));
        InTime("tags that are never closed", () => Fill(Repeat("<b {{v0}}", 20_000), values, FillFormat.Html, variables));
        InTime("another script", () => Fill(string.Join("\u3002", every), hebrew, FillFormat.Text, variables));
        // Each piece has its turn after the one before it made a value count as missing
        var chain = string.Concat(Enumerable.Range(0, 199).Select(i => every[i] + every[i + 1] + " "));
        InTime("a chain", () => Fill(Repeat(chain, 100), values, FillFormat.Text, variables));
    }

    [Fact]
    public void LongRunsOfSpacesTakeNoTime()
    {
        var spaces = new string(' ', 2_000_000);
        InTime("spaces", () =>
        {
            Fill("{{first_name}}", Json("first_name", "a" + spaces + "b"), FillFormat.Text, Name);
            Fill("{{" + spaces, null, FillFormat.Text, Name);
            Fill(Repeat("{{ ", 500_000), null, FillFormat.Text, Name);
        });
    }
}
