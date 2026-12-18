package clikgate

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	testClickID      = "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6"
	testInstallation = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP:0b6f4f7e-2f1c-4c8e-9a7d-3c2b1a0f9e8d"
)

func TestMiddlewarePutsIDsInContext(t *testing.T) {
	var gotID string
	var gotInst *Installation
	h := Middleware(nil)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotID = ClickIDFromContext(r.Context())
		gotInst = InstallationFromContext(r.Context())
	}))
	r := httptest.NewRequest("GET", "https://shop.example/p?cgid="+testClickID, nil)
	r.Header.Set(InstallationHeader, testInstallation)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if gotID != testClickID {
		t.Error("the click ID must be in the context")
	}
	if gotInst == nil || gotInst.AppID != "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP" {
		t.Error("the installation must be in the context")
	}
	if len(w.Header().Values("Set-Cookie")) != 2 {
		t.Error("an ID from the query must be stored in cookies")
	}
}

func TestMiddlewarePersistRules(t *testing.T) {
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})
	// From a cookie: nothing is written again.
	r := httptest.NewRequest("GET", "https://shop.example/", nil)
	r.Header.Set("Cookie", "_cg_cgid="+testClickID)
	w := httptest.NewRecorder()
	Middleware(nil)(next).ServeHTTP(w, r)
	if len(w.Header().Values("Set-Cookie")) != 0 {
		t.Error("an ID from a cookie must not be written again")
	}
	// WithPersist(false): never written.
	r = httptest.NewRequest("GET", "https://shop.example/?cgid="+testClickID, nil)
	w = httptest.NewRecorder()
	Middleware(nil, WithPersist(false))(next).ServeHTTP(w, r)
	if len(w.Header().Values("Set-Cookie")) != 0 {
		t.Error("WithPersist(false) must not write cookies")
	}
	// An invalid ID is ignored.
	var got string
	r = httptest.NewRequest("GET", "https://shop.example/?cgid=nope", nil)
	Middleware(nil)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got = ClickIDFromContext(r.Context()) })).ServeHTTP(httptest.NewRecorder(), r)
	if got != "" {
		t.Error("an invalid ID must be ignored")
	}
	// WithCookieOptions reaches the cookie line.
	r = httptest.NewRequest("GET", "https://shop.example/?cgid="+testClickID, nil)
	w = httptest.NewRecorder()
	Middleware(nil, WithCookieOptions(CookieOptions{Domain: "shop.example"}))(next).ServeHTTP(w, r)
	if !strings.Contains(strings.Join(w.Header().Values("Set-Cookie"), "\n"), "Domain=shop.example") {
		t.Error("the cookie options must be used")
	}
}

func TestMiddlewareUsesClientParam(t *testing.T) {
	c, _, _ := newTestClient(t, nil, WithClickIDParam("ref"))
	var got string
	h := Middleware(c)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got = ClickIDFromContext(r.Context()) }))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "https://shop.example/?ref="+testClickID, nil))
	if got != testClickID {
		t.Error("the client's click ID parameter must be used")
	}
}

func TestContextHelpersOnEmptyContext(t *testing.T) {
	if ClickIDFromContext(context.Background()) != "" || InstallationFromContext(context.Background()) != nil {
		t.Error("an empty context has no IDs")
	}
}

func TestKeepHandlerDays(t *testing.T) {
	for _, days := range []int{-1, 401} {
		if _, err := KeepClickIDHandler(KeepOptions{Days: days}); err == nil {
			t.Errorf("days %d must be refused", days)
		}
	}
	if _, err := KeepClickIDHandler(KeepOptions{}); err != nil {
		t.Error("the default must work")
	}
}

func TestPackageLevelClickIDHelpers(t *testing.T) {
	r := httptest.NewRequest("GET", "https://shop.example/?cgid="+testClickID, nil)
	if ClickIDFromRequest(r) != testClickID {
		t.Error("ClickIDFromRequest")
	}
	line, err := ClickIDCookieHeader(testClickID, CookieOptions{})
	if err != nil || !strings.HasPrefix(line, "_cg_cgid=") {
		t.Error("ClickIDCookieHeader")
	}
	if _, err := ClickIDCookieHeader("bad", CookieOptions{}); err == nil {
		t.Error("an invalid ID must be refused")
	}
	w := httptest.NewRecorder()
	if err := PersistClickID(w, r, testClickID, CookieOptions{}); err != nil || len(w.Header().Values("Set-Cookie")) != 2 {
		t.Error("PersistClickID")
	}
	if ClickIDFromPaymentMetadata(map[string]any{"metadata": map[string]any{"clikgate_click_id": testClickID}}) != testClickID {
		t.Error("ClickIDFromPaymentMetadata")
	}
	if ClickIDContext(r).ClickID != testClickID {
		t.Error("ClickIDContext")
	}
	var o GoalOptions
	ClickIDContext(r).ApplyTo(&o)
	if o.ClickID != testClickID {
		t.Error("ApplyTo")
	}
}

func TestKnownCustomersBatches(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		return 200, fmt.Sprintf(`{"accepted":%d,"refused":1,"refused_by_reason":{"invalid_customer_id":1}}`, len(s.body["customers"].([]any))-1)
	}}
	c, _, _ := newTestClient(t, ts)
	list := make([]KnownCustomer, KnownCustomersBatchSize+5)
	for i := range list {
		list[i] = KnownCustomer{CustomerID: fmt.Sprint("u_", i)}
	}
	list[0].CustomerSince = "2024-03-02T23:30:00-02:00"
	res, err := c.KnownCustomers.Import(context.Background(), list, WithIdempotencyKey("import-1"))
	if err != nil {
		t.Fatal(err)
	}
	if res.Accepted != int64(len(list)-2) || res.Refused != 2 || res.RefusedByReason["invalid_customer_id"] != 2 {
		t.Error("the answers must be summed")
	}
	reqs := ts.requests()
	if len(reqs) != 2 || reqs[0].idempotencyKey != "import-1-0" || reqs[1].idempotencyKey != "import-1-1" {
		t.Fatal("want two batches with their own idempotency keys")
	}
	first := reqs[0].body["customers"].([]any)[0].(map[string]any)
	if first["customer_since"] != "2024-03-03" {
		t.Error("customer_since must be sent as its UTC day")
	}
}

func TestKnownCustomersEdges(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) { return 200, `{"removed":true}` }}
	c, _, _ := newTestClient(t, ts)
	res, err := c.KnownCustomers.Import(context.Background(), nil)
	if err != nil || res.Accepted != 0 || len(ts.requests()) != 0 {
		t.Error("an empty list sends nothing")
	}
	if _, err := c.KnownCustomers.Import(context.Background(), []KnownCustomer{{CustomerID: "u", CustomerSince: "March"}}); err == nil {
		t.Error("a bad date must be refused")
	}
	removed, err := c.KnownCustomers.Remove(context.Background(), "u_1")
	if err != nil || !removed.Removed || ts.requests()[0].body["customer_id"] != "u_1" {
		t.Error("Remove must send the ID in the body")
	}
	if _, err := c.KnownCustomers.Remove(context.Background(), ""); err == nil {
		t.Error("an empty ID must be refused")
	}

	private, _, _ := newTestClient(t, ts, WithPrivateMode(PrivateOn))
	_, err = private.KnownCustomers.Import(context.Background(), []KnownCustomer{{CustomerID: "u"}})
	if !errors.Is(err, ErrConflict) {
		t.Error("private mode must refuse Import")
	}
	if _, err := private.KnownCustomers.Remove(context.Background(), "u"); !errors.Is(err, ErrConflict) {
		t.Error("private mode must refuse Remove")
	}
}

func TestConversionsReverseNeedsID(t *testing.T) {
	c, _, _ := newTestClient(t, nil)
	if _, err := c.Conversions.Reverse(context.Background(), "", Params{}); err == nil {
		t.Error("an empty ID must be refused")
	}
}

func TestWebhooksVerifyWithClientClock(t *testing.T) {
	c, _, _ := newTestClient(t, nil)
	body := []byte(`{"id":"evt_1","type":"conversion.attributed","data":{}}`)
	stamp := fmt.Sprint(time.UnixMilli(1793016000000).Unix())
	header := "t=" + stamp + ",v1=" + expectedSignature("whsec_test", stamp, body)
	if _, err := c.Webhooks.Verify(body, header, "whsec_test"); err != nil {
		t.Fatal("a fresh signature must verify")
	}
	if _, err := c.Webhooks.VerifyAny(body, header, []string{"whsec_old", "whsec_test"}); err != nil {
		t.Fatal("any matching secret must verify")
	}
	if _, err := c.Webhooks.Verify(body, header, "whsec_other"); err == nil {
		t.Fatal("a wrong secret must fail")
	}
	if _, err := VerifyWebhook(body, header, "whsec_test"); err == nil {
		t.Fatal("the real clock is years before the stamp, so it must fail the tolerance")
	}
}

func TestFormatValueRefusesFloats(t *testing.T) {
	for _, v := range []any{1.5, float32(2), 0.0} {
		if _, err := FormatValue(v); err == nil {
			t.Errorf("%T must be refused", v)
		}
	}
	for _, v := range []any{Money("1500.50"), "2000000", 7, int64(9), big.NewInt(12)} {
		if _, err := FormatValue(v); err != nil {
			t.Errorf("%T must be accepted", v)
		}
	}
}

// TestNoFloatFields checks that no exported struct of the SDK (options, params and models) holds a float: money and counts must never lose precision.
func TestNoFloatFields(t *testing.T) {
	types := []any{GoalOptions{}, BatchEvent{}, ReverseOptions{}, SendFailure{}, EventRef{}, CookieOptions{},
		VisitorContext{}, KeepOptions{}, Installation{}, IdentifyOptions{}, PersonIdentified{}, IdentityTokenOptions{},
		HashedIdentifiers{}, VerifyOptions{}, KnownCustomer{}, KnownCustomersImportResult{}, KnownCustomerRemoved{},
		// Links, payments, referrals, privacy, people, installs, codes, customers, segments and webhook objects.
		GetOrCreateReferrerParams{}, ReferralListParams{}, CompleteStepParams{}, ReferrerImportRow{},
		UpdateReferrerParams{}, FindReferrerParams{}, PrivacyRequestParams{}, PeopleSearchOptions{}, CodeRedeemParams{},
		CodeSubject{}, CodeLocation{}, QROptions{}, PaymentConfirmParams{}, PaymentHelperOptions{},
		PaymentConfirmation{}, PrivacyRequest{}, Person{}, PersonLink{}, PersonSummary{}, PersonSearchPage{}, Install{},
		CodeRedemption{}, RedeemedCode{}, CodeReferralError{}, PaymentReport{}, WebhookGoalEvent{}, DeviceChange{},
		DeviceChangeSide{}, CustomerFilters{}, CustomerListParams{}, CustomerTimelineOptions{}, SegmentCreateParams{},
		SegmentUpdateParams{}, SegmentMembersOptions{}, ObjectRef{}, NamedRef{}, PersonRef{}, Link{}, LinkURL{},
		LinkWarning{}, LinkChangeRequest{}, LinkUpdateResult{}, LinkPage{}, QRCode{}, Click{}, Referrer{},
		ReferrerStats{}, RewardInfo{}, RewardSide{}, Referral{}, ReferralReferrer{}, ReferralReferee{}, ReferralStep{},
		ReferralStateChange{}, ReferralAlreadyReferred{}, ReferralProgram{}, ListPage[*Referral]{}, Job{}, JobResult{},
		JobError{}, Customer{}, FirstArrival{}, CustomerReferrer{}, CustomerPaid{}, CustomerActivity{},
		CustomerStatus{}, CustomerPage{}, CustomerTimeline{}, TimelineEntry{}, CustomerDeletion{}, Segment{},
		SegmentList{}, SegmentMember{}, SegmentMemberPage{}, SegmentSummary{}, SegmentSizeDay{}, SegmentMovement{},
		SegmentSample{}, CustomerStatusChange{}, SegmentMembership{}, Conversion{}, WebhookEvent{}}
	seenTypes := map[reflect.Type]bool{}
	var walk func(reflect.Type, string)
	walk = func(rt reflect.Type, path string) {
		switch rt.Kind() {
		case reflect.Float32, reflect.Float64:
			t.Errorf("%s is a float", path)
		case reflect.Ptr, reflect.Slice, reflect.Array, reflect.Map:
			walk(rt.Elem(), path)
		case reflect.Struct:
			if seenTypes[rt] {
				return
			}
			seenTypes[rt] = true
			for i := 0; i < rt.NumField(); i++ {
				if f := rt.Field(i); f.IsExported() {
					walk(f.Type, path+"."+f.Name)
				}
			}
		}
	}
	for _, v := range types {
		rt := reflect.TypeOf(v)
		walk(rt, rt.Name())
	}
}
