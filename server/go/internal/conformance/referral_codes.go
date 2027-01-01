package main

// The custom referral code calls (suite referral_codes).

import (
	"context"
	"encoding/json"

	clikgate "github.com/clikgate/clikgate-go"
)

// referralCodeOwnerArg reads an owner ({type, customer_id?, display_name?, referrer_id?, partner_id?, name?}) into
// the matching constructor, or nil when there is none.
func referralCodeOwnerArg(m map[string]any) *clikgate.ReferralCodeOwner {
	if m == nil {
		return nil
	}
	switch str(m, "type") {
	case "person":
		if has(m, "customer_id") {
			return clikgate.ReferralCodeOwnerCustomer(str(m, "customer_id"), str(m, "display_name"))
		}
		return clikgate.ReferralCodeOwnerReferrer(str(m, "referrer_id"))
	case "partner":
		return clikgate.ReferralCodeOwnerPartner(str(m, "partner_id"))
	case "campaign":
		if has(m, "name") {
			return clikgate.ReferralCodeOwnerCampaign(str(m, "name"))
		}
		return clikgate.ReferralCodeOwnerCampaignReferrer(str(m, "referrer_id"))
	}
	return nil
}

// referralCodeMaxUses reads max_uses (nil when absent or null).
func referralCodeMaxUses(q map[string]any) *int {
	if _, ok := q["max_uses"].(json.Number); !ok {
		return nil
	}
	n := intArg(q, "max_uses")
	return &n
}

// referralCodeStep runs referral_codes.*.
func (r *caseRun) referralCodeStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	rc := r.client.ReferralCodes
	ro := reqOpts(a)
	handled = true
	switch call {
	case "referral_codes.create":
		q := paramsMap(a)
		from, ferr := dateArg("valid_from", q["valid_from"])
		if ferr != nil {
			return nil, ferr, true
		}
		until, uerr := dateArg("valid_until", q["valid_until"])
		if uerr != nil {
			return nil, uerr, true
		}
		generate, _ := q["generate"].(bool)
		p := clikgate.ReferralCodeCreateParams{ProgramID: str(q, "program_id"), Owner: referralCodeOwnerArg(mapArg(q, "owner")),
			Code: str(q, "code"), Generate: generate, ValidFrom: from, ValidUntil: until, MaxUses: referralCodeMaxUses(q),
			Platforms: stringList(q["platforms"]), Countries: stringList(q["countries"]), Label: str(q, "label")}
		result, err = model(rc.Create(ctx, p, ro...))
	case "referral_codes.list", "referral_codes.list_page":
		q := paramsMap(a)
		p := clikgate.ReferralCodeListParams{ProgramID: str(q, "program_id"), Origin: str(q, "origin"), Status: str(q, "status"),
			OwnerType: str(q, "owner_type"), ReferrerID: str(q, "referrer_id"), PartnerID: str(q, "partner_id"), Q: str(q, "q"),
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if call == "referral_codes.list" {
			result, err = items(ctx, rc.List(p, ro...), a)
		} else {
			result, err = model(rc.ListPage(ctx, p, ro...))
		}
	case "referral_codes.get":
		result, err = model(rc.Get(ctx, str(a, "code_id"), ro...))
	case "referral_codes.update":
		q := paramsMap(a)
		from, ferr := dateArg("valid_from", q["valid_from"])
		if ferr != nil {
			return nil, ferr, true
		}
		until, uerr := dateArg("valid_until", q["valid_until"])
		if uerr != nil {
			return nil, uerr, true
		}
		p := clikgate.ReferralCodeUpdateParams{Owner: referralCodeOwnerArg(mapArg(q, "owner")), ValidFrom: from, ValidUntil: until,
			MaxUses: referralCodeMaxUses(q), Platforms: stringList(q["platforms"]), Countries: stringList(q["countries"]),
			Label: str(q, "label"), Code: str(q, "code"), ProgramID: str(q, "program_id")}
		// A null value is an explicit "clear this field", sent as null.
		p.ClearValidFrom = has(q, "valid_from") && q["valid_from"] == nil
		p.ClearValidUntil = has(q, "valid_until") && q["valid_until"] == nil
		p.ClearMaxUses = has(q, "max_uses") && q["max_uses"] == nil
		p.ClearLabel = has(q, "label") && q["label"] == nil
		result, err = model(rc.Update(ctx, str(a, "code_id"), p, ro...))
	case "referral_codes.disable":
		result, err = model(rc.Disable(ctx, str(a, "code_id"), ro...))
	case "referral_codes.enable":
		result, err = model(rc.Enable(ctx, str(a, "code_id"), ro...))
	case "referral_codes.check":
		result, err = model(rc.Check(ctx, str(a, "code"), ro...))
	case "referral_codes.suggest":
		result, err = model(rc.Suggest(ctx, ro...))
	default:
		handled = false
	}
	return result, err, handled
}
