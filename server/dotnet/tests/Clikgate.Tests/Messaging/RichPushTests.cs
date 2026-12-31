using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Clikgate.Messaging;
using Clikgate.Signing;
using Clikgate.Tests.Signing;
using Xunit;
using static Clikgate.Tests.Messaging.Wire;

namespace Clikgate.Tests.Messaging;

/// <summary>Rich push from your own server: the shared vectors (conformance/vectors/rich-push-cases.json), the helper and the printed form.</summary>
public sealed class RichPushTests
{
    private static readonly List<Dictionary<string, object?>> Cases = Vectors.List(Load("rich-push-cases.json"), "cases");

    private static object? Round(object? value) => SigningJson.Parse(Encoding.UTF8.GetBytes(Text(value)));

    private static Dictionary<string, object?>? HelperWire(RichPushData? d) => d is null ? null : Json("data", d.Data, "data_only", d.DataOnly, "apns", d.Apns, "collapse_id", d.CollapseId, "expires_at", d.ExpiresAt);

    private static PushMessage Push(RichPush? rich)
    {
        var request = SendRequest.Read(Vectors.Obj(Cases[0]["request"]));
        Assert.NotNull(request);
        return (PushMessage)request.Message(null, new PushContent(null, "Hi", "Hi", null, null, rich));
    }

    [Fact]
    public void TheSharedVectors()
    {
        Assert.True(Cases.Count >= 30);
        var wrong = new List<string>();
        foreach (var item in Cases)
        {
            var id = (string)item["id"]!;
            var request = SendRequest.Read(Vectors.Obj(item["request"]));
            Assert.NotNull(request);
            var filler = new Filler(request.Variables, Vectors.Obj(item["values"]), request.Pattern);
            var content = Assert.IsType<PushContent>(request.Fill(filler));
            Assert.Empty(filler.Missing);
            if (!Vectors.Same(Round(item["rich"]), Round(content.Rich?.ToMap())))
            {
                wrong.Add(id + ": rich " + Text(content.Rich?.ToMap()));
            }
            if (!Vectors.Same(Round(item["helper"]), Round(HelperWire(RichPush.Data(request.Message(null, content))))))
            {
                wrong.Add(id + ": helper " + Text(HelperWire(RichPush.Data(request.Message(null, content)))));
            }
        }
        Assert.Empty(wrong);
    }

    [Fact]
    public void CgXIsWrittenByHand()
    {
        var values = new Dictionary<string, object>(StringComparer.Ordinal) { ["reward_amount"] = "a\"b\\c é <&/>", ["ends_at"] = 5L };
        Assert.Equal("{\"ends_at\":5,\"reward_amount\":\"a\\\"b\\\\c é <&/>\"}", RichPush.ValuesJson(values));
        Assert.Equal("{}", RichPush.ValuesJson(new Dictionary<string, object>(StringComparer.Ordinal)));
    }

    [Fact]
    public void APlainPushHasNoRichData()
    {
        var plain = Push(null);
        Assert.Null(plain.Push.Rich);
        Assert.Null(RichPush.Data(plain));
    }

    [Fact]
    public void AMissingValueSkipsTheMessageAsInAnyOtherField()
    {
        var request = SendRequest.Read(Vectors.Obj(Cases[3]["request"]));
        Assert.NotNull(request);
        var filler = new Filler(request.Variables, new Dictionary<string, object?>(StringComparer.Ordinal), request.Pattern);
        request.Fill(filler);
        Assert.Equal(["due_at", "amount_due"], filler.Missing.ToArray());
    }

    [Fact]
    public void ValuesAreNeverPrinted()
    {
        var rich = new RichPush("iam_1", 1, null, "pug_1", "countdown", true, new Dictionary<string, object>(StringComparer.Ordinal) { ["reward_amount"] = "secret amount" }, null);
        var message = Push(rich);
        var data = RichPush.Data(message);
        Assert.NotNull(data);
        foreach (var shown in new object[] { rich, message.Push, message, data })
        {
            Assert.DoesNotContain("secret", shown.ToString(), StringComparison.Ordinal);
        }
    }
}
