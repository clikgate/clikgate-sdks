package clikgate

// The conformance runner's steps for custom referral codes (suite referral_codes). conformance_harness_test.go
// runs them through resourceStep.

import (
	"context"
	"encoding/json"
)

func init() {
	for _, call := range []string{
		"referral_codes.create", "referral_codes.list", "referral_codes.list_page", "referral_codes.get",
		"referral_codes.update", "referral_codes.disable", "referral_codes.enable", "referral_codes.check",
		"referral_codes.suggest",
	} {
		harnessCalls[call] = true
	}
}

// harnessReferralCodeOwner reads an owner into the matching constructor, or nil when there is none.
func harnessReferralCodeOwner(m map[string]any) *ReferralCodeOwner {
	if m == nil {
		return nil
	}
	switch str(m, "type") {
	case "person":
		if hasKey(m, "customer_id") {
			return ReferralCodeOwnerCustomer(str(m, "customer_id"), str(m, "display_name"))
		}
		return ReferralCodeOwnerReferrer(str(m, "referrer_id"))
	case "partner":
		return ReferralCodeOwnerPartner(str(m, "partner_id"))
	case "campaign":
		if hasKey(m, "name") {
			return ReferralCodeOwnerCampaign(str(m, "name"))
		}
		return ReferralCodeOwnerCampaignReferrer(str(m, "referrer_id"))
	}
	return nil
}

// harnessMaxUses reads max_uses (nil when absent or null).
func harnessMaxUses(q map[string]any) *int {
	if _, ok := q["max_uses"].(json.Number); !ok {
		return nil
	}
	return Int(intArg(q, "max_uses"))
}

// referralCodeStep runs referral_codes.*.
func (r *run) referralCodeStep(ctx context.Context, call string, a map[string]any, ro []RequestOption) (result any, err error, handled bool) {
	rc := r.client.ReferralCodes
	q := paramsOf(a)
	if q == nil {
		q = map[string]any{}
	}
	handled = true
	switch call {
	case "referral_codes.create", "referral_codes.update":
		from, ferr := dateArg(q["valid_from"])
		if ferr != nil {
			return nil, ferr, true
		}
		until, uerr := dateArg(q["valid_until"])
		if uerr != nil {
			return nil, uerr, true
		}
		owner := harnessReferralCodeOwner(objectOf(q, "owner"))
		if call == "referral_codes.create" {
			generate, _ := q["generate"].(bool)
			result, err = nilIfEmpty(rc.Create(ctx, ReferralCodeCreateParams{ProgramID: str(q, "program_id"), Owner: owner,
				Code: str(q, "code"), Generate: generate, ValidFrom: from, ValidUntil: until, MaxUses: harnessMaxUses(q),
				Platforms: stringList(q["platforms"]), Countries: stringList(q["countries"]), Label: str(q, "label")}, ro...))
			break
		}
		// A null value is an explicit "clear this field", sent as null.
		p := ReferralCodeUpdateParams{Owner: owner, ValidFrom: from, ValidUntil: until, MaxUses: harnessMaxUses(q),
			Platforms: stringList(q["platforms"]), Countries: stringList(q["countries"]), Label: str(q, "label"),
			Code: str(q, "code"), ProgramID: str(q, "program_id"),
			ClearValidFrom:  hasKey(q, "valid_from") && q["valid_from"] == nil,
			ClearValidUntil: hasKey(q, "valid_until") && q["valid_until"] == nil,
			ClearMaxUses:    hasKey(q, "max_uses") && q["max_uses"] == nil,
			ClearLabel:      hasKey(q, "label") && q["label"] == nil}
		result, err = nilIfEmpty(rc.Update(ctx, str(a, "code_id"), p, ro...))
	case "referral_codes.list", "referral_codes.list_page":
		p := ReferralCodeListParams{ProgramID: str(q, "program_id"), Origin: str(q, "origin"), Status: str(q, "status"),
			OwnerType: str(q, "owner_type"), ReferrerID: str(q, "referrer_id"), PartnerID: str(q, "partner_id"), Q: str(q, "q"),
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if call == "referral_codes.list" {
			result, err = itemsOf(ctx, rc.List(p, ro...), a)
		} else {
			result, err = nilIfEmpty(rc.ListPage(ctx, p, ro...))
		}
	case "referral_codes.get":
		result, err = nilIfEmpty(rc.Get(ctx, str(a, "code_id"), ro...))
	case "referral_codes.disable":
		result, err = nilIfEmpty(rc.Disable(ctx, str(a, "code_id"), ro...))
	case "referral_codes.enable":
		result, err = nilIfEmpty(rc.Enable(ctx, str(a, "code_id"), ro...))
	case "referral_codes.check":
		result, err = nilIfEmpty(rc.Check(ctx, str(a, "code"), ro...))
	case "referral_codes.suggest":
		result, err = nilIfEmpty(rc.Suggest(ctx, ro...))
	default:
		handled = false
	}
	return result, err, handled
}
