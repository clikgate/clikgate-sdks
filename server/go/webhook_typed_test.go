package clikgate

// Unit tests for the webhook event types and the typed accessors on WebhookEvent.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

func TestEventTypesMatchSpecAndOpenAPI(t *testing.T) {
	got := EventTypes()
	if !sort.StringsAreSorted(got) {
		t.Errorf("EventTypes must be sorted")
	}
	if len(got) != 121 {
		t.Errorf("expected 121 event types, got %d", len(got))
	}

	// SPEC 29.1 lists every type in one paragraph that starts "The list (121 types".
	spec, err := os.ReadFile(filepath.Join("..", "SPEC.md"))
	if err != nil {
		t.Fatal("SPEC.md not found")
	}
	text := string(spec)
	start := strings.Index(text, "The list (121 types")
	if start < 0 {
		t.Fatal("SPEC 29.1 list not found")
	}
	paragraph := text[start:]
	if end := strings.Index(paragraph, "\n\n"); end > 0 {
		paragraph = paragraph[:end]
	}
	var fromSpec []string
	for _, m := range regexp.MustCompile("`([a-z0-9_]+(?:\\.[a-z0-9_]+)+)`").FindAllStringSubmatch(paragraph, -1) {
		fromSpec = append(fromSpec, m[1])
	}
	sort.Strings(fromSpec)
	if strings.Join(fromSpec, ",") != strings.Join(got, ",") {
		t.Errorf("EventTypes differs from the SPEC 29.1 list")
	}

	// The public OpenAPI's webhooks are the same list.
	data, err := os.ReadFile(filepath.Join("..", "openapi", "openapi-public.json"))
	if err != nil {
		t.Fatal("openapi-public.json not found")
	}
	var doc struct {
		Webhooks map[string]any `json:"webhooks"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatal("openapi-public.json is not JSON")
	}
	fromAPI := make([]string, 0, len(doc.Webhooks))
	for k := range doc.Webhooks {
		fromAPI = append(fromAPI, k)
	}
	sort.Strings(fromAPI)
	// The creator rewards automation types (SPEC 44.3) are sent only while that is on for the organisation and
	// aren't published in the public OpenAPI yet: every other type must match it exactly.
	switched := map[string]bool{
		EventTypePartnerUserLinked: true, EventTypePartnerUserUnlinked: true, EventTypePartnerEarningDecisionNeeded: true,
		EventTypePartnerEarningHoldExtended: true, EventTypePartnerEarningRejected: true, EventTypePartnerMilestoneReached: true,
		EventTypePartnerRewardDeliveryFailed: true, EventTypePartnerRewardDeliveryOverdue: true, EventTypePartnerRewardDeliveryRequested: true,
	}
	var published []string
	for _, e := range got {
		if !switched[e] {
			published = append(published, e)
		}
	}
	if strings.Join(fromAPI, ",") != strings.Join(published, ",") {
		t.Errorf("EventTypes differs from the OpenAPI webhooks")
	}
	for _, e := range fromAPI {
		if switched[e] {
			t.Errorf("%s is published now: drop it from the switched list", e)
		}
	}
	if len(switched) != 9 {
		t.Errorf("expected 9 switched types")
	}

	// The returned slice is a copy.
	got[0] = "changed"
	if EventTypes()[0] == "changed" {
		t.Errorf("EventTypes must return a copy")
	}
	if EventTypeReferralQualified != "referral.qualified" || EventTypeLinkStatsHourly != "link.stats.hourly" {
		t.Errorf("constant names must follow the wire type")
	}
}

// eventFrom reads an event the way VerifyWebhook does (the JSON is kept).
func eventFrom(t *testing.T, eventType, object string) *WebhookEvent {
	t.Helper()
	var e WebhookEvent
	raw := `{"id":"evt_1","object":"event","type":"` + eventType + `","data":{"object":` + object + `}}`
	if err := decodeJSON([]byte(raw), &e); err != nil {
		t.Fatal("event JSON did not parse")
	}
	return &e
}

func TestWebhookTypedAccessors(t *testing.T) {
	referral := eventFrom(t, "referral.qualified", referralJSON)
	r := referral.AsReferral()
	if r == nil || r.ID != "ref_1" || r.Reward == nil || r.Reward.Referrer.Amount != "1500.00" {
		t.Fatalf("AsReferral must read the referral with its reward amounts")
	}
	if referral.AsReferrer() != nil || referral.AsConversion() != nil || referral.AsAlreadyReferred() != nil {
		t.Errorf("other accessors must give nil")
	}
	if !strings.Contains(string(r.RawJSON()), `"reward_snapshot"`) {
		t.Errorf("the typed object must keep its raw JSON")
	}

	// Family matching is by "<family>.", never a bare prefix.
	if eventFrom(t, "referrer.blocked", referrerJSON).AsReferral() != nil {
		t.Errorf("referrer.* is not a referral.* event")
	}
	if eventFrom(t, "referrer.blocked", referrerJSON).AsReferrer() == nil {
		t.Errorf("AsReferrer must match referrer.*")
	}

	// Exact types.
	already := eventFrom(t, "referral.already_referred", `{"object":"referral_already_referred","referral_id":"ref_1"}`)
	if already.AsAlreadyReferred() == nil || already.AsReferral() == nil {
		t.Errorf("referral.already_referred must work with AsAlreadyReferred (and AsReferral, as in Node)")
	}
	if eventFrom(t, "person.device_changed", `{"object":"device_change"}`).AsDeviceChange() == nil {
		t.Errorf("AsDeviceChange must match person.device_changed")
	}
	if eventFrom(t, "person.updated", `{"object":"device_change"}`).AsDeviceChange() != nil {
		t.Errorf("AsDeviceChange must match only person.device_changed")
	}
	if eventFrom(t, "customer.status_changed", `{"object":"customer_status_change"}`).AsCustomerStatusChange() == nil {
		t.Errorf("AsCustomerStatusChange must match customer.status_changed")
	}
	for _, typ := range []string{"segment.entered", "segment.left"} {
		if eventFrom(t, typ, `{"object":"segment_membership"}`).AsSegmentMembership() == nil {
			t.Errorf("AsSegmentMembership must match %s", typ)
		}
	}
	if eventFrom(t, "segment.updated", `{}`).AsSegmentMembership() != nil {
		t.Errorf("AsSegmentMembership must match only entered and left")
	}

	// Each family accessor.
	families := map[string]func(*WebhookEvent) bool{
		"goal.completed":          func(e *WebhookEvent) bool { return e.AsGoalEvent() != nil },
		"install.attributed":      func(e *WebhookEvent) bool { return e.AsInstall() != nil },
		"payment.verified":        func(e *WebhookEvent) bool { return e.AsPayment() != nil },
		"conversion.reversed":     func(e *WebhookEvent) bool { return e.AsConversion() != nil },
		"referral.created":        func(e *WebhookEvent) bool { return e.AsReferral() != nil },
		"referrer.unblocked":      func(e *WebhookEvent) bool { return e.AsReferrer() != nil },
		"referral.step_completed": func(e *WebhookEvent) bool { return e.AsReferral() != nil },
	}
	for typ, ok := range families {
		if !ok(eventFrom(t, typ, `{"id":"x"}`)) {
			t.Errorf("accessor for %s gave nil", typ)
		}
	}

	// data.object that isn't an object gives nil.
	for _, obj := range []string{`null`, `[]`, `"text"`, `5`} {
		if eventFrom(t, "referral.qualified", obj).AsReferral() != nil {
			t.Errorf("a non-object data.object must give nil")
		}
	}
	var noData WebhookEvent
	_ = decodeJSON([]byte(`{"type":"referral.qualified"}`), &noData)
	if noData.AsReferral() != nil {
		t.Errorf("a missing data must give nil")
	}
	var nilEvent *WebhookEvent
	if nilEvent.AsReferral() != nil || nilEvent.AsSegmentMembership() != nil {
		t.Errorf("a nil event must give nil")
	}

	// An event built in code (no kept JSON) reads Data.
	built := &WebhookEvent{Type: "goal.completed", Data: map[string]any{"object": map[string]any{"id": "gev_1"}}}
	if built.AsGoalEvent() == nil {
		t.Errorf("an event built in code must read Data")
	}
}
