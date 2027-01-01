package clikgate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"
)

const referralCodeJSON = `{"object":"referral_code","id":"cod_1","code":"LAGOSFAIR","origin":"custom","status":"active","program_id":"rpg_1",` +
	`"owner":{"type":"person","referrer_id":"rfr_1","partner_id":null,"display_name":"Ada"},"label":null,"valid_from":null,` +
	`"valid_until":"2027-02-01T00:00:00Z","max_uses":500,"platforms":["ios"],"countries":[],"uses":3,"first_used_at":null,` +
	`"locked":true,"link_id":"lnk_1","url":"https://ciz.to/abc","code_url":null,"qr_path":"/v1/links/lnk_1/qr",` +
	`"created_by":{"type":"user","id":"usr_1"},"created_at":"2026-12-18T09:00:00Z","updated_at":"2026-12-18T09:00:00Z",` +
	`"stats":{"uses":3,"sign_ups":2,"goals":1,"new_paying_customers":1,"confirmed_revenue":[{"currency":"NGN","amount_minor":1250000}]},` +
	`"livemode":false,"brand_new":1}`

func TestReferralCodes(t *testing.T) {
	const customerID = "CUS-77-secret"
	const displayName = "Ada Secret-Name"
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch n {
		case 0:
			return 201, referralCodeJSON
		case 1:
			return 200, `{"object":"list","data":[` + referralCodeJSON + `],"has_more":true,"next_cursor":"cod_1"}`
		case 2:
			return 200, `{"object":"list","data":[{"object":"referral_code","id":"cod_2","origin":"program","created_by":null,"stats":null,"max_uses":null}],"has_more":false,"next_cursor":null}`
		case 7:
			return 200, `{"object":"referral_code_check","code":"LAGOSFAIR","available":false,"reason":"taken","message":"In use.","suggestions":["K7M2QX9A","P4N8RT2W","H6J9VB3C"],"livemode":false}`
		case 8:
			return 200, `{"object":"referral_code_suggestion","code":"K7M2QX9A","livemode":false}`
		default:
			return 200, referralCodeJSON
		}
	}}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()

	until := time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC)
	code, err := c.ReferralCodes.Create(ctx, ReferralCodeCreateParams{ProgramID: "rpg_1",
		Owner: ReferralCodeOwnerCustomer(customerID, displayName), Code: "lagosfair", ValidUntil: Time(until),
		MaxUses: Int(500), Platforms: []string{"ios"}, Countries: []string{}, Label: "Lagos fair"})
	if err != nil || code.ID != "cod_1" || code.Owner.ReferrerID != "rfr_1" || code.Owner.PartnerID != "" || *code.MaxUses != 500 ||
		code.Stats == nil || code.Stats.ConfirmedRevenue[0].AmountMinor != 1250000 || code.CreatedBy.ID != "usr_1" || code.CodeURL != "" {
		t.Fatalf("Create: %v %+v", err, code)
	}
	if b, _ := json.Marshal(code); !strings.Contains(string(b), `"brand_new":1`) {
		t.Error("the code must keep fields this SDK doesn't know")
	}
	codes, err := c.ReferralCodes.List(ReferralCodeListParams{ProgramID: "rpg_1", Status: "active", OwnerType: "person", Q: "lagos", Limit: 1}).Collect(ctx, 0)
	if err != nil || len(codes) != 2 || codes[1].CreatedBy != nil || codes[1].Stats != nil || codes[1].MaxUses != nil || codes[1].Origin != "program" {
		t.Fatalf("List: %v %+v", err, codes)
	}
	if _, err := c.ReferralCodes.Update(ctx, "cod_1", ReferralCodeUpdateParams{MaxUses: Int(1000), ClearValidUntil: true,
		ClearLabel: true, ClearValidFrom: true, ClearMaxUses: false, Platforms: []string{}}); err != nil {
		t.Fatalf("Update: %v", err)
	}
	if _, err := c.ReferralCodes.Update(ctx, "cod_1", ReferralCodeUpdateParams{Owner: ReferralCodeOwnerCampaign("Radio Lagos"),
		ClearMaxUses: true, Code: "LAGOS2027"}); err != nil {
		t.Fatalf("Update owner: %v", err)
	}
	if code, err := c.ReferralCodes.Disable(ctx, "cod_1"); err != nil || code.ID != "cod_1" {
		t.Fatalf("Disable: %v", err)
	}
	if _, err := c.ReferralCodes.Enable(ctx, "cod_1"); err != nil {
		t.Fatalf("Enable: %v", err)
	}
	check, err := c.ReferralCodes.Check(ctx, "lagosfair")
	if err != nil || check.Available || check.Reason != "taken" || len(check.Suggestions) != 3 {
		t.Fatalf("Check: %v %+v", err, check)
	}
	if sug, err := c.ReferralCodes.Suggest(ctx); err != nil || sug.Code != "K7M2QX9A" {
		t.Fatalf("Suggest: %v %+v", err, sug)
	}
	if got, err := c.ReferralCodes.ListPage(ctx, ReferralCodeListParams{StartingAfter: "cod_0", EndingBefore: "cod_9"}); err != nil || got == nil {
		t.Fatalf("ListPage: %v", err)
	}

	reqs := ts.requests()
	if len(reqs) != 10 {
		t.Fatalf("%d requests", len(reqs))
	}
	create := reqs[0]
	owner, _ := create.body["owner"].(map[string]any)
	if create.method != "POST" || create.path != "/v1/referral-codes" || create.idempotencyKey == "" ||
		owner["type"] != "person" || owner["customer_user_id"] != customerID || owner["display_name"] != displayName ||
		owner["customer_id"] != nil || create.body["code"] != "lagosfair" || create.body["valid_until"] != "2027-02-01T00:00:00Z" ||
		create.body["max_uses"] != float64(500) || create.body["label"] != "Lagos fair" {
		t.Errorf("create %+v", create)
	}
	if _, sent := create.body["generate"]; sent {
		t.Error("generate must be left out when false")
	}
	if countries, ok := create.body["countries"].([]any); !ok || len(countries) != 0 {
		t.Errorf("an empty non-nil list must be sent as []: %v", create.body["countries"])
	}
	if reqs[1].query != "program_id=rpg_1&status=active&owner_type=person&q=lagos&limit=1" {
		t.Errorf("list query %q", reqs[1].query)
	}
	if reqs[2].query != "program_id=rpg_1&status=active&owner_type=person&q=lagos&limit=1&starting_after=cod_1" {
		t.Errorf("second page query %q", reqs[2].query)
	}
	update := reqs[3]
	if update.method != "PATCH" || update.path != "/v1/referral-codes/cod_1" || len(update.body) != 5 ||
		update.body["max_uses"] != float64(1000) || update.body["valid_until"] != nil || update.body["label"] != nil || update.body["valid_from"] != nil {
		t.Errorf("update %+v", update)
	}
	for _, k := range []string{"valid_until", "label", "valid_from", "platforms"} {
		if _, ok := update.body[k]; !ok {
			t.Errorf("update must send %s", k)
		}
	}
	moved, _ := reqs[4].body["owner"].(map[string]any)
	if fmt.Sprint(moved) != "map[name:Radio Lagos type:campaign]" || reqs[4].body["max_uses"] != nil || reqs[4].body["code"] != "LAGOS2027" || len(reqs[4].body) != 3 {
		t.Errorf("update owner %+v", reqs[4])
	}
	for i, want := range map[int]string{5: "/v1/referral-codes/cod_1/disable", 6: "/v1/referral-codes/cod_1/enable", 8: "/v1/referral-codes/generate"} {
		if reqs[i].method != "POST" || reqs[i].path != want || len(reqs[i].body) != 0 {
			t.Errorf("request %d: %+v, want POST %s without a body", i, reqs[i], want)
		}
	}
	if reqs[9].query != "starting_after=cod_0&ending_before=cod_9" {
		t.Errorf("list page query %q", reqs[9].query)
	}
	if reqs[7].path != "/v1/referral-codes/check" || reqs[7].body["code"] != "lagosfair" {
		t.Errorf("check %+v", reqs[7])
	}
	for _, secret := range []string{customerID, displayName} {
		if log.contains(secret) {
			t.Errorf("%q in the log", secret)
		}
	}
}

func TestReferralCodesOwners(t *testing.T) {
	cases := []struct {
		owner *ReferralCodeOwner
		want  string
	}{
		{ReferralCodeOwnerCustomer("user-1", ""), `{"customer_user_id":"user-1","type":"person"}`},
		{ReferralCodeOwnerReferrer("rfr_1"), `{"referrer_id":"rfr_1","type":"person"}`},
		{ReferralCodeOwnerPartner("prt_1"), `{"partner_id":"prt_1","type":"partner"}`},
		{ReferralCodeOwnerCampaign("Radio Lagos"), `{"name":"Radio Lagos","type":"campaign"}`},
		{ReferralCodeOwnerCampaignReferrer("rfr_2"), `{"referrer_id":"rfr_2","type":"campaign"}`},
	}
	for _, tc := range cases {
		w, err := tc.owner.wire()
		b, _ := json.Marshal(w)
		if err != nil || string(b) != tc.want {
			t.Errorf("%s: %v %s, want %s", tc.owner, err, b, tc.want)
		}
	}
	secret := ReferralCodeOwnerCustomer("CUS-secret", "Secret Name")
	for _, shown := range []string{secret.String(), fmt.Sprintf("%v %+v %#v %s", secret, secret, secret, secret), slog.AnyValue(secret).Resolve().String()} {
		if strings.Contains(shown, "CUS-secret") || strings.Contains(shown, "Secret Name") {
			t.Errorf("an owner shows its customer ID or display name: %s", shown)
		}
	}
	if secret.Type() != "person" || (*ReferralCodeOwner)(nil).Type() != "" {
		t.Error("Type")
	}
}

func TestReferralCodesLocalChecks(t *testing.T) {
	ts := &testServer{}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	param := func(err error) string {
		var e *Error
		if !errors.As(err, &e) || e.Code != "invalid_argument" || e.Kind != KindInvalidRequest || e.HTTPStatus != 0 {
			return "not a local error: " + errString(err)
		}
		return e.Param
	}
	owner := ReferralCodeOwnerReferrer("rfr_1")
	checks := []struct {
		want string
		run  func() error
	}{
		{"program_id", func() error {
			_, err := c.ReferralCodes.Create(ctx, ReferralCodeCreateParams{Owner: owner, Generate: true})
			return err
		}},
		{"owner", func() error {
			_, err := c.ReferralCodes.Create(ctx, ReferralCodeCreateParams{ProgramID: "rpg_1", Generate: true})
			return err
		}},
		{"customer_id", func() error {
			_, err := c.ReferralCodes.Create(ctx, ReferralCodeCreateParams{ProgramID: "rpg_1", Owner: ReferralCodeOwnerCustomer("", "Ada"), Generate: true})
			return err
		}},
		{"customer_id", func() error {
			_, err := c.ReferralCodes.Update(ctx, "cod_1", ReferralCodeUpdateParams{Owner: ReferralCodeOwnerCustomer("", "")})
			return err
		}},
		{"code_id", func() error { _, err := c.ReferralCodes.Get(ctx, ""); return err }},
		{"code_id", func() error {
			_, err := c.ReferralCodes.Update(ctx, "", ReferralCodeUpdateParams{Label: "x"})
			return err
		}},
		{"code_id", func() error { _, err := c.ReferralCodes.Disable(ctx, ""); return err }},
		{"code_id", func() error { _, err := c.ReferralCodes.Enable(ctx, ".."); return err }},
		{"code", func() error { _, err := c.ReferralCodes.Check(ctx, ""); return err }},
		{"label", func() error {
			_, err := c.ReferralCodes.Update(ctx, "cod_1", ReferralCodeUpdateParams{Label: "x", ClearLabel: true})
			return err
		}},
		{"max_uses", func() error {
			_, err := c.ReferralCodes.Update(ctx, "cod_1", ReferralCodeUpdateParams{MaxUses: Int(5), ClearMaxUses: true})
			return err
		}},
	}
	for i, ch := range checks {
		if got := param(ch.run()); got != ch.want {
			t.Errorf("check %d: param %q, want %q", i, got, ch.want)
		}
	}
	if n := len(ts.requests()); n != 0 {
		t.Errorf("%d requests sent", n)
	}
}

func TestReferralCodeSentinels(t *testing.T) {
	cases := map[string]error{
		"custom_referral_codes_unavailable": ErrCustomReferralCodesUnavailable, "code_taken": ErrCodeTaken,
		"code_or_generate": ErrCodeOrGenerate, "invalid_owner": ErrInvalidOwner, "invalid_validity": ErrInvalidValidity,
		"invalid_platforms": ErrInvalidPlatforms, "invalid_countries": ErrInvalidCountries, "invalid_update": ErrInvalidUpdate,
		"owner_code_limit": ErrOwnerCodeLimit, "code_locked": ErrCodeLocked, "partner_in_other_program": ErrPartnerInOtherProgram,
		"program_code_read_only": ErrProgramCodeReadOnly, "daily_code_limit": ErrDailyCodeLimit,
	}
	for code, sentinel := range cases {
		if !errors.Is(error(&Error{Kind: KindConflict, Code: code}), sentinel) {
			t.Errorf("%s: errors.Is with its sentinel = false", code)
		}
		if errors.Is(&Error{Kind: KindConflict, Code: "other"}, sentinel) {
			t.Errorf("%s: sentinel matched another code", code)
		}
	}
}
