using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;

namespace Clikgate.Conformance;

/// <summary>The <c>creator_programme.*</c> calls of the runner.</summary>
internal static class CreatorProgrammeSteps
{
    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var value) ? value : null;

    private static string? Str(Dictionary<string, object?> map, string key) => Get(map, key) as string;

    private static int? Int(Dictionary<string, object?> map, string key) => Get(map, key) is long l ? (int)l : null;

    private static long? Long(Dictionary<string, object?> map, string key) => Get(map, key) is long l ? l : null;

    private static async Task<Dictionary<string, object?>> ItemsAsync<T>(IAsyncEnumerable<T> items, object? max)
        where T : WireRecord
    {
        var list = new List<JsonNode?>();
        await foreach (var x in items.ConfigureAwait(false))
        {
            list.Add(x.Raw.DeepClone());
            if (max is long m && list.Count >= m)
            {
                break;
            }
        }
        return new Dictionary<string, object?> { ["items"] = new JsonArray(list.ToArray()) };
    }

    private static ListCreatorEarningsParams EarningList(Dictionary<string, object?> p) => new()
    {
        Status = Str(p, "status"),
        PartnerId = Str(p, "partner_id"),
        RewardType = Str(p, "reward_type"),
        Limit = Int(p, "limit"),
        StartingAfter = Str(p, "starting_after"),
        EndingBefore = Str(p, "ending_before"),
    };

    private static ListCreatorsParams CreatorList(Dictionary<string, object?> p) => new()
    {
        Status = Str(p, "status"),
        Search = Str(p, "search"),
        GroupId = Str(p, "group_id"),
        Limit = Int(p, "limit"),
        StartingAfter = Str(p, "starting_after"),
        EndingBefore = Str(p, "ending_before"),
    };

    private static List<CreatorMilestoneInput>? Milestones(object? o) =>
        o is List<object?> items
            ? items.OfType<Dictionary<string, object?>>().Select(m => new CreatorMilestoneInput
            {
                Id = Str(m, "id"),
                Trigger = Str(m, "trigger"),
                GoalKey = Str(m, "goal_key"),
                Count = Long(m, "count"),
                AmountMinor = Long(m, "amount_minor"),
                Reward = Get(m, "reward") is Dictionary<string, object?> r
                    ? new CreatorMilestoneRewardInput
                    {
                        Type = Str(r, "type"),
                        Label = Str(r, "label"),
                        RewardKey = Str(r, "reward_key"),
                        Quantity = Long(r, "quantity"),
                        ValueMinor = Long(r, "value_minor"),
                        Delivery = Str(r, "delivery"),
                    }
                    : null,
            }).ToList()
            : null;

    public static async Task<object?> StepAsync(ClikgateClient client, string call, Dictionary<string, object?> a, Dictionary<string, object?> p, RequestOptions? ro)
    {
        var cp = client.CreatorProgramme;
        var program = Str(a, "program_id") ?? string.Empty;
        var earning = Str(a, "earning_id") ?? string.Empty;
        var partner = Str(a, "partner_id") ?? string.Empty;
        switch (call)
        {
            case "creator_programme.list_earnings":
                return await ItemsAsync(cp.ListEarningsAsync(program, EarningList(p)), Get(a, "max_items")).ConfigureAwait(false);
            case "creator_programme.list_earnings_page":
                return await cp.ListEarningsPageAsync(program, EarningList(p)).ConfigureAwait(false);
            case "creator_programme.list_creators":
                return await ItemsAsync(cp.ListCreatorsAsync(program, CreatorList(p)), Get(a, "max_items")).ConfigureAwait(false);
            case "creator_programme.list_creators_page":
                return await cp.ListCreatorsPageAsync(program, CreatorList(p)).ConfigureAwait(false);
            case "creator_programme.get_creator":
                return await cp.GetCreatorAsync(program, partner).ConfigureAwait(false);
            case "creator_programme.add_creator":
                return await cp.AddCreatorAsync(program, new AddCreatorParams
                {
                    DisplayName = Str(p, "display_name"),
                    Email = Str(p, "email"),
                    Handles = Get(p, "handles") is List<object?> hs ? hs.OfType<string>().ToList() : null,
                    Code = Str(p, "code"),
                    SendInvitation = Get(p, "send_invitation") as bool?,
                    GroupId = Str(p, "group_id"),
                    ExternalUserId = Str(p, "external_user_id"),
                }, ro).ConfigureAwait(false);
            case "creator_programme.approve":
                return await cp.ApproveAsync(program, earning, ro).ConfigureAwait(false);
            case "creator_programme.reject":
                return await cp.RejectAsync(program, earning, new RejectEarningParams { ReasonCode = Str(p, "reason_code"), Note = Str(p, "note") }, ro).ConfigureAwait(false);
            case "creator_programme.hold":
                return await cp.HoldAsync(program, earning, new HoldEarningParams { Days = Int(p, "days"), ReasonCode = Str(p, "reason_code"), Note = Str(p, "note") }, ro).ConfigureAwait(false);
            case "creator_programme.reverse":
                return await cp.ReverseAsync(program, earning, new ReverseEarningParams { ReasonCode = Str(p, "reason_code"), Note = Str(p, "note") }, ro).ConfigureAwait(false);
            case "creator_programme.mark_delivered":
                return await cp.MarkDeliveredAsync(program, earning, new MarkDeliveredParams { Reference = Str(p, "reference") }, ro).ConfigureAwait(false);
            case "creator_programme.mark_delivery_failed":
                return await cp.MarkDeliveryFailedAsync(program, earning, new MarkDeliveryFailedParams { Reason = Str(p, "reason"), Note = Str(p, "note") }, ro).ConfigureAwait(false);
            case "creator_programme.retry_delivery":
                return await cp.RetryDeliveryAsync(program, earning, ro).ConfigureAwait(false);
            case "creator_programme.mark_given":
                return await cp.MarkGivenAsync(program, earning, new MarkDeliveredParams { Reference = Str(p, "reference") }, ro).ConfigureAwait(false);
            case "creator_programme.link_user":
                return await cp.LinkUserAsync(program, partner, new LinkCreatorUserParams { ExternalUserId = Str(p, "external_user_id"), PersonId = Str(p, "person_id") }, ro).ConfigureAwait(false);
            case "creator_programme.unlink_user":
                return await cp.UnlinkUserAsync(program, partner, ro).ConfigureAwait(false);
            case "creator_programme.add_statement_adjustment":
                return await cp.AddStatementAdjustmentAsync(program, partner, new AddStatementAdjustmentParams { Month = Str(p, "month"), Text = Str(p, "text"), AmountMinor = Long(p, "amount_minor") }, ro).ConfigureAwait(false);
            case "creator_programme.create_test_reward":
                return await cp.CreateTestRewardAsync(program, ro).ConfigureAwait(false);
            case "creator_programme.get_linked_user":
                return await cp.GetLinkedUserAsync(program, partner, ro).ConfigureAwait(false);
            case "creator_programme.list_statement_adjustments":
                return await cp.ListStatementAdjustmentsAsync(program, partner, Str(a, "month") ?? string.Empty, ro).ConfigureAwait(false);
            case "creator_programme.get_decision_settings":
                return await cp.GetDecisionSettingsAsync(program, ro).ConfigureAwait(false);
            case "creator_programme.update_decision_settings":
                return await cp.UpdateDecisionSettingsAsync(program, new UpdateDecisionSettingsParams
                {
                    DecisionMode = Str(p, "decision_mode"),
                    DecisionTimeoutDays = Int(p, "decision_timeout_days"),
                    DecisionTimeoutAction = Str(p, "decision_timeout_action"),
                    DeliveryOverdueHours = Int(p, "delivery_overdue_hours"),
                }, ro).ConfigureAwait(false);
            case "creator_programme.get_milestones":
                return await cp.GetMilestonesAsync(program, ro).ConfigureAwait(false);
            case "creator_programme.update_milestones":
                return await cp.UpdateMilestonesAsync(program, Milestones(Get(a, "milestones")), ro).ConfigureAwait(false);
            case "creator_programme.reason_codes":
                return new Dictionary<string, object?> { ["reject"] = RejectReason.All.ToList(), ["delivery_failed"] = DeliveryFailReason.All.ToList() };
            default:
                throw new InvalidOperationException("runner: unknown call " + call);
        }
    }
}
