// The .NET conformance runner (server/conformance/README.md, "Runner protocol"): starts the shared mock server, runs
// every case for language "dotnet" and lets the mock judge each one.
//   dotnet run --project tests/Clikgate.Conformance [-- --filter <substring>] [--verbose]
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Clikgate;
using Clikgate.Internal;

namespace Clikgate.Conformance;

internal static class Program
{
    private static readonly HttpClient Control = new(new SocketsHttpHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(60) };
    private static string _base = string.Empty;

    private static async Task<JsonNode?> ControlAsync(string path, JsonNode? body = null)
    {
        using var res = body is null
            ? await Control.GetAsync(new Uri(_base + "/__control" + path)).ConfigureAwait(false)
            : await Control.PostAsync(new Uri(_base + "/__control" + path), new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json")).ConfigureAwait(false);
        var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            throw new InvalidOperationException("control " + path + ": HTTP " + (int)res.StatusCode + " " + text);
        }
        return JsonNode.Parse(text);
    }

    private sealed class FakeClock(long now) : IClikgateClock
    {
        public long Now = now;
        public readonly List<long> Sleeps = [];

        public long NowMilliseconds() => Interlocked.Read(ref Now);

        public Task DelayAsync(TimeSpan delay, CancellationToken cancellationToken)
        {
            lock (Sleeps)
            {
                Sleeps.Add((long)Math.Round(delay.TotalMilliseconds));
            }
            return Task.CompletedTask;
        }
    }

    private sealed class CaptureLogger : IClikgateLogger
    {
        public readonly List<string> Warnings = [];
        public readonly List<string> Logs = [];

        public void Log(ClikgateLogLevel level, string code, string message)
        {
            lock (Logs)
            {
                if (level == ClikgateLogLevel.Warning)
                {
                    Warnings.Add(code);
                }
                Logs.Add(message + " " + code);
            }
        }
    }

    private static object? Decode(JsonNode? v)
    {
        switch (v)
        {
            case null:
                return null;
            case JsonArray a:
                return a.Select(Decode).ToList();
            case JsonObject o when o.Count == 1:
                {
                    var (k, x) = o.First();
                    var s = x?.ToString() ?? string.Empty;
                    switch (k)
                    {
                        case "$decimal":
                            return decimal.Parse(s, NumberStyles.Float, CultureInfo.InvariantCulture);
                        case "$float":
                            return double.Parse(s, CultureInfo.InvariantCulture);
                        case "$bigint":
                            return long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var big) ? big : System.Numerics.BigInteger.Parse(s, CultureInfo.InvariantCulture);
                        case "$datetime":
                            return DateTimeOffset.Parse(s, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal);
                        case "$bytes_base64":
                            return Convert.FromBase64String(s);
                        default:
                            return new Dictionary<string, object?> { [k] = Decode(x) };
                    }
                }
            case JsonObject o:
                return o.ToDictionary(kv => kv.Key, kv => Decode(kv.Value));
            case JsonValue jv when jv.TryGetValue(out string? str):
                return str;
            case JsonValue jv when jv.TryGetValue(out bool b):
                return b;
            case JsonValue jv:
                {
                    var raw = jv.ToJsonString();
                    if (long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var l))
                    {
                        return l; // not a ternary: it would widen the long to decimal
                    }
                    return decimal.Parse(raw, NumberStyles.Float, CultureInfo.InvariantCulture);
                }
            default:
                return null;
        }
    }

    private static JsonObject SerialiseError(Exception e)
    {
        if (e is ClikgateException c)
        {
            return new JsonObject
            {
                ["class"] = Errors.Canonical(c),
                ["code"] = c.Code,
                ["http_status"] = c.HttpStatus,
                ["param"] = c.Param,
                ["request_id"] = c.RequestId,
                ["type"] = c.Type,
                ["retry_after"] = c is RateLimitException r ? r.RetryAfter : c is ServerException s ? s.RetryAfter : null,
                ["field"] = c is PrivateModeFieldRejectedException p ? p.Field : null,
                ["index"] = c is InvalidRequestException ir ? ir.Index : null,
                ["allowed"] = c is InvalidRequestException ia && ia.Allowed is { } al ? new JsonArray(al.Select(x => (JsonNode?)x).ToArray()) : null,
                ["doc_url"] = c is InvalidRequestException id ? id.DocUrl : null,
                ["required_plan"] = c is PermissionException pe ? pe.RequiredPlan : null,
                ["limit"] = c is PermissionException pl ? pl.Limit : null,
                ["names"] = c is MissingVariablesException missing ? new JsonArray(missing.Names.Select(x => (JsonNode?)x).ToArray()) : null,
                ["message"] = c.Message,
            };
        }
        return new JsonObject { ["class"] = e.GetType().Name, ["code"] = null, ["message"] = e.Message };
    }

    private static Dictionary<string, object?> Map(object? o) => o as Dictionary<string, object?> ?? [];

    private static Dictionary<string, object?>? InstallationWire(Installation? i) =>
        i is null ? null : new Dictionary<string, object?> { ["app_id"] = i.AppId, ["installation_id"] = i.InstallationId };

    private static string? Str(Dictionary<string, object?> a, string k) => a.TryGetValue(k, out var v) ? v as string : null;

    private static MoneyValue? Money(object? v) => v switch
    {
        null => null,
        decimal d => d,
        long l => l,
        string s => s,
        double dbl => throw new ArgumentException("value must be a decimal, long or decimal string, not Double"),
        _ => throw new ArgumentException("unsupported value " + v.GetType().Name),
    };

    private static T Fill<T>(T o, Dictionary<string, object?> a)
        where T : GoalOptions
    {
        o.Reference = Str(a, "reference");
        o.ClickId = Str(a, "click_id");
        o.Code = Str(a, "code");
        o.Value = Money(a.TryGetValue("value", out var v) ? v : null);
        o.Currency = Str(a, "currency");
        o.Provider = Str(a, "provider") is { } pv ? Provider.FromString(pv) : (Provider?)null;
        o.IsFirst = a.TryGetValue("is_first", out var f) ? f as bool? : null;
        o.Label = Str(a, "label");
        o.KeptBy = Str(a, "kept_by");
        o.BrowserEngine = Str(a, "browser_engine");
        o.Platform = Str(a, "platform");
        o.HashedEmail = Str(a, "hashed_email");
        o.HashedPhoneE164 = Str(a, "hashed_phone_e164");
        o.HashedPhoneDigits = Str(a, "hashed_phone_digits");
        if (a.TryGetValue("occurred_at", out var at))
        {
            if (at is DateTimeOffset dto)
            {
                o.OccurredAt = dto;
            }
            else
            {
                o.OccurredAtString = at as string;
            }
        }
        o.Metadata = a.TryGetValue("metadata", out var m) ? m as Dictionary<string, object?> : null;
        o.Consent = a.TryGetValue("consent", out var cn) ? cn as Dictionary<string, object?> : null;
        o.Extra = a.TryGetValue("extra", out var ex) ? ex as Dictionary<string, object?> : null;
        return o;
    }

    private static PaymentConfirmParams ConfirmParams(Dictionary<string, object?> a)
    {
        var p = new PaymentConfirmParams
        {
            Provider = Str(a, "provider") is { } pv ? Provider.FromString(pv) : (Provider?)null,
            Reference = Str(a, "reference"),
            Status = Str(a, "status"),
            Amount = Money(a.TryGetValue("amount", out var v) ? v : null),
            AmountMinor = a.TryGetValue("amount_minor", out var am) ? am as long? : null,
            Currency = Str(a, "currency"),
            Aliases = (a.TryGetValue("aliases", out var al) ? al as List<object?> : null)?.Cast<string>().ToList(),
            ClickId = Str(a, "click_id"),
            Goal = Str(a, "goal"),
            Test = a.TryGetValue("test", out var t) ? t as bool? : null,
            CustomerId = Str(a, "customer_id"),
            Extra = a.TryGetValue("extra", out var ex) ? ex as Dictionary<string, object?> : null,
        };
        if (a.TryGetValue("occurred_at", out var at))
        {
            if (at is DateTimeOffset dto)
            {
                p.OccurredAt = dto;
            }
            else
            {
                p.OccurredAtString = at as string;
            }
        }
        return p;
    }

    private static bool? Consent(Dictionary<string, object?> a) => a.TryGetValue("consent", out var c) && c is bool b ? b : null;

    private static CookieOptions Cookie(Dictionary<string, object?> a)
    {
        var o = new CookieOptions();
        if (a.TryGetValue("days", out var d) && d is not null)
        {
            o.Days = Convert.ToDouble(d, CultureInfo.InvariantCulture);
        }
        if (a.TryGetValue("secure", out var s) && s is bool b)
        {
            o.Secure = b;
        }
        o.Domain = Str(a, "domain");
        return o;
    }

    private static byte[] Bytes(object? raw) => raw as byte[] ?? Encoding.UTF8.GetBytes(raw as string ?? string.Empty);

    private static JsonNode? Canonical(object? r) => r switch
    {
        null => null,
        Referrer rc => WithCreated(rc),
        Referral rl => ReferralWire(rl),
        ReferralProgram rp => ProgramWire(rp),
        Page<Referral> pr => PageWire(pr.Raw, pr.Data),
        FlowAction fa => FlowActionWire(fa),
        WireObject w => w.Raw.DeepClone(),
        WireRecord w => w.Raw.DeepClone(),
        IEnumerable<WireRecord> list => new JsonArray(list.Select(Canonical).ToArray()),
        LinkUpdateResult u => u.ToJson(),
        JsonNode n => n,
        _ => Json.ToNode(r),
    };

    /// <summary>The flow action as wire JSON, with its nullable fields as the typed model reads them (null when absent).</summary>
    private static JsonObject FlowActionWire(FlowAction a)
    {
        var o = (JsonObject)a.Raw.DeepClone();
        o["event_name"] = a.EventName;
        o["customer_id"] = a.CustomerId;
        return o;
    }

    private static JsonObject WithCreated(Referrer r)
    {
        var o = (JsonObject)r.Raw.DeepClone();
        o["created"] = r.Created;
        return o;
    }

    /// <summary>The referral as wire JSON, each reward side with its typed <c>amount</c> (normal units) added.</summary>
    private static JsonObject ReferralWire(Referral r)
    {
        var o = (JsonObject)r.Raw.DeepClone();
        AddAmounts(r.Reward, o["reward_snapshot"]);
        return o;
    }

    /// <summary>The programme as wire JSON, each reward side with its typed <c>amount</c> (normal units) added.</summary>
    private static JsonObject ProgramWire(ReferralProgram r)
    {
        var o = (JsonObject)r.Raw.DeepClone();
        AddAmounts(r.Reward, o["reward"]);
        return o;
    }

    private static void AddAmounts(RewardInfo? info, JsonNode? node)
    {
        if (info is { } reward && node is JsonObject rw)
        {
            if (reward.Referrer?.Amount is decimal a && rw["referrer"] is JsonObject ro)
            {
                ro["amount"] = a.ToString(CultureInfo.InvariantCulture);
            }
            if (reward.Referee?.Amount is decimal b && rw["referee"] is JsonObject re)
            {
                re["amount"] = b.ToString(CultureInfo.InvariantCulture);
            }
        }
    }

    private static JsonObject PageWire(JsonObject raw, IEnumerable<object> data)
    {
        var o = (JsonObject)raw.DeepClone();
        o["data"] = new JsonArray(data.Select(Canonical).ToArray());
        return o;
    }

    private static string? Arg(Dictionary<string, object?> a, Dictionary<string, object?> p, params string[] keys)
    {
        foreach (var k in keys)
        {
            var v = a.TryGetValue(k, out var x) ? x : p.TryGetValue(k, out var y) ? y : null;
            if (v is not null)
            {
                return Convert.ToString(v, CultureInfo.InvariantCulture);
            }
        }
        return null;
    }

    private static object? Raw(Dictionary<string, object?> a, Dictionary<string, object?> p, string key) => a.TryGetValue(key, out var x) ? x : p.TryGetValue(key, out var y) ? y : null;

    private static bool Has(Dictionary<string, object?> a, Dictionary<string, object?> p, string key) => a.ContainsKey(key) || p.ContainsKey(key);

    private static DateTimeOffset? Time(object? v) => v switch
    {
        DateTimeOffset d => d,
        string s => DateTimeOffset.Parse(s, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal),
        _ => null,
    };

    private static async Task<Dictionary<string, object?>> ItemsAsync<T>(IAsyncEnumerable<T> items, object? max)
        where T : WireRecord
    {
        var list = new List<JsonNode?>();
        await foreach (var x in items.ConfigureAwait(false))
        {
            list.Add(Canonical(x));
            if (max is long m && list.Count >= m)
            {
                break;
            }
        }
        return new Dictionary<string, object?> { ["items"] = new JsonArray(list.ToArray()) };
    }

    private static ListReferralsParams ReferralQuery(Dictionary<string, object?> a, Dictionary<string, object?> p) => new()
    {
        ProgramId = Arg(a, p, "program_id"),
        ReferrerId = Arg(a, p, "referrer_id"),
        RefereeCustomerId = Arg(a, p, "referee_customer_id", "referee_customer_user_id"),
        Status = Arg(a, p, "status"),
        Reason = Arg(a, p, "reason"),
        From = Time(Raw(a, p, "from")),
        To = Time(Raw(a, p, "to")),
        Limit = Raw(a, p, "limit") is long l ? (int)l : null,
        StartingAfter = Arg(a, p, "starting_after"),
        EndingBefore = Arg(a, p, "ending_before"),
    };

    /// <summary>The owner shape of a referral code case, through the typed factories.</summary>
    private static ReferralCodeOwner CodeOwner(Dictionary<string, object?> o) => (Str(o, "type"), o.ContainsKey("customer_id"), Str(o, "referrer_id"), Str(o, "partner_id"), Str(o, "name")) switch
    {
        ("person", true, _, _, _) => ReferralCodeOwner.Customer(Str(o, "customer_id")!, Str(o, "display_name")),
        ("person", false, string r, _, _) => ReferralCodeOwner.Referrer(r),
        ("partner", _, _, string pt, _) => ReferralCodeOwner.Partner(pt),
        ("campaign", _, string r, _, _) => ReferralCodeOwner.CampaignReferrer(r),
        ("campaign", _, _, _, string n) => ReferralCodeOwner.Campaign(n),
        _ => throw new InvalidOperationException("runner: unknown referral code owner"),
    };

    private static ListReferralCodesParams CodeList(Dictionary<string, object?> p) => new()
    {
        ProgramId = Str(p, "program_id"),
        Origin = Str(p, "origin"),
        Status = Str(p, "status"),
        OwnerType = Str(p, "owner_type"),
        ReferrerId = Str(p, "referrer_id"),
        PartnerId = Str(p, "partner_id"),
        Q = Str(p, "q"),
        Limit = IntOf(p, "limit"),
        StartingAfter = Str(p, "starting_after"),
        EndingBefore = Str(p, "ending_before"),
    };

    /// <summary>The update with only the keys present; a null value is set to null, so it is sent as null.</summary>
    private static UpdateReferralCodeParams CodeUpdate(Dictionary<string, object?> p)
    {
        var u = new UpdateReferralCodeParams();
        foreach (var (k, v) in p)
        {
            u = k switch
            {
                "owner" => u with { Owner = v is Dictionary<string, object?> o ? CodeOwner(o) : null },
                "valid_from" => u with { ValidFrom = v },
                "valid_until" => u with { ValidUntil = v },
                "max_uses" => u with { MaxUses = v is long l ? (int)l : null },
                "platforms" => u with { Platforms = Strings(p, k) },
                "countries" => u with { Countries = Strings(p, k) },
                "label" => u with { Label = v as string },
                "code" => u with { Code = v as string },
                "program_id" => u with { ProgramId = v as string },
                _ => throw new InvalidOperationException("runner: unknown referral code update key " + k),
            };
        }
        return u;
    }

    private static List<string>? Strings(Dictionary<string, object?> f, string key) => f.TryGetValue(key, out var v) && v is List<object?> l ? l.Select(x => Convert.ToString(x, CultureInfo.InvariantCulture)!).ToList() : null;

    private static long? Long(Dictionary<string, object?> f, string key) => f.TryGetValue(key, out var v) && v is long l ? l : null;

    private static ExportCustomersParams CustomerExport(Dictionary<string, object?> p) => new()
    {
        CustomerId = Str(p, "customer_id"),
        Filters = FiltersOf(p),
        ViewId = Str(p, "view_id"),
        Columns = Strings(p, "columns") is { } cols && cols.All(x => ClikgateEnums.ParseExportColumn(x) is not null) ? cols.Select(x => ClikgateEnums.ParseExportColumn(x)!.Value).ToList() : null,
        ColumnNames = Strings(p, "columns") is { } names && !names.All(x => ClikgateEnums.ParseExportColumn(x) is not null) ? names : null,
    };

    private static ListCustomersParams CustomerList(Dictionary<string, object?> p)
    {
        return new ListCustomersParams
        {
            CustomerId = Str(p, "customer_id"),
            Filters = FiltersOf(p),
            ViewId = Str(p, "view_id"),
            Sort = Str(p, "sort"),
            Limit = p.TryGetValue("limit", out var lv) && lv is long l ? (int)l : null,
            Cursor = Str(p, "cursor"),
        };
    }

    private static CustomerFilters? FiltersOf(Dictionary<string, object?> p)
    {
        CustomerFilters? filters = null;
        if (p.TryGetValue("filters", out var fv) && fv is Dictionary<string, object?> f)
        {
            filters = new CustomerFilters
            {
                Status = Strings(f, "status"),
                FirstChannel = Strings(f, "first_channel"),
                CampaignId = Strings(f, "campaign_id"),
                LinkId = Strings(f, "link_id"),
                PartnerId = Strings(f, "partner_id"),
                Referred = f.TryGetValue("referred", out var r) ? r as bool? : null,
                ReferrerId = Strings(f, "referrer_id"),
                AppInstalled = f.TryGetValue("app_installed", out var ai) ? ai as bool? : null,
                Platform = Strings(f, "platform"),
                Country = Strings(f, "country"),
                SegmentId = Str(f, "segment_id"),
                Tag = Strings(f, "tag"),
                FirstSeenFrom = Str(f, "first_seen_from"),
                FirstSeenTo = Str(f, "first_seen_to"),
                LastActivityFrom = Str(f, "last_activity_from"),
                LastActivityTo = Str(f, "last_activity_to"),
                PaymentsMin = Long(f, "payments_min"),
                PaymentsMax = Long(f, "payments_max"),
                PaidMinMinor = Long(f, "paid_min_minor"),
                PaidMaxMinor = Long(f, "paid_max_minor"),
            };
        }
        return filters;
    }

    private static object? As(WebhookEvent ev, string? accessor) => accessor switch
    {
        null => ev,
        "referral" => ev.AsReferral(),
        "referrer" => ev.AsReferrer(),
        "goal_event" => ev.AsGoalEvent(),
        "install" => ev.AsInstall(),
        "payment" => ev.AsPayment(),
        "conversion" => ev.AsConversion(),
        "device_change" => ev.AsDeviceChange(),
        "already_referred" => ev.AsAlreadyReferred(),
        "customer_status_change" => ev.AsCustomerStatusChange(),
        "segment_membership" => ev.AsSegmentMembership(),
        "flow_entry" => ev.AsFlowEntry(),
        "flow_conversion" => ev.AsFlowConversion(),
        "flow_step_failure" => ev.AsFlowStepFailure(),
        "flow_action" => ev.AsFlowAction(),
        "uninstall_check_request" => ev.AsUninstallCheckRequest(),
        "push_credential" => ev.AsPushCredential(),
        "send_request_failure" => ev.AsSendRequestFailure(),
        "creator_reward" => ev.AsCreatorReward(),
        "creator_commission" => ev.AsCreatorCommission(),
        "creator" => ev.AsCreator(),
        "creator_user_link" => ev.AsCreatorUserLink(),
        "creator_milestone" => ev.AsCreatorMilestone(),
        _ => throw new InvalidOperationException("runner: unknown accessor " + accessor),
    };

    private static ReportPushResultParams PushParams(Dictionary<string, object?> a) => new()
    {
        AppId = Str(a, "app_id"),
        ObservedAt = a.TryGetValue("observed_at", out var at) ? at : null,
        Provider = Str(a, "provider"),
        CheckRequestId = Str(a, "check_request_id"),
    };

    private static int? IntOf(Dictionary<string, object?> f, string key) => f.TryGetValue(key, out var v) && v is long l ? (int)l : null;

    private static IReadOnlyDictionary<string, object?>? MapOf(Dictionary<string, object?> f, string key) => f.TryGetValue(key, out var v) ? v as Dictionary<string, object?> : null;

    private static object? MaxItems(Dictionary<string, object?> a) => a.TryGetValue("max_items", out var m) ? m : null;

    private static ReportPeriod Period(Dictionary<string, object?> p) => new() { From = Str(p, "from"), To = Str(p, "to") };

    private static ListFlowsParams FlowList(Dictionary<string, object?> p) => new()
    {
        Status = Str(p, "status"),
        Q = Str(p, "q"),
        From = Str(p, "from"),
        To = Str(p, "to"),
        Limit = IntOf(p, "limit"),
        StartingAfter = Str(p, "starting_after"),
        EndingBefore = Str(p, "ending_before"),
    };

    private static ListWebsiteMessagesParams MessageList(Dictionary<string, object?> p) => new()
    {
        Status = Str(p, "status"),
        Q = Str(p, "q"),
        Limit = IntOf(p, "limit"),
        StartingAfter = Str(p, "starting_after"),
        EndingBefore = Str(p, "ending_before"),
    };

    // `with` on the base type keeps the runtime type (a CreateWebsiteMessageParams stays one)
    private static UpdateWebsiteMessageParams MessageFields(UpdateWebsiteMessageParams m, Dictionary<string, object?> p) => m with
    {
        Name = Str(p, "name"),
        Format = Str(p, "format"),
        PlaceKey = Str(p, "place_key"),
        Content = MapOf(p, "content"),
        Translations = MapOf(p, "translations"),
        DefaultLanguage = Str(p, "default_language"),
        PlaceholderFallbacks = MapOf(p, "placeholder_fallbacks"),
        Trigger = MapOf(p, "trigger"),
        Audience = MapOf(p, "audience"),
        Schedule = MapOf(p, "schedule"),
        Limits = MapOf(p, "limits"),
        Experiment = MapOf(p, "experiment"),
        ShowOnCheckout = p.TryGetValue("show_on_checkout", out var sc) ? sc as bool? : null,
        Domains = Strings(p, "domains"),
    };

    private static ImportRow ImportRowOf(Dictionary<string, object?> r) => new(Str(r, "customer_id")!)
    {
        CustomerSince = r.TryGetValue("customer_since", out var cs) ? cs : null,
        Attributes = MapOf(r, "attributes"),
        Payments = r.TryGetValue("payments", out var pv) && pv is List<object?> pays
            ? pays.Select(Map).Select(x => new ImportPayment(Long(x, "amount_minor") ?? 0, Str(x, "currency")!, x.TryGetValue("paid_at", out var at) ? at! : null!)).ToList()
            : null,
    };

    private static async Task<object?> FlowStepAsync(ClikgateClient client, string call, Dictionary<string, object?> a, Dictionary<string, object?> p, RequestOptions? ro)
    {
        var flows = client.Flows;
        var web = client.WebsiteMessages;
        string Flow() => Str(a, "flow_id")!;
        string Msg() => Str(a, "message_id")!;
        switch (call)
        {
            case "flows.list":
                return await ItemsAsync(flows.ListAsync(FlowList(p)), MaxItems(a)).ConfigureAwait(false);
            case "flows.list_page":
                return await flows.ListPageAsync(FlowList(p)).ConfigureAwait(false);
            case "flows.get":
                return await flows.GetAsync(Flow()).ConfigureAwait(false);
            case "flows.create":
                return await flows.CreateAsync(new CreateFlowParams { Name = Str(p, "name") ?? string.Empty, Description = Str(p, "description"), Definition = MapOf(p, "definition"), TemplateKey = Str(p, "template_key") }, ro).ConfigureAwait(false);
            case "flows.update":
                return await flows.UpdateAsync(Flow(), new UpdateFlowParams { Name = Str(p, "name"), Description = Str(p, "description"), Definition = MapOf(p, "definition"), Canvas = MapOf(p, "canvas") }, ro).ConfigureAwait(false);
            case "flows.archive":
                return await flows.ArchiveAsync(Flow()).ConfigureAwait(false);
            case "flows.check":
                return await flows.CheckAsync(Flow(), new PublishFlowParams { MovePolicy = Str(p, "move_policy"), Note = Str(p, "note") }, ro).ConfigureAwait(false);
            case "flows.publish":
                return await flows.PublishAsync(Flow(), new PublishFlowParams { MovePolicy = Str(p, "move_policy"), Note = Str(p, "note") }, ro).ConfigureAwait(false);
            case "flows.approve":
                return await flows.ApproveAsync(Flow(), ro).ConfigureAwait(false);
            case "flows.reject":
                return await flows.RejectAsync(Flow(), Str(a, "reason")!, ro).ConfigureAwait(false);
            case "flows.pause":
                return await flows.PauseAsync(Flow(), ro).ConfigureAwait(false);
            case "flows.resume":
                return await flows.ResumeAsync(Flow(), ro).ConfigureAwait(false);
            case "flows.duplicate":
                return await flows.DuplicateAsync(Flow(), ro).ConfigureAwait(false);
            case "flows.versions":
                return await flows.VersionsAsync(Flow()).ConfigureAwait(false);
            case "flows.get_version":
                return await flows.GetVersionAsync(Flow(), Str(a, "version_id")!).ConfigureAwait(false);
            case "flows.restore_version":
                return await flows.RestoreVersionAsync(Flow(), Str(a, "version_id")!, ro).ConfigureAwait(false);
            case "flows.add_people":
                return await flows.AddPeopleAsync(Flow(), Strings(a, "customer_ids")!, ro).ConfigureAwait(false);
            case "flows.add_segment":
                return await flows.AddSegmentAsync(Flow(), Str(a, "segment_id")!, ro).ConfigureAwait(false);
            case "flows.remove_people":
                return await flows.RemovePeopleAsync(Flow(), Strings(a, "customer_ids")!, ro).ConfigureAwait(false);
            case "flows.remove_everyone":
                return await flows.RemoveEveryoneAsync(Flow(), ro).ConfigureAwait(false);
            case "flows.results":
                return await flows.ResultsAsync(Flow(), new FlowReportParams { VersionId = Str(p, "version_id"), From = Str(p, "from"), To = Str(p, "to") }).ConfigureAwait(false);
            case "flows.performance":
                return await flows.PerformanceAsync(Flow(), new FlowReportParams { VersionId = Str(p, "version_id"), From = Str(p, "from"), To = Str(p, "to") }).ConfigureAwait(false);
            case "flows.push_results":
                return await flows.PushResultsAsync(Flow(), Str(a, "step_id"), ro).ConfigureAwait(false);
            case "flows.ab_tests":
                return await flows.AbTestsAsync(Flow(), new FlowReportParams { VersionId = Str(p, "version_id"), From = Str(p, "from"), To = Str(p, "to") }).ConfigureAwait(false);
            case "flows.ab_test_breakdown":
                return await flows.AbTestBreakdownAsync(Flow(), Str(a, "step_id")!, Str(a, "category")!, Str(p, "version_id"), null, default).ConfigureAwait(false);
            case "flows.pick_ab_test_winner":
                return await flows.PickAbTestWinnerAsync(Flow(), Str(a, "step_id")!, Str(a, "path_key")!, ro).ConfigureAwait(false);
            case "flows.breakdown":
                return await flows.BreakdownAsync(Flow(), Str(a, "category")!, new FlowReportParams { VersionId = Str(p, "version_id"), From = Str(p, "from"), To = Str(p, "to") }).ConfigureAwait(false);
            case "flows.export":
                return new Dictionary<string, object?> { ["value"] = await flows.ExportAsync(Flow(), new FlowExportParams { Report = Str(p, "report"), VersionId = Str(p, "version_id"), From = Str(p, "from"), To = Str(p, "to") }).ConfigureAwait(false) };
            case "website_messages.list":
                return await ItemsAsync(web.ListAsync(MessageList(p)), MaxItems(a)).ConfigureAwait(false);
            case "website_messages.list_page":
                return await web.ListPageAsync(MessageList(p)).ConfigureAwait(false);
            case "website_messages.get":
                return await web.GetAsync(Msg()).ConfigureAwait(false);
            case "website_messages.create":
                return await web.CreateAsync((CreateWebsiteMessageParams)MessageFields(new CreateWebsiteMessageParams { TemplateId = Str(p, "template_id"), DesignMode = Str(p, "design_mode") }, p), ro).ConfigureAwait(false);
            case "website_messages.update":
                return await web.UpdateAsync(Msg(), MessageFields(new UpdateWebsiteMessageParams(), p), ro).ConfigureAwait(false);
            case "website_messages.archive":
                return await web.ArchiveAsync(Msg()).ConfigureAwait(false);
            case "website_messages.versions":
                return await web.VersionsAsync(Msg()).ConfigureAwait(false);
            case "website_messages.checks":
                return await web.ChecksAsync(Msg()).ConfigureAwait(false);
            case "website_messages.publish":
                return await web.PublishAsync(Msg(), ro).ConfigureAwait(false);
            case "website_messages.approve":
                return await web.ApproveAsync(Msg(), ro).ConfigureAwait(false);
            case "website_messages.pause":
                return await web.PauseAsync(Msg(), ro).ConfigureAwait(false);
            case "website_messages.end":
                return await web.EndAsync(Msg(), ro).ConfigureAwait(false);
            case "website_messages.duplicate":
                return await web.DuplicateAsync(Msg(), ro).ConfigureAwait(false);
            case "website_messages.reject":
                return await web.RejectAsync(Msg(), Str(a, "reason")!, ro).ConfigureAwait(false);
            case "website_messages.pick_winner":
                return await web.PickWinnerAsync(Msg(), Str(a, "variant")!, ro).ConfigureAwait(false);
            case "website_messages.results":
                return await web.ResultsAsync(Msg(), Period(p)).ConfigureAwait(false);
            case "website_messages.ab_breakdown":
                return await web.AbBreakdownAsync(Msg(), Str(a, "category")!, Period(p)).ConfigureAwait(false);
            case "discount_code_lists.list":
                return await client.DiscountCodeLists.ListAsync().ConfigureAwait(false);
            case "discount_code_lists.get":
                return await client.DiscountCodeLists.GetAsync(Str(a, "list_id")!).ConfigureAwait(false);
            case "discount_code_lists.create":
                return await client.DiscountCodeLists.CreateAsync(new DiscountCodeListParams { Name = Str(p, "name"), LowCodesAlert = IntOf(p, "low_codes_alert") }, ro).ConfigureAwait(false);
            case "discount_code_lists.update":
                return await client.DiscountCodeLists.UpdateAsync(Str(a, "list_id")!, new DiscountCodeListParams { Name = Str(p, "name"), LowCodesAlert = IntOf(p, "low_codes_alert") }, ro).ConfigureAwait(false);
            case "discount_code_lists.delete":
                await client.DiscountCodeLists.DeleteAsync(Str(a, "list_id")!).ConfigureAwait(false);
                return null;
            case "discount_code_lists.add_codes":
                return await client.DiscountCodeLists.AddCodesAsync(Str(a, "list_id")!, Strings(a, "codes")!, ro).ConfigureAwait(false);
            case "customer_imports.import_rows":
                return await client.CustomerImports.ImportRowsAsync(((a.TryGetValue("rows", out var rv) ? rv as List<object?> : null) ?? []).Select(Map).Select(ImportRowOf).ToList(), ro).ConfigureAwait(false);
            case "customer_imports.list":
                return await client.CustomerImports.ListAsync().ConfigureAwait(false);
            case "customer_imports.get":
                return await client.CustomerImports.GetAsync(Str(a, "import_id")!).ConfigureAwait(false);
            default:
                throw new InvalidOperationException("runner: unknown call " + call);
        }
    }

    private static async Task<object?> TypedStepAsync(ClikgateClient client, string call, Dictionary<string, object?> a, Dictionary<string, object?> p, RequestOptions? ro)
    {
        switch (call)
        {
            case "referrals.get_or_create_referrer":
                return await client.Referrals.GetOrCreateReferrerAsync(Arg(a, p, "program_id")!, new GetOrCreateReferrerParams
                {
                    CustomerId = Arg(a, p, "customer_id", "customer_user_id") ?? string.Empty,
                    DisplayName = Arg(a, p, "display_name"),
                    ExternalCode = Arg(a, p, "external_code"),
                    Code = Arg(a, p, "code"),
                    AppId = Arg(a, p, "app_id"),
                }, ro).ConfigureAwait(false);
            case "referrals.get_or_create_default_referrer":
                return await client.Referrals.GetOrCreateDefaultReferrerAsync(new GetOrCreateReferrerParams
                {
                    CustomerId = Arg(a, p, "customer_id", "customer_user_id") ?? string.Empty,
                    DisplayName = Arg(a, p, "display_name"),
                    ExternalCode = Arg(a, p, "external_code"),
                    Code = Arg(a, p, "code"),
                    AppId = Arg(a, p, "app_id"),
                }, ro).ConfigureAwait(false);
            case "referrals.pause_program":
                return await client.Referrals.PauseProgramAsync(Arg(a, p, "id")!, ro).ConfigureAwait(false);
            case "referrals.resume_program":
                return await client.Referrals.ResumeProgramAsync(Arg(a, p, "id")!, ro).ConfigureAwait(false);
            case "referrals.archive_program":
                return await client.Referrals.ArchiveProgramAsync(Arg(a, p, "id")!, ro).ConfigureAwait(false);
            case "referrals.restore_program":
                return await client.Referrals.RestoreProgramAsync(Arg(a, p, "id")!, ro).ConfigureAwait(false);
            case "referrals.make_default_program":
                return await client.Referrals.MakeDefaultProgramAsync(Arg(a, p, "id")!, Arg(a, p, "app_id"), ro).ConfigureAwait(false);
            case "referrals.get_referrer":
                return await client.Referrals.GetReferrerAsync(Arg(a, p, "referrer_id", "id")!).ConfigureAwait(false);
            case "referrals.find_referrer":
                return await client.Referrals.FindReferrerAsync(Arg(a, p, "program_id")!, new FindReferrerParams { Code = Arg(a, p, "code"), CustomerId = Arg(a, p, "customer_id", "customer_user_id") }).ConfigureAwait(false);
            case "referrals.get":
                return await client.Referrals.GetAsync(Arg(a, p, "referral_id", "id")!).ConfigureAwait(false);
            case "referrals.list":
                return await ItemsAsync(client.Referrals.ListAsync(ReferralQuery(a, p)), a.TryGetValue("max_items", out var mx) ? mx : null).ConfigureAwait(false);
            case "referrals.list_page":
                return await client.Referrals.ListPageAsync(ReferralQuery(a, p)).ConfigureAwait(false);
            case "referrals.qualify":
                return await client.Referrals.QualifyAsync(Arg(a, p, "referral_id", "id")!, Arg(a, p, "reason") ?? string.Empty, ro).ConfigureAwait(false);
            case "referrals.disqualify":
                return await client.Referrals.DisqualifyAsync(Arg(a, p, "referral_id", "id")!, Arg(a, p, "reason") ?? string.Empty, ro).ConfigureAwait(false);
            case "referrals.complete_step":
                return await client.Referrals.CompleteStepAsync(Arg(a, p, "referral_id", "id")!, new CompleteStepParams
                {
                    Goal = Arg(a, p, "goal") ?? string.Empty,
                    OccurredAt = Time(Raw(a, p, "occurred_at")),
                    Value = Money(Raw(a, p, "value")),
                    Currency = Arg(a, p, "currency"),
                }, ro).ConfigureAwait(false);
            case "referrals.import_referrers":
                {
                    var rows = ((Raw(a, p, "rows") as List<object?>) ?? []).Select(Map).Select(r => new ReferrerImport
                    {
                        CustomerId = Arg(r, r, "customer_id", "customer_user_id") ?? string.Empty,
                        ExternalCode = Arg(r, r, "external_code"),
                        DisplayName = Arg(r, r, "display_name"),
                    }).ToList();
                    return await client.Referrals.ImportReferrersAsync(Arg(a, p, "program_id")!, rows, ro).ConfigureAwait(false);
                }
            case "referrals.block_referrer":
                return await client.Referrals.BlockReferrerAsync(Arg(a, p, "referrer_id", "id")!, Arg(a, p, "reason"), ro).ConfigureAwait(false);
            case "referrals.unblock_referrer":
                return await client.Referrals.UnblockReferrerAsync(Arg(a, p, "referrer_id", "id")!, ro).ConfigureAwait(false);
            case "referrals.update_referrer":
                return await client.Referrals.UpdateReferrerAsync(Arg(a, p, "referrer_id", "id")!, new UpdateReferrerParams
                {
                    DisplayName = Arg(a, p, "display_name"),
                    ClearDisplayName = Has(a, p, "display_name") && Raw(a, p, "display_name") is null,
                    ExternalCode = Arg(a, p, "external_code"),
                    ClearExternalCode = Has(a, p, "external_code") && Raw(a, p, "external_code") is null,
                    LeaderboardOptOut = Raw(a, p, "leaderboard_opt_out") as bool?,
                    Attributes = Raw(a, p, "attributes") as Dictionary<string, object?>,
                    ClearAttributes = Has(a, p, "attributes") && Raw(a, p, "attributes") is null,
                }, ro).ConfigureAwait(false);
            case "referral_codes.create":
                return await client.ReferralCodes.CreateAsync(new CreateReferralCodeParams
                {
                    ProgramId = Str(p, "program_id") ?? string.Empty,
                    Owner = p.TryGetValue("owner", out var co) && co is Dictionary<string, object?> com ? CodeOwner(com) : null,
                    Code = Str(p, "code"),
                    Generate = p.TryGetValue("generate", out var cg) ? cg as bool? : null,
                    ValidFrom = p.TryGetValue("valid_from", out var cvf) ? cvf : null,
                    ValidUntil = p.TryGetValue("valid_until", out var cvu) ? cvu : null,
                    MaxUses = IntOf(p, "max_uses"),
                    Platforms = Strings(p, "platforms"),
                    Countries = Strings(p, "countries"),
                    Label = Str(p, "label"),
                }, ro).ConfigureAwait(false);
            case "referral_codes.list":
                return await ItemsAsync(client.ReferralCodes.ListAsync(CodeList(p)), MaxItems(a)).ConfigureAwait(false);
            case "referral_codes.list_page":
                return await client.ReferralCodes.ListPageAsync(CodeList(p)).ConfigureAwait(false);
            case "referral_codes.get":
                return await client.ReferralCodes.GetAsync(Str(a, "code_id")!).ConfigureAwait(false);
            case "referral_codes.update":
                return await client.ReferralCodes.UpdateAsync(Str(a, "code_id")!, CodeUpdate(p), ro).ConfigureAwait(false);
            case "referral_codes.disable":
                return await client.ReferralCodes.DisableAsync(Str(a, "code_id")!, ro).ConfigureAwait(false);
            case "referral_codes.enable":
                return await client.ReferralCodes.EnableAsync(Str(a, "code_id")!, ro).ConfigureAwait(false);
            case "referral_codes.check":
                return await client.ReferralCodes.CheckAsync(Str(a, "code")!, ro).ConfigureAwait(false);
            case "referral_codes.suggest":
                return await client.ReferralCodes.SuggestAsync(ro).ConfigureAwait(false);
            case "privacy.create_request":
                return await client.Privacy.CreateRequestAsync(new CreatePrivacyRequestParams
                {
                    Type = Arg(a, p, "type") ?? string.Empty,
                    SubjectType = Arg(a, p, "subject_type") ?? string.Empty,
                    SubjectId = Arg(a, p, "subject_id") ?? string.Empty,
                    AppId = Arg(a, p, "app_id"),
                }, ro).ConfigureAwait(false);
            case "privacy.get_request":
                return await client.Privacy.GetRequestAsync(Arg(a, p, "id", "request_id")!).ConfigureAwait(false);
            case "links.archive":
                return await client.Links.ArchiveAsync(Arg(a, p, "id")!).ConfigureAwait(false);
            case "links.get_by_reference":
                return await client.Links.GetByReferenceAsync(Arg(a, p, "reference", "external_reference")!).ConfigureAwait(false);
            case "links.pause":
                return await client.Links.PauseAsync(Arg(a, p, "id")!, ro).ConfigureAwait(false);
            case "links.resume":
                return await client.Links.ResumeAsync(Arg(a, p, "id")!, ro).ConfigureAwait(false);
            case "people.get":
                return await client.People.GetAsync(Arg(a, p, "person_id", "id")!).ConfigureAwait(false);
            case "people.search":
                return await ItemsAsync(client.People.SearchAsync(Arg(a, p, "q") ?? string.Empty), a.TryGetValue("max_items", out var pm) ? pm : null).ConfigureAwait(false);
            case "people.search_page":
                return await client.People.SearchPageAsync(Arg(a, p, "q") ?? string.Empty, Arg(a, p, "cursor"), Raw(a, p, "limit") is long sl ? (int)sl : null).ConfigureAwait(false);
            case "people.set_label":
                return await client.People.SetLabelAsync(Arg(a, p, "person_id", "id")!, Arg(a, p, "label") ?? string.Empty, ro).ConfigureAwait(false);
            case "installs.get_by_customer":
                return await client.Installs.GetByCustomerAsync(Arg(a, p, "customer_id", "customer_user_id")!, Arg(a, p, "app_id")).ConfigureAwait(false);
            case "installs.get_by_installation":
                return await client.Installs.GetByInstallationAsync(Arg(a, p, "installation_id")!, Arg(a, p, "app_id")).ConfigureAwait(false);
            case "codes.redeem":
                return await client.Codes.RedeemAsync(new RedeemCodeParams
                {
                    ExternalId = Arg(a, p, "external_id") ?? string.Empty,
                    Code = Arg(a, p, "code") ?? string.Empty,
                    Channel = Arg(a, p, "channel") ?? string.Empty,
                    AppId = Arg(a, p, "app_id"),
                    OccurredAt = Time(Raw(a, p, "occurred_at")),
                    Metadata = Raw(a, p, "metadata") as Dictionary<string, object?>,
                    AgentId = Arg(a, p, "agent_id"),
                    Subject = Raw(a, p, "subject") is Dictionary<string, object?> sj ? new OfflineSubject { Type = Arg(sj, sj, "type") ?? string.Empty, Id = Arg(sj, sj, "id") } : null,
                    Location = Raw(a, p, "location") is Dictionary<string, object?> lc ? new OfflineLocation { Country = Arg(lc, lc, "country"), Region = Arg(lc, lc, "region"), City = Arg(lc, lc, "city"), StoreId = Arg(lc, lc, "store_id") } : null,
                }, ro).ConfigureAwait(false);
            case "customers.get":
                return await client.Customers.GetAsync(Str(a, "customer_id")!, ro).ConfigureAwait(false);
            case "customers.list":
                return await ItemsAsync(client.Customers.ListAsync(CustomerList(p)), a.TryGetValue("max_items", out var cm) ? cm : null).ConfigureAwait(false);
            case "customers.list_page":
                return await client.Customers.ListPageAsync(CustomerList(p), ro).ConfigureAwait(false);
            case "customers.timeline":
                return await client.Customers.TimelineAsync(Str(a, "customer_id")!, new CustomerTimelineParams { Before = a.TryGetValue("before", out var b) ? b : null, Limit = a.TryGetValue("limit", out var tl) && tl is long tll ? (int)tll : null }, ro).ConfigureAwait(false);
            case "customers.set_attributes":
                return await client.Customers.SetAttributesAsync(Str(a, "customer_id")!, (a.TryGetValue("attributes", out var at) ? at as Dictionary<string, object?> : null)!, ro).ConfigureAwait(false);
            case "customers.delete":
                return await client.Customers.DeleteAsync(Str(a, "customer_id")!, ro).ConfigureAwait(false);
            case "customers.get_deletion":
                return await client.Customers.GetDeletionAsync(Str(a, "id")!).ConfigureAwait(false);
            case "segments.list":
                return await client.Segments.ListAsync().ConfigureAwait(false);
            case "segments.get":
                return await client.Segments.GetAsync(Str(a, "id")!).ConfigureAwait(false);
            case "segments.summary":
                return await client.Segments.SummaryAsync(Str(a, "id")!).ConfigureAwait(false);
            case "segments.create":
                return await client.Segments.CreateAsync(new CreateSegmentParams
                {
                    Name = Str(a, "name") ?? string.Empty,
                    Rules = a.TryGetValue("rules", out var cr) ? cr as Dictionary<string, object?> : null,
                    Description = Str(a, "description"),
                    Kind = Str(a, "kind"),
                }, ro).ConfigureAwait(false);
            case "segments.update":
                {
                    var up = new UpdateSegmentParams();
                    if (a.TryGetValue("name", out var un))
                    {
                        up = up with { Name = un as string };
                    }
                    if (a.TryGetValue("description", out var ud))
                    {
                        up = up with { Description = ud as string };
                    }
                    if (a.TryGetValue("rules", out var ur))
                    {
                        up = up with { Rules = ur as Dictionary<string, object?> };
                    }
                    return await client.Segments.UpdateAsync(Str(a, "id")!, up, ro).ConfigureAwait(false);
                }
            case "segments.delete":
                await client.Segments.DeleteAsync(Str(a, "id")!).ConfigureAwait(false);
                return null;
            case "segments.members":
                return await ItemsAsync(client.Segments.MembersAsync(Str(a, "id")!, a.TryGetValue("limit", out var ml) && ml is long mll ? (int)mll : null), a.TryGetValue("max_items", out var mm) ? mm : null).ConfigureAwait(false);
            case "segments.members_page":
                return await client.Segments.MembersPageAsync(Str(a, "id")!, a.TryGetValue("limit", out var pl) && pl is long pll ? (int)pll : null, Str(a, "starting_after")).ConfigureAwait(false);
            case "segments.add_members":
                return await client.Segments.AddMembersAsync(Str(a, "id")!, Strings(a, "customer_ids")!, ro).ConfigureAwait(false);
            case "segments.remove_members":
                return await client.Segments.RemoveMembersAsync(Str(a, "id")!, Strings(a, "customer_ids")!, ro).ConfigureAwait(false);
            case "customers.set_tags":
                return await client.Customers.SetTagsAsync(Str(a, "customer_id")!, Strings(a, "add"), Strings(a, "remove"), ro).ConfigureAwait(false);
            case "customers.export":
                return new Dictionary<string, object?> { ["value"] = await client.Customers.ExportAsync(CustomerExport(p), ro).ConfigureAwait(false) };
            case "question_answers.list":
                return await ItemsAsync(client.QuestionAnswers.ListAsync(Str(a, "message_id")!, Str(a, "question_id"), a.TryGetValue("limit", out var ql) && ql is long qll ? (int)qll : null), a.TryGetValue("max_items", out var qm) ? qm : null).ConfigureAwait(false);
            case "question_answers.list_page":
                return await client.QuestionAnswers.ListPageAsync(Str(a, "message_id")!, Str(a, "question_id"), a.TryGetValue("limit", out var qpl) && qpl is long qpll ? (int)qpll : null, Str(a, "starting_after")).ConfigureAwait(false);
            case "question_answers.lookup":
                return await ItemsAsync(client.QuestionAnswers.LookupAsync(Str(a, "customer_id")!, Str(a, "message_id"), a.TryGetValue("limit", out var qkl) && qkl is long qkll ? (int)qkll : null), a.TryGetValue("max_items", out var qkm) ? qkm : null).ConfigureAwait(false);
            case "question_answers.lookup_page":
                return await client.QuestionAnswers.LookupPageAsync(Str(a, "customer_id")!, Str(a, "message_id"), a.TryGetValue("limit", out var qpk) && qpk is long qpkl ? (int)qpkl : null, Str(a, "starting_after"), ro).ConfigureAwait(false);
            case "customers.list_tags":
                return await client.Customers.ListTagsAsync().ConfigureAwait(false);
            case "question_answers.summary":
                return await client.QuestionAnswers.SummaryAsync(Str(a, "message_id")!).ConfigureAwait(false);
            case "question_answers.export":
                return new Dictionary<string, object?> { ["value"] = await client.QuestionAnswers.ExportAsync(Str(a, "message_id")!).ConfigureAwait(false) };
            case "webhooks.typed":
                return As(Webhooks.Verify(Bytes(a["raw_body"]), Str(a, "header"), Str(a, "secret")!, (long)a["tolerance"]!, (long)a["now"]!), Str(a, "as"));
            case "webhooks.event_types":
                return new Dictionary<string, object?> { ["value"] = EventType.All.OrderBy(x => x, StringComparer.Ordinal).ToList() };
            case "installations.report_uninstalled":
                return await client.Installations.ReportUninstalledAsync(Str(a, "installation_id")!, PushParams(a), ro).ConfigureAwait(false);
            case "installations.report_still_installed":
                return await client.Installations.ReportStillInstalledAsync(Str(a, "installation_id")!, PushParams(a), ro).ConfigureAwait(false);
            case "installations.report_no_push_token":
                return await client.Installations.ReportNoPushTokenAsync(Str(a, "installation_id")!, PushParams(a), ro).ConfigureAwait(false);
            case "installations.report_push_results":
                return await client.Installations.ReportPushResultsAsync(((a.TryGetValue("items", out var pushItems) ? pushItems as List<object?> : null) ?? []).Select(Map).Select(i => new PushResultItem
                {
                    AppId = Str(i, "app_id"),
                    InstallationId = Str(i, "installation_id"),
                    Result = Str(i, "result"),
                    ObservedAt = i.TryGetValue("observed_at", out var at) ? at : null,
                    Provider = Str(i, "provider"),
                    CheckRequestId = Str(i, "check_request_id"),
                }).ToList(), ro).ConfigureAwait(false);
            case "installations.get_check_request":
                return await client.Installations.GetCheckRequestAsync(Str(a, "request_id")!).ConfigureAwait(false);
            case "installations.get_uninstall_tracking":
                return await client.Installations.GetUninstallTrackingAsync(Str(a, "app_id")!, ro).ConfigureAwait(false);
            case "installations.update_uninstall_tracking":
                return await client.Installations.UpdateUninstallTrackingAsync(Str(a, "app_id")!, new UpdateUninstallTrackingParams
                {
                    Enabled = a.TryGetValue("enabled", out var trackingOn) ? trackingOn as bool? : null,
                    ServerReports = a.TryGetValue("server_reports", out var reports) ? reports as bool? : null,
                    ServerCheckRequests = a.TryGetValue("server_check_requests", out var requests) ? requests as bool? : null,
                    ClikgatePush = Str(a, "clikgate_push"),
                }, ro).ConfigureAwait(false);
            case "installations.push_result_from_apns":
                return new Dictionary<string, object?> { ["value"] = Installations.PushResultFromApns((int)(Long(a, "status") ?? 0), a.TryGetValue("body", out var apnsBody) ? apnsBody : null) };
            case "installations.push_result_from_fcm":
                return new Dictionary<string, object?> { ["value"] = Installations.PushResultFromFcm(a.TryGetValue("error", out var fcmError) ? fcmError : null) };
            case "push.get_sending_status":
                return await client.Push.GetSendingStatusAsync(Str(a, "app_id")!, ro).ConfigureAwait(false);
            case "push.update_sending":
                return await client.Push.UpdateSendingAsync(Str(a, "app_id")!, new UpdatePushSendingParams
                {
                    ClikgateSends = a.TryGetValue("clikgate_sends", out var sends) ? sends as bool? : null,
                }, ro).ConfigureAwait(false);
            case "push.set_apns_credentials":
                return await client.Push.SetApnsCredentialsAsync(Str(a, "app_id")!, new ApnsCredentialsParams
                {
                    KeyId = Str(a, "key_id"),
                    TeamId = Str(a, "team_id"),
                    Topic = Str(a, "topic"),
                    P8 = Str(a, "p8"),
                    Environment = Str(a, "environment"),
                }, ro).ConfigureAwait(false);
            case "push.set_fcm_credentials":
                return await client.Push.SetFcmCredentialsAsync(Str(a, "app_id")!, new FcmCredentialsParams
                {
                    ProjectId = Str(a, "project_id"),
                    ServiceAccountJson = a.TryGetValue("service_account_json", out var account) ? account : null,
                }, ro).ConfigureAwait(false);
            case "push.list_credentials":
                return await client.Push.ListCredentialsAsync(Str(a, "app_id")!, ro).ConfigureAwait(false);
            case "push.delete_credentials":
                await client.Push.DeleteCredentialsAsync(Str(a, "app_id")!, Str(a, "provider")!, ro).ConfigureAwait(false);
                return null;
            case "push.test_credentials":
                return await client.Push.TestCredentialsAsync(Str(a, "app_id")!, new TestPushCredentialsParams
                {
                    Provider = Str(a, "provider"),
                    Token = Str(a, "token"),
                    ValidateOnly = a.TryGetValue("validate_only", out var validateOnly) ? validateOnly as bool? : null,
                }, ro).ConfigureAwait(false);
            case "carts.report_events":
                return await client.Carts.ReportEventsAsync(new ReportCartEventsParams
                {
                    CustomerId = Str(a, "customer_id"),
                    ClickId = Str(a, "click_id"),
                    Consent = MapOf(a, "consent"),
                    Events = ((a.TryGetValue("events", out var cartEvents) ? cartEvents as List<object?> : null) ?? []).Select(Map).Select(e => new CartEvent
                    {
                        EventId = Str(e, "event_id"),
                        Type = Str(e, "type"),
                        ProductId = Str(e, "product_id"),
                        Quantity = IntOf(e, "quantity"),
                        UnitAmountMinor = Long(e, "unit_amount_minor"),
                        Currency = Str(e, "currency"),
                        OccurredAt = e.TryGetValue("occurred_at", out var eventAt) ? eventAt : null,
                    }).ToList(),
                }, ro).ConfigureAwait(false);
            case var c when c.StartsWith("flows.", StringComparison.Ordinal) || c.StartsWith("website_messages.", StringComparison.Ordinal) || c.StartsWith("discount_code_lists.", StringComparison.Ordinal) || c.StartsWith("customer_imports.", StringComparison.Ordinal):
                return await FlowStepAsync(client, call, a, p, ro).ConfigureAwait(false);
            default:
                throw new InvalidOperationException("runner: unknown call " + call);
        }
    }

    private static async Task<object?> StepAsync(ClikgateClient client, string call, Dictionary<string, object?> a, FakeClock clock, JsonObject? rawArgs)
    {
        var ro = Str(a, "idempotency_key") is { } key ? new RequestOptions { IdempotencyKey = key } : null;
        var p = a.TryGetValue("params", out var pp) ? pp as Dictionary<string, object?> ?? [] : [];
        if (call.StartsWith("messages.", StringComparison.Ordinal))
        {
            return await MessagesSteps.StepAsync(client, call, a, ro).ConfigureAwait(false);
        }
        if (call.StartsWith("creator_programme.", StringComparison.Ordinal))
        {
            return await CreatorProgrammeSteps.StepAsync(client, call, a, p, ro).ConfigureAwait(false);
        }
        TimeSpan T() => TimeSpan.FromMilliseconds(a.TryGetValue("timeout_ms", out var t) && t is long l ? l : 10_000);
        switch (call)
        {
            case "client.mode":
                return new Dictionary<string, object?> { ["value"] = client.Mode };
            case "goal":
                client.Goal(Str(a, "key")!, Fill(new GoalOptions(), a));
                return null;
            case "goals.send":
                return await client.Goals.SendAsync(Str(a, "key")!, Fill(new GoalOptions(), a), ro).ConfigureAwait(false);
            case "goals.send_batch":
                return await client.Goals.SendBatchAsync(((List<object?>)a["events"]!).Select(e => Fill(new GoalBatchEvent { Goal = Str(Map(e), "goal") }, Map(e))).ToList()).ConfigureAwait(false);
            case "goals.reverse":
                return await client.Goals.ReverseAsync(Str(a, "key")!, Str(a, "reference") ?? string.Empty, Money(a.TryGetValue("value", out var rv) ? rv : null), Str(a, "reason")).ConfigureAwait(false);
            case "flush":
                return new Dictionary<string, object?> { ["value"] = await client.FlushAsync(T()).ConfigureAwait(false) };
            case "close":
                return new Dictionary<string, object?> { ["value"] = await client.CloseAsync(T()).ConfigureAwait(false) };
            case "advance_clock":
                Interlocked.Add(ref clock.Now, (long)a["ms"]!);
                return null;
            case "config.get":
                return await client.ConfigAsync().ConfigureAwait(false);
            case "conversions.create":
                return await client.Conversions.CreateAsync(p, ro).ConfigureAwait(false);
            case "conversions.reverse":
                return await client.Conversions.ReverseAsync(Str(a, "id")!, p).ConfigureAwait(false);
            case "links.create":
                return a.ContainsKey("typed") ? await client.Links.CreateAsync(new LinkCreateParams { Extra = p }, ro).ConfigureAwait(false) : await client.Links.CreateAsync(p, ro).ConfigureAwait(false);
            case "links.get":
                return await client.Links.GetAsync(Str(a, "id")!).ConfigureAwait(false);
            case "links.update":
                return a.ContainsKey("typed") ? await client.Links.UpdateAsync(Str(a, "id")!, new LinkUpdateParams { Extra = p }, ro).ConfigureAwait(false) : await client.Links.UpdateAsync(Str(a, "id")!, p, ro).ConfigureAwait(false);
            case "links.list":
                {
                    var items = new JsonArray();
                    var max = a.TryGetValue("max_items", out var mi) && mi is long ml ? ml : long.MaxValue;
                    await foreach (var link in client.Links.ListAsync(p).ConfigureAwait(false))
                    {
                        items.Add(link.Raw.DeepClone());
                        if (items.Count >= max)
                        {
                            break;
                        }
                    }
                    return new JsonObject { ["items"] = items };
                }
            case "links.list_page":
                return await client.Links.ListPageAsync(p).ConfigureAwait(false);
            case "links.qr":
                {
                    var q = a.Where(kv => kv.Key != "id").ToDictionary(kv => kv.Key, kv => kv.Value);
                    var qr = await client.Links.QrAsync(Str(a, "id")!, q).ConfigureAwait(false);
                    return new JsonObject { ["content_type"] = qr.ContentType, ["bytes_length"] = qr.Data.Length };
                }
            case "clicks.get":
                return await client.Clicks.GetAsync(Str(a, "id")!).ConfigureAwait(false);
            case "webhooks.verify":
                return As(Webhooks.Verify(Bytes(a["raw_body"]), Str(a, "header"), Str(a, "secret")!, (long)a["tolerance"]!, (long)a["now"]!), Str(a, "as"));
            case "webhooks.verify_any":
                return Webhooks.VerifyAny(Bytes(a["raw_body"]), Str(a, "header"), ((List<object?>)a["secrets"]!).Cast<string>().ToList(), (long)a["tolerance"]!, (long)a["now"]!);
            case "installations.parse_header":
                return new Dictionary<string, object?> { ["value"] = InstallationWire(Installation.ParseHeader(Str(a, "value"))) };
            case "installations.from_request":
                {
                    var r = Map(a["request"]);
                    var values = Map(r.TryGetValue("headers", out var ih) ? ih : null)
                        .Where(kv => string.Equals(kv.Key, Installation.Header, StringComparison.OrdinalIgnoreCase))
                        .Select(kv => kv.Value as string)
                        .ToList();
                    return new Dictionary<string, object?> { ["value"] = InstallationWire(values.Count == 1 ? Installation.ParseHeader(values[0]) : null) };
                }
            case "click_ids.is_valid":
                return new Dictionary<string, object?> { ["value"] = ClickIds.IsValid(a.TryGetValue("id", out var iv) ? iv : null) };
            case "click_ids.from_request":
                {
                    var r = Map(a["request"]);
                    var headers = Map(r.TryGetValue("headers", out var h) ? h : null).Select(kv => new KeyValuePair<string, string>(kv.Key, kv.Value as string ?? string.Empty));
                    return new Dictionary<string, object?> { ["value"] = a.ContainsKey("consent") ? client.ClickIds.FromRequest(Str(r, "url"), headers, Consent(a)) : client.ClickIds.FromRequest(Str(r, "url"), headers) };
                }
            case "click_ids.cookie_header":
                return new Dictionary<string, object?> { ["value"] = client.ClickIds.CookieHeader(Str(a, "id")!, Cookie(a)) };
            case "click_ids.persist":
                {
                    var list = (a.TryGetValue("existing_set_cookie", out var ex) ? ex as List<object?> : null)?.Cast<string>().ToList() ?? [];
                    if (a.ContainsKey("consent"))
                    {
                        client.ClickIds.Persist((_, value) => list.Add(value), Str(a, "id")!, Cookie(a), Consent(a));
                    }
                    else
                    {
                        client.ClickIds.Persist((_, value) => list.Add(value), Str(a, "id")!, Cookie(a));
                    }
                    return new JsonObject { ["set_cookie"] = new JsonArray(list.Select(x => (JsonNode?)x).ToArray()) };
                }
            case "click_ids.context":
                {
                    var r = Map(a["request"]);
                    var headers = Map(r.TryGetValue("headers", out var h) ? h : null).Select(kv => new KeyValuePair<string, string>(kv.Key, kv.Value as string ?? string.Empty));
                    var c = a.ContainsKey("consent") ? client.ClickIds.Context(Str(r, "url"), headers, Consent(a)) : client.ClickIds.Context(Str(r, "url"), headers);
                    return new JsonObject { ["click_id"] = c.ClickId, ["kept_by"] = c.KeptBy, ["browser_engine"] = c.BrowserEngine, ["platform"] = c.Platform };
                }
            case "click_ids.keep":
                {
                    var r = Map(a["request"]);
                    var http = new Microsoft.AspNetCore.Http.DefaultHttpContext();
                    var uri = new Uri(Str(r, "url")!, UriKind.RelativeOrAbsolute);
                    http.Request.Method = Str(r, "method")!;
                    if (uri.IsAbsoluteUri)
                    {
                        http.Request.Scheme = uri.Scheme;
                        http.Request.Path = uri.AbsolutePath;
                        http.Request.QueryString = new Microsoft.AspNetCore.Http.QueryString(uri.Query);
                    }
                    foreach (var kv in Map(r.TryGetValue("headers", out var h) ? h : null))
                    {
                        http.Request.Headers[kv.Key] = kv.Value as string ?? string.Empty;
                    }
                    http.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(Str(r, "body") ?? string.Empty));
                    var bodyOut = new MemoryStream();
                    http.Response.Body = bodyOut;
                    var handler = Microsoft.AspNetCore.Builder.ClikgateEndpointRouteBuilderExtensions.CreateClikgateKeepHandler(client.ClickIds.KeepRoute(Cookie(a)));
                    await handler(http).ConfigureAwait(false);
                    var res = http.Response;
                    var outcome = new JsonObject
                    {
                        ["status"] = res.StatusCode,
                        ["cache_control"] = res.Headers.CacheControl.ToString(),
                        ["set_cookie"] = new JsonArray(res.Headers.SetCookie.Select(x => (JsonNode?)x).ToArray()),
                        ["body"] = Encoding.UTF8.GetString(bodyOut.ToArray()),
                        ["location"] = res.Headers.Location.Count == 0 ? null : res.Headers.Location.ToString(),
                    };
                    if (res.Headers.Allow.Count > 0)
                    {
                        outcome["allow"] = res.Headers.Allow.ToString();
                    }
                    return outcome;
                }
            case "click_ids.from_payment_metadata":
                return new Dictionary<string, object?> { ["value"] = client.ClickIds.FromPaymentMetadata(Json.ToNode(a.TryGetValue("payload", out var pl) ? pl : null)) };
            case "hash_for_ads":
                {
                    var h = HashForAds.Hash(Str(a, "email"), Str(a, "phone"));
                    var hashed = new Dictionary<string, object?>();
                    if (h.HashedEmail is not null)
                    {
                        hashed["hashed_email"] = h.HashedEmail;
                    }
                    if (h.HashedPhoneE164 is not null)
                    {
                        hashed["hashed_phone_e164"] = h.HashedPhoneE164;
                    }
                    if (h.HashedPhoneDigits is not null)
                    {
                        hashed["hashed_phone_digits"] = h.HashedPhoneDigits;
                    }
                    return hashed;
                }
            case "money.format":
                return new Dictionary<string, object?>
                {
                    ["value"] = a["value"] switch
                    {
                        decimal d => Clikgate.Money.FormatValue(d),
                        long l => Clikgate.Money.FormatValue(l),
                        string s => Clikgate.Money.FormatValue(s),
                        _ => throw new ArgumentException("unsupported value"),
                    },
                };
            case "identify_user":
                {
                    // the parsed form {app_id, installation_id} becomes the language's Installation, as the framework helpers give it
                    var parsed = a.TryGetValue("installation", out var inst) && inst is Dictionary<string, object?> pi
                        ? Installation.ParseHeader($"{Str(pi, "app_id")}:{Str(pi, "installation_id")}")
                        : null;
                    var identify = parsed is null
                        ? new IdentifyUserParams { Installation = Str(a, "installation") }
                        : IdentifyUserParams.For(parsed);
                    identify.ClickId = Str(a, "click_id");
                    identify.AppId = Str(a, "app_id") ?? identify.AppId;
                    identify.InstallationId = Str(a, "installation_id") ?? identify.InstallationId;
                    identify.CustomerId = Str(a, "customer_id");
                    identify.Label = Str(a, "label");
                    return await client.IdentifyUserAsync(identify, ro).ConfigureAwait(false);
                }
            case "payments.confirm":
                return await client.Payments.ConfirmAsync(ConfirmParams(a), ro).ConfigureAwait(false);
            case "payments.from":
            case "payments.build":
                {
                    var gateway = Str(a, "gateway");
                    var options = new PaymentHelperOptions { Goal = Str(a, "goal"), ClickId = Str(a, "click_id"), CustomerId = Str(a, "customer_id") };
                    var response = rawArgs?["response"];
                    // numbers reach the helper as their raw JSON text (JsonElement), never through a double
                    var text = response is JsonValue sv && sv.TryGetValue(out string? st) ? st : null;
                    var element = text is null ? JsonDocument.Parse(response?.ToJsonString() ?? "null").RootElement.Clone() : default;
                    if (call == "payments.build")
                    {
                        JsonObject? body = (gateway, text) switch
                        {
                            ("paystack", null) => client.Payments.BuildFromPaystack(element, options),
                            ("paystack", _) => client.Payments.BuildFromPaystack(text, options),
                            ("flutterwave", null) => client.Payments.BuildFromFlutterwave(element, options),
                            ("flutterwave", _) => client.Payments.BuildFromFlutterwave(text, options),
                            ("monnify", null) => client.Payments.BuildFromMonnify(element, options),
                            ("monnify", _) => client.Payments.BuildFromMonnify(text, options),
                            ("stripe", null) => client.Payments.BuildFromStripe(element, options),
                            ("stripe", _) => client.Payments.BuildFromStripe(text, options),
                            _ => throw new InvalidOperationException("runner: unknown gateway " + gateway),
                        };
                        return new JsonObject { ["value"] = body };
                    }
                    return (gateway, text) switch
                    {
                        ("paystack", null) => await client.Payments.FromPaystackAsync(element, options).ConfigureAwait(false),
                        ("paystack", _) => await client.Payments.FromPaystackAsync(text, options).ConfigureAwait(false),
                        ("flutterwave", null) => await client.Payments.FromFlutterwaveAsync(element, options).ConfigureAwait(false),
                        ("flutterwave", _) => await client.Payments.FromFlutterwaveAsync(text, options).ConfigureAwait(false),
                        ("monnify", null) => await client.Payments.FromMonnifyAsync(element, options).ConfigureAwait(false),
                        ("monnify", _) => await client.Payments.FromMonnifyAsync(text, options).ConfigureAwait(false),
                        ("stripe", null) => await client.Payments.FromStripeAsync(element, options).ConfigureAwait(false),
                        ("stripe", _) => await client.Payments.FromStripeAsync(text, options).ConfigureAwait(false),
                        _ => throw new InvalidOperationException("runner: unknown gateway " + gateway),
                    };
                }
            default:
                return await TypedStepAsync(client, call, a, p, ro).ConfigureAwait(false);
        }
    }

    private static async Task<JsonNode?> RunCaseAsync(JsonObject c)
    {
        var cl = (JsonObject)c["client"]!;
        var clock = new FakeClock((long)c["now_ms"]!);
        var logger = new CaptureLogger();
        var onError = new JsonArray();
        var rand = (c["random"] as JsonArray ?? []).Select(x => (double)x!).ToList();
        var draw = 0;
        var pm = cl["private_mode"];
        var options = new ClikgateOptions
        {
            ApiKey = Json.Str(cl["api_key"]),
            BaseUrl = Json.Str(cl["base_url"]),
            Timeout = TimeSpan.FromMilliseconds((long)cl["timeout_ms"]!),
            MaxRetries = (int)cl["max_retries"]!,
            SendMode = Json.Str(cl["send_mode"]) == "sync" ? SendMode.Sync : SendMode.Background,
            PrivateMode = Json.Bool(pm) == true ? PrivateMode.On : Json.Bool(pm) == false ? PrivateMode.Off : PrivateMode.Auto,
            ClickIdParam = Json.Str(cl["click_id_param"]),
            BatchSize = (int)cl["batch_size"]!,
            FlushInterval = TimeSpan.FromMilliseconds((long)cl["flush_interval_ms"]!),
            MaxQueueSize = (int)cl["max_queue_size"]!,
            ShutdownHooks = false,
            NoProxy = true,
            Logger = logger,
            Clock = clock,
            Messages = MessagesSteps.Options(cl["messages"] as JsonObject),
            Random = () => rand.Count == 0 ? 0.5 : rand[draw++ % rand.Count],
            OnError = (e, ctx) =>
            {
                var o = SerialiseError(e);
                o["events"] = new JsonArray(ctx.Events.Select(x => (JsonNode)new JsonObject { ["goal"] = x.Goal, ["reference"] = x.Reference }).ToArray());
                o["dropped"] = ctx.Dropped;
                o["operation"] = ctx.Operation;
                lock (onError)
                {
                    onError.Add(o);
                }
            },
        };
        JsonObject Outcome(JsonArray steps, JsonNode? constructError)
        {
            lock (logger.Logs)
            {
                lock (clock.Sleeps)
                {
                    lock (onError)
                    {
                        return new JsonObject
                        {
                            ["case_id"] = c["id"]!.DeepClone(),
                            ["language"] = "dotnet",
                            ["construct_error"] = constructError,
                            ["steps"] = steps,
                            ["sleeps_ms"] = new JsonArray(clock.Sleeps.Select(s => (JsonNode)s).ToArray()),
                            ["warnings"] = new JsonArray(logger.Warnings.Select(s => (JsonNode)s).ToArray()),
                            ["logs"] = new JsonArray(logger.Logs.Select(s => (JsonNode)s).ToArray()),
                            ["on_error"] = onError.DeepClone(),
                        };
                    }
                }
            }
        }
        ClikgateClient client;
        try
        {
            client = new ClikgateClient(options);
        }
        catch (Exception e)
        {
            return await ControlAsync("/finish", Outcome([], SerialiseError(e))).ConfigureAwait(false);
        }
        var steps = new JsonArray();
        var earlier = new List<ClikgateClient>();
        foreach (var s in (JsonArray)c["steps"]!)
        {
            var step = (JsonObject)s!;
            var a = Map(Decode(step["args"] ?? new JsonObject()));
            try
            {
                if (Json.Str(step["call"]) == "new_process")
                {
                    earlier.Add(client);
                    client = new ClikgateClient(options);
                    steps.Add(new JsonObject { ["result"] = null });
                    continue;
                }
                var result = await StepAsync(client, Json.Str(step["call"])!, a, clock, step["args"] as JsonObject).ConfigureAwait(false);
                steps.Add(new JsonObject { ["result"] = Canonical(result) });
            }
            catch (Exception e)
            {
                steps.Add(new JsonObject { ["error"] = SerialiseError(e) });
            }
        }
        var verdict = await ControlAsync("/finish", Outcome(steps, null)).ConfigureAwait(false);
        foreach (var one in earlier.Append(client))
        {
            await one.CloseAsync(TimeSpan.FromSeconds(1)).ConfigureAwait(false);
        }
        return verdict;
    }

    public static async Task<int> Main(string[] args)
    {
        var filter = Array.IndexOf(args, "--filter") is var fi and >= 0 && fi + 1 < args.Length ? args[fi + 1] : null;
        var verbose = args.Contains("--verbose");
        foreach (var k in new[] { "CLIKGATE_API_KEY", "CLIKGATE_BASE_URL", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy" })
        {
            Environment.SetEnvironmentVariable(k, null);
        }
        var dir = AppContext.BaseDirectory;
        string? mock = null;
        for (var d = new DirectoryInfo(dir); d is not null; d = d.Parent)
        {
            var candidate = Path.Combine(d.FullName, "conformance", "mock-server", "server.mjs");
            if (File.Exists(candidate))
            {
                mock = candidate;
                break;
            }
        }
        if (mock is null)
        {
            Console.Error.WriteLine("conformance: server/conformance/mock-server/server.mjs not found");
            return 1;
        }
        using var child = Process.Start(new ProcessStartInfo("node") { ArgumentList = { mock, "--port", "0" }, RedirectStandardOutput = true, UseShellExecute = false })!;
        var passed = 0;
        var failed = 0;
        try
        {
            string? line;
            while ((line = await child.StandardOutput.ReadLineAsync().ConfigureAwait(false)) is not null)
            {
                var m = Regex.Match(line.Trim(), "^CLIKGATE_MOCK_READY (.*)$");
                if (m.Success)
                {
                    _base = "http://127.0.0.1:" + JsonNode.Parse(m.Groups[1].Value)!["port"];
                    break;
                }
            }
            var cases = (JsonArray)(await ControlAsync("/cases?language=dotnet").ConfigureAwait(false))!["cases"]!;
            foreach (var cn in cases)
            {
                var c = (JsonObject)cn!;
                var id = Json.Str(c["id"])!;
                if (filter is not null && !id.Contains(filter, StringComparison.Ordinal))
                {
                    continue;
                }
                var started = (JsonObject)(await ControlAsync("/start", new JsonObject { ["case_id"] = id }).ConfigureAwait(false))!;
                var verdict = await RunCaseAsync(started).ConfigureAwait(false);
                if (Json.Bool(verdict?["ok"]) == true)
                {
                    passed++;
                    if (verbose)
                    {
                        Console.WriteLine("ok   " + id);
                    }
                }
                else
                {
                    failed++;
                    Console.WriteLine("FAIL " + id + ": " + Json.Str(c["description"]) + "\n  - " + string.Join("\n  - ", (verdict?["failures"] as JsonArray ?? []).Select(x => x?.ToString())));
                }
            }
        }
        finally
        {
            child.Kill();
        }
        Console.WriteLine("\nconformance (dotnet): " + passed + " passed, " + failed + " failed, " + (passed + failed) + " total");
        return failed > 0 || passed == 0 ? 1 : 0;
    }
}
