package clikgate

// Unit tests for the resource calls: links, clicks, referrals, privacy, people, installs, codes, customers and
// segments. Each test checks the request (method, encoded path, query, idempotency key, exact JSON body) and how
// the answer is read. Failure messages name what differs, never the values.

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// rawSeen is one request the recorder received, with the path still encoded.
type rawSeen struct {
	method, path, query, idempotencyKey string
	body                                []byte
}

// answer is one scripted reply.
type answer struct {
	status      int
	contentType string
	body        string
}

// recorder answers with its scripted replies in order (200 {} once they run out) and records the requests.
type recorder struct {
	mu      sync.Mutex
	reqs    []rawSeen
	answers []answer
}

func (rc *recorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	rc.mu.Lock()
	rc.reqs = append(rc.reqs, rawSeen{method: r.Method, path: r.URL.EscapedPath(), query: r.URL.RawQuery,
		idempotencyKey: r.Header.Get("Idempotency-Key"), body: body})
	a := answer{status: 200, body: `{}`}
	if len(rc.answers) > 0 {
		a, rc.answers = rc.answers[0], rc.answers[1:]
	}
	rc.mu.Unlock()
	if a.contentType == "" {
		a.contentType = "application/json"
	}
	if a.status == 0 {
		a.status = 200
	}
	w.Header().Set("Content-Type", a.contentType)
	w.WriteHeader(a.status)
	_, _ = io.WriteString(w, a.body)
}

func (rc *recorder) all() []rawSeen {
	rc.mu.Lock()
	defer rc.mu.Unlock()
	return append([]rawSeen(nil), rc.reqs...)
}

// newRecorded makes a client that talks to a recorder with the given replies.
func newRecorded(t *testing.T, answers ...answer) (*Client, *recorder, *testLog) {
	t.Helper()
	t.Setenv("CLIKGATE_API_KEY", "")
	t.Setenv("CLIKGATE_BASE_URL", "")
	rc := &recorder{answers: answers}
	srv := httptest.NewServer(rc)
	log := &testLog{}
	c, err := New(WithAPIKey(testKey), WithBaseURL(srv.URL), WithClock(&fakeClock{now: time.UnixMilli(1793016000000)}),
		WithMaxRetries(0), WithPrivateMode(PrivateOff), WithLogger(log.logger()))
	if err != nil {
		t.Fatalf("New failed: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = c.Close(ctx)
		srv.Close()
	})
	return c, rc, log
}

// want is what one request must look like. body "" means no body; key true means an idempotency key is required.
type want struct {
	method, path, query, body string
	key                       bool
}

// checkRequests compares the recorded requests with the wanted ones; bodies are compared as JSON values.
func checkRequests(t *testing.T, name string, got []rawSeen, wants ...want) {
	t.Helper()
	if len(got) != len(wants) {
		t.Errorf("%s: expected %d requests, got %d", name, len(wants), len(got))
		return
	}
	for i, w := range wants {
		g := got[i]
		if g.method != w.method {
			t.Errorf("%s: request %d method", name, i)
		}
		if g.path != w.path {
			t.Errorf("%s: request %d path", name, i)
		}
		if sortedQuery(g.query) != sortedQuery(w.query) {
			t.Errorf("%s: request %d query", name, i)
		}
		if (g.idempotencyKey != "") != w.key {
			t.Errorf("%s: request %d idempotency key presence", name, i)
		}
		if w.body == "" {
			if len(g.body) != 0 {
				t.Errorf("%s: request %d should have no body", name, i)
			}
			continue
		}
		var a, b any
		if json.Unmarshal(g.body, &a) != nil || json.Unmarshal([]byte(w.body), &b) != nil || !reflect.DeepEqual(a, b) {
			t.Errorf("%s: request %d body mismatch", name, i)
		}
	}
}

// sortedQuery puts the query's encoded pairs in order, so the comparison ignores only their order.
func sortedQuery(q string) string {
	if q == "" {
		return ""
	}
	pairs := strings.Split(q, "&")
	sort.Strings(pairs)
	return strings.Join(pairs, "&")
}

// wantCode checks that err is a Clikgate error with the code (and param, when given).
func wantCode(t *testing.T, name string, err error, code, param string) {
	t.Helper()
	var e *Error
	if !errors.As(err, &e) {
		t.Errorf("%s: expected a Clikgate error", name)
		return
	}
	if e.Code != code || (param != "" && e.Param != param) {
		t.Errorf("%s: wrong error code or param", name)
	}
}

const linkJSON = `{"object":"link","id":"lnk_1","short_url":"https://ciz.to/a","destination_url":"https://example.com","future_field":{"x":1}}`

func TestLinksRequests(t *testing.T) {
	ctx := context.Background()
	c, rc, _ := newRecorded(t,
		answer{status: 201, body: linkJSON}, // create
		answer{body: linkJSON},              // get
		answer{body: linkJSON},              // get_by_reference
		answer{body: linkJSON},              // archive
		answer{body: linkJSON},              // pause
		answer{body: linkJSON},              // resume
	)
	link, err := c.Links.Create(ctx, Params{"destination_url": "https://example.com", "expires_at": nil}, WithIdempotencyKey("k-1"))
	if err != nil || link == nil || link.ID != "lnk_1" {
		t.Fatalf("create failed")
	}
	if !strings.Contains(string(link.RawJSON()), "future_field") {
		t.Errorf("raw JSON must keep unknown fields")
	}
	if _, err := c.Links.Get(ctx, "a/b c"); err != nil {
		t.Fatalf("get failed")
	}
	if _, err := c.Links.GetByReference(ctx, "order 7&x"); err != nil {
		t.Fatalf("get_by_reference failed")
	}
	if _, err := c.Links.Archive(ctx, "lnk_1"); err != nil {
		t.Fatalf("archive failed")
	}
	if _, err := c.Links.Pause(ctx, "lnk_1"); err != nil {
		t.Fatalf("pause failed")
	}
	if _, err := c.Links.Resume(ctx, "lnk_1"); err != nil {
		t.Fatalf("resume failed")
	}
	got := rc.all()
	checkRequests(t, "links", got,
		want{method: "POST", path: "/v1/links", body: `{"destination_url":"https://example.com","expires_at":null}`, key: true},
		want{method: "GET", path: "/v1/links/a%2Fb%20c"},
		want{method: "GET", path: "/v1/links/by-reference/order%207%26x"},
		want{method: "DELETE", path: "/v1/links/lnk_1"},
		want{method: "POST", path: "/v1/links/lnk_1/pause", key: true},
		want{method: "POST", path: "/v1/links/lnk_1/resume", key: true},
	)
	if got[0].idempotencyKey != "k-1" {
		t.Errorf("create must send the caller's idempotency key")
	}

	// An empty ID is refused before any request.
	for name, call := range map[string]func() error{
		"get":    func() error { _, err := c.Links.Get(ctx, ""); return err },
		"update": func() error { _, err := c.Links.Update(ctx, "", Params{}); return err },
		"pause":  func() error { _, err := c.Links.Pause(ctx, ""); return err },
		"qr":     func() error { _, err := c.Links.QR(ctx, "", QROptions{}); return err },
		"clicks": func() error { _, err := c.Clicks.Get(ctx, ""); return err },
	} {
		if !errors.Is(call(), ErrInvalidRequest) {
			t.Errorf("%s: an empty id must be an invalid request", name)
		}
	}
	if len(rc.all()) != len(got) {
		t.Errorf("an empty id must not send a request")
	}
}

func TestLinksByReferenceNotFound(t *testing.T) {
	c, _, _ := newRecorded(t, answer{status: 404, body: `{"error":{"type":"not_found","code":"link_not_found","message":"No link."}}`})
	_, err := c.Links.GetByReference(context.Background(), "nope")
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("a missing reference must be a NotFoundError")
	}
}

func TestLinksUpdateOutcomes(t *testing.T) {
	ctx := context.Background()
	c, rc, _ := newRecorded(t,
		answer{body: linkJSON},
		answer{status: 202, body: `{"object":"link_change_request","id":"lcr_1","link_id":"lnk_1","status":"pending"}`},
		answer{status: 409, body: `{"error":{"type":"conflict","code":"link_locked","message":"This link is locked.","param":"destination_url"}}`},
	)
	applied, err := c.Links.Update(ctx, "lnk_1", Params{"title": "Spring"})
	if err != nil || !applied.Applied || applied.Link == nil || applied.ChangeRequest != nil {
		t.Fatalf("a 200 must be an applied update")
	}
	if applied.Warnings == nil {
		t.Errorf("warnings must be an empty list, not nil")
	}
	pending, err := c.Links.Update(ctx, "lnk_1", Params{"destination_url": "https://example.com/b"})
	if err != nil || pending.Applied || pending.Link != nil || pending.ChangeRequest == nil || pending.ChangeRequest.ID != "lcr_1" {
		t.Fatalf("a 202 must be a change request")
	}
	_, err = c.Links.Update(ctx, "lnk_1", Params{"destination_url": "https://example.com/c"})
	if !errors.Is(err, ErrLinkLocked) || !errors.Is(err, ErrConflict) {
		t.Errorf("a 409 link_locked must be a LinkLockedError (and a ConflictError)")
	}
	checkRequests(t, "update", rc.all(),
		want{method: "PATCH", path: "/v1/links/lnk_1", body: `{"title":"Spring"}`, key: true},
		want{method: "PATCH", path: "/v1/links/lnk_1", body: `{"destination_url":"https://example.com/b"}`, key: true},
		want{method: "PATCH", path: "/v1/links/lnk_1", body: `{"destination_url":"https://example.com/c"}`, key: true},
	)
}

func TestLinksListAndQR(t *testing.T) {
	ctx := context.Background()
	page1 := `{"object":"list","data":[{"object":"link","id":"lnk_1"},{"object":"link","id":"lnk_2"}],"has_more":true,"next_cursor":"cur_2"}`
	page2 := `{"object":"list","data":[{"object":"link","id":"lnk_3"}],"has_more":false,"next_cursor":null}`
	c, rc, _ := newRecorded(t,
		answer{body: page1}, answer{body: page2},
		answer{body: page1},
		answer{contentType: "image/svg+xml", body: `<svg></svg>`},
	)
	links, err := c.Links.List(Params{"status": "active", "metadata": map[string]any{"seller_id": "s 1", "a": "b"}}).Collect(ctx, 0)
	if err != nil || len(links) != 3 || links[2].ID != "lnk_3" {
		t.Fatalf("list must walk every page")
	}
	page, err := c.Links.ListPage(ctx, Params{"limit": 1})
	if err != nil || !page.HasMore || page.NextCursor != "cur_2" || len(page.Data) != 2 {
		t.Fatalf("list_page must read one page")
	}
	qr, err := c.Links.QR(ctx, "lnk_1", QROptions{Format: "svg", Size: 512})
	if err != nil || qr.ContentType != "image/svg+xml" || string(qr.Data) != `<svg></svg>` {
		t.Fatalf("qr must give the raw bytes and content type")
	}
	checkRequests(t, "list", rc.all(),
		want{method: "GET", path: "/v1/links", query: "metadata%5Ba%5D=b&metadata%5Bseller_id%5D=s%201&status=active"},
		want{method: "GET", path: "/v1/links", query: "metadata%5Ba%5D=b&metadata%5Bseller_id%5D=s%201&starting_after=cur_2&status=active"},
		want{method: "GET", path: "/v1/links", query: "limit=1"},
		want{method: "GET", path: "/v1/links/lnk_1/qr", query: "format=svg&size=512"},
	)
}

func TestPagerStopsOnError(t *testing.T) {
	calls := 0
	it := newIter(func(_ context.Context, cursor string) ([]int, bool, string, error) {
		calls++
		if cursor == "" {
			return []int{1, 2}, true, "c2", nil
		}
		return nil, false, "", errors.New("boom")
	})
	var got []int
	ctx := context.Background()
	for it.Next(ctx) {
		got = append(got, it.Current())
	}
	if len(got) != 2 || it.Err() == nil || calls != 2 {
		t.Errorf("the iterator must yield the first page, then stop with the error")
	}
	if it.Next(ctx) || calls != 2 {
		t.Errorf("a stopped iterator must not fetch again")
	}

	// A page that says has_more but gives no cursor ends the walk instead of looping.
	loop := newIter(func(_ context.Context, cursor string) ([]int, bool, string, error) {
		return []int{1}, true, "", nil
	})
	items, err := loop.Collect(ctx, 0)
	if err != nil || len(items) != 1 {
		t.Errorf("a missing next cursor must end the walk")
	}

	// All stops when yield says so.
	seen := 0
	newIter(func(_ context.Context, cursor string) ([]int, bool, string, error) {
		return []int{1, 2, 3}, false, "", nil
	}).All(ctx)(func(int, error) bool { seen++; return seen < 2 })
	if seen != 2 {
		t.Errorf("All must stop when yield returns false")
	}
	if _, err := errIter[int](errors.New("x")).Collect(ctx, 0); err == nil {
		t.Errorf("errIter must report its error")
	}
}

func TestCurrencyHelpers(t *testing.T) {
	cases := []struct {
		minor    int64
		currency string
		amount   string
	}{
		{750000, "NGN", "7500.00"}, {10050, "GHS", "100.50"}, {100, "XOF", "100"}, {1, "usd", "0.01"},
		{-150, "NGN", "-1.50"}, {0, "NGN", "0.00"}, {1234, "KWD", "1.234"}, {5, "JPY", "5"}, {12, "XYZ", "0.12"},
	}
	for i, tc := range cases {
		if got := MinorToAmount(tc.minor, tc.currency); got != tc.amount {
			t.Errorf("MinorToAmount case %d", i)
		}
	}
	if CurrencyExponent("JPY") != 0 || CurrencyExponent("kwd") != 3 || CurrencyExponent("NGN") != 2 {
		t.Errorf("CurrencyExponent")
	}
}

const referrerJSON = `{"object":"referrer","id":"rfr_1","program_id":"rpg_1","customer_user_id":"user-42","code":"ADA42","quality_score":0.875,"stats":{"referee_uninstall_rate_7d":0.1}}`

const referralJSON = `{"object":"referral","id":"ref_1","status":"qualified","link":{"id":"lnk_9"},` +
	`"reward_snapshot":{"referrer":{"amount_minor":150000,"currency":"NGN","description":"x"},"referee":{"amount_minor":5,"currency":"JPY"}}}`

func TestReferrersRequests(t *testing.T) {
	ctx := context.Background()
	c, rc, _ := newRecorded(t,
		answer{status: 201, body: referrerJSON},
		answer{status: 200, body: referrerJSON},
		answer{body: referrerJSON},
		answer{status: 404, body: `{"error":{"type":"not_found","code":"referrer_not_found","message":"No referrer."}}`},
		answer{body: referrerJSON}, answer{body: referrerJSON}, answer{body: referrerJSON},
	)
	created, err := c.Referrals.GetOrCreateReferrer(ctx, "rpg_1", GetOrCreateReferrerParams{CustomerID: "user-42", DisplayName: "Ada"})
	if err != nil || created.Created == nil || !*created.Created {
		t.Fatalf("a 201 must give created true")
	}
	out, _ := json.Marshal(created)
	if !strings.Contains(string(out), `"created":true`) || !strings.Contains(string(out), `"quality_score":0.875`) {
		t.Errorf("the marshalled referrer must keep the wire fields and add created")
	}
	again, err := c.Referrals.GetOrCreateDefaultReferrer(ctx, GetOrCreateReferrerParams{CustomerID: "user-42", AppID: String("app_1")})
	if err != nil || again.Created == nil || *again.Created {
		t.Fatalf("a 200 must give created false")
	}
	if _, err := c.Referrals.FindReferrer(ctx, "rpg_1", FindReferrerParams{Code: "ADA42"}); err != nil {
		t.Fatalf("find failed")
	}
	missing, err := c.Referrals.FindReferrer(ctx, "rpg_1", FindReferrerParams{CustomerID: "user-0"})
	if err != nil || missing != nil {
		t.Errorf("find must give nil, nil on 404")
	}
	if _, err := c.Referrals.BlockReferrer(ctx, "rfr_1", ""); err != nil {
		t.Fatalf("block failed")
	}
	if _, err := c.Referrals.UnblockReferrer(ctx, "rfr_1"); err != nil {
		t.Fatalf("unblock failed")
	}
	if _, err := c.Referrals.UpdateReferrer(ctx, "rfr_1", UpdateReferrerParams{DisplayName: "Ada O.", ClearExternalCode: true}); err != nil {
		t.Fatalf("update failed")
	}
	checkRequests(t, "referrers", rc.all(),
		want{method: "POST", path: "/v1/referral-programs/rpg_1/referrers", body: `{"customer_user_id":"user-42","display_name":"Ada"}`, key: true},
		want{method: "POST", path: "/v1/referral-programs/default/referrers", body: `{"customer_user_id":"user-42","app_id":"app_1"}`, key: true},
		want{method: "GET", path: "/v1/referral-programs/rpg_1/referrers/by-code/ADA42"},
		want{method: "GET", path: "/v1/referral-programs/rpg_1/referrers/by-user/user-0"},
		want{method: "POST", path: "/v1/referrers/rfr_1/block", body: `{}`, key: true},
		want{method: "POST", path: "/v1/referrers/rfr_1/unblock", key: true},
		want{method: "PATCH", path: "/v1/referrers/rfr_1", body: `{"display_name":"Ada O.","external_code":null}`, key: true},
	)
	// Both lookups, or neither, are refused locally.
	if _, err := c.Referrals.FindReferrer(ctx, "rpg_1", FindReferrerParams{}); !errors.Is(err, ErrInvalidRequest) {
		t.Errorf("find with no lookup must be refused")
	}
	if _, err := c.Referrals.UpdateReferrer(ctx, "rfr_1", UpdateReferrerParams{DisplayName: "A", ClearDisplayName: true}); !errors.Is(err, ErrInvalidRequest) {
		t.Errorf("a value and its clear flag together must be refused")
	}
}

func TestReferralsRequestsAndRewards(t *testing.T) {
	ctx := context.Background()
	list := `{"object":"list","data":[` + referralJSON + `],"has_more":false}`
	c, rc, _ := newRecorded(t, answer{body: referralJSON}, answer{body: list}, answer{body: referralJSON}, answer{body: referralJSON},
		answer{body: `{"object":"referral_program","id":"rpg_1","reward":{"referrer":{"amount_minor":250,"currency":"NGN"}}}`})
	ref, err := c.Referrals.Get(ctx, "ref_1")
	if err != nil || ref.Reward == nil || ref.Reward.Referrer.Amount != "1500.00" || ref.Reward.Referee.Amount != "5" {
		t.Fatalf("reward sides must carry the exact amount")
	}
	if ref.LinkID != "lnk_9" {
		t.Errorf("LinkID must come from link.id")
	}
	out, _ := json.Marshal(ref)
	if !strings.Contains(string(out), `"amount":"1500.00"`) {
		t.Errorf("the marshalled referral must add the reward amounts")
	}
	from := Time(time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC))
	page, err := c.Referrals.ListPage(ctx, ReferralListParams{ProgramID: "rpg_1", Status: "qualified", From: from, Limit: 2})
	if err != nil || len(page.Data) != 1 || page.Data[0].Reward.Referrer.Amount != "1500.00" {
		t.Fatalf("list_page must read typed referrals")
	}
	if _, err := c.Referrals.Qualify(ctx, "ref_1", "manual check"); err != nil {
		t.Fatalf("qualify failed")
	}
	if _, err := c.Referrals.CompleteStep(ctx, "ref_1", CompleteStepParams{Goal: "first_order", OccurredAt: "2026-10-26T11:00:00Z", Value: "1500.50", Currency: "NGN"}); err != nil {
		t.Fatalf("complete_step failed")
	}
	program, err := c.Referrals.MakeDefaultProgram(ctx, "rpg_1", "")
	if err != nil {
		t.Fatalf("make_default failed")
	}
	pout, _ := json.Marshal(program)
	if !strings.Contains(string(pout), `"amount":"2.50"`) {
		t.Errorf("the marshalled programme must add the reward amounts")
	}
	checkRequests(t, "referrals", rc.all(),
		want{method: "GET", path: "/v1/referrals/ref_1"},
		want{method: "GET", path: "/v1/referrals", query: "from=2026-10-01T00%3A00%3A00Z&limit=2&program_id=rpg_1&status=qualified"},
		want{method: "POST", path: "/v1/referrals/ref_1/override", body: `{"action":"qualify","reason":"manual check"}`, key: true},
		want{method: "POST", path: "/v1/referrals/ref_1/steps", body: `{"goal":"first_order","occurred_at":"2026-10-26T11:00:00Z","value":"1500.50","currency":"NGN"}`, key: true},
		want{method: "POST", path: "/v1/referral-programs/rpg_1/make-default", body: `{}`, key: true},
	)
	if _, err := c.Referrals.CompleteStep(ctx, "ref_1", CompleteStepParams{Goal: "first_order", OccurredAt: "2026-10-26T11:00:00Z", Value: "-5", Currency: "NGN"}); !errors.Is(err, ErrInvalidRequest) {
		t.Errorf("a negative value must be refused locally")
	}
}

func TestImportReferrersBatches(t *testing.T) {
	ctx := context.Background()
	job := answer{status: 202, body: `{"object":"job","id":"job_1","status":"queued"}`}
	c, rc, _ := newRecorded(t, job, job, job)
	rows := make([]ReferrerImportRow, 2500)
	for i := range rows {
		rows[i] = ReferrerImportRow{CustomerID: "u-" + strconv.Itoa(i)}
	}
	jobs, err := c.Referrals.ImportReferrers(ctx, "rpg_1", rows, WithIdempotencyKey("imp"))
	if err != nil || len(jobs) != 3 {
		t.Fatalf("2500 rows must make 3 jobs")
	}
	got := rc.all()
	sizes := []int{1000, 1000, 500}
	for i, r := range got {
		var body struct {
			Referrers []map[string]any `json:"referrers"`
		}
		_ = json.Unmarshal(r.body, &body)
		if len(body.Referrers) != sizes[i] {
			t.Errorf("batch %d size", i)
		}
		if r.idempotencyKey != "imp-"+strconv.Itoa(i) {
			t.Errorf("batch %d key suffix", i)
		}
		if r.path != "/v1/referral-programs/rpg_1/referrers/import" {
			t.Errorf("batch %d path", i)
		}
	}
	if len(got) == 3 {
		var first struct {
			Referrers []map[string]any `json:"referrers"`
		}
		_ = json.Unmarshal(got[1].body, &first)
		if first.Referrers[0]["customer_user_id"] != "u-1000" {
			t.Errorf("rows must keep their order across batches")
		}
	}
	// One batch keeps the caller's key unchanged; an empty list sends nothing.
	c2, rc2, _ := newRecorded(t, job)
	if _, err := c2.Referrals.ImportReferrers(ctx, "rpg_1", rows[:3], WithIdempotencyKey("imp")); err != nil {
		t.Fatalf("single batch failed")
	}
	if r := rc2.all(); len(r) != 1 || r[0].idempotencyKey != "imp" {
		t.Errorf("a single batch must keep the key unchanged")
	}
	if jobs, err := c2.Referrals.ImportReferrers(ctx, "rpg_1", nil); err != nil || len(jobs) != 0 || len(rc2.all()) != 1 {
		t.Errorf("an empty list must send nothing")
	}
}

func TestPrivacyPeopleInstallsCodes(t *testing.T) {
	ctx := context.Background()
	person := `{"object":"person","id":"per_1","label":null}`
	c, rc, _ := newRecorded(t,
		answer{status: 201, body: `{"object":"privacy_request","id":"prq_1","status":"pending"}`},
		answer{body: `{"object":"privacy_request","id":"prq_1","status":"completed"}`},
		answer{body: person}, answer{body: person},
		answer{body: `{"object":"list","data":[{"object":"person_summary","id":"per_1"}],"has_more":false}`},
		answer{body: `{"object":"install","id":"ins_1"}`}, answer{body: `{"object":"install","id":"ins_1"}`},
		answer{body: `{"object":"code_redemption","id":"red_1","referral":` + referralJSON + `}`},
	)
	if _, err := c.Privacy.CreateRequest(ctx, PrivacyRequestParams{Type: "erasure", SubjectType: "customer_user", SubjectID: "user-42"}); err != nil {
		t.Fatalf("privacy create failed")
	}
	if _, err := c.Privacy.GetRequest(ctx, "prq_1"); err != nil {
		t.Fatalf("privacy get failed")
	}
	if _, err := c.People.SetLabel(ctx, "per_1", "Ada"); err != nil {
		t.Fatalf("set_label failed")
	}
	if _, err := c.People.ClearLabel(ctx, "per_1"); err != nil {
		t.Fatalf("clear_label failed")
	}
	if _, err := c.People.SearchPage(ctx, "ada@example.com", PeopleSearchOptions{Limit: 5}); err != nil {
		t.Fatalf("search failed")
	}
	if _, err := c.Installs.GetByCustomer(ctx, "user 42", "app_1"); err != nil {
		t.Fatalf("installs by customer failed")
	}
	if _, err := c.Installs.GetByInstallation(ctx, "inst-1", ""); err != nil {
		t.Fatalf("installs by installation failed")
	}
	red, err := c.Codes.Redeem(ctx, CodeRedeemParams{ExternalID: "POS-1", Code: "ADA42", Channel: "agent",
		Subject: &CodeSubject{Type: "customer_user", ID: "user-77"}, Location: &CodeLocation{Country: "NG"}})
	if err != nil || red.Referral == nil || red.Referral.Reward.Referrer.Amount != "1500.00" {
		t.Fatalf("redeem must read the typed referral")
	}
	got := rc.all()
	checkRequests(t, "lookups", got,
		want{method: "POST", path: "/v1/privacy/requests", body: `{"type":"erasure","subject_type":"customer_user","subject_id":"user-42"}`, key: true},
		want{method: "GET", path: "/v1/privacy/requests/prq_1"},
		want{method: "PATCH", path: "/v1/people/per_1", body: `{"label":"Ada"}`, key: true},
		want{method: "PATCH", path: "/v1/people/per_1", body: `{"label":null}`, key: true},
		want{method: "POST", path: "/v1/people/search", body: `{"q":"ada@example.com","limit":5}`, key: true},
		want{method: "GET", path: "/v1/installs/by-customer-user/user%2042", query: "app_id=app_1"},
		want{method: "GET", path: "/v1/installs/by-installation/inst-1"},
		want{method: "POST", path: "/v1/codes/redeem", body: `{"external_id":"POS-1","code":"ADA42","channel":"agent","subject":{"type":"customer_user","id":"user-77"},"location":{"country":"NG"}}`, key: true},
	)
}

func TestCustomersAndSegments(t *testing.T) {
	ctx := context.Background()
	customer := `{"object":"customer","customer_id":"CUS/1042","status":{"key":"repeat","name":"Repeat customer"}}`
	segment := `{"object":"segment","id":"seg_1","name":"Ready","size":12}`
	c, rc, _ := newRecorded(t,
		answer{body: customer}, answer{body: customer},
		answer{body: `{"object":"list","data":[` + customer + `],"has_more":false,"next_cursor":null}`},
		answer{body: `{"object":"customer_timeline","data":[],"has_more":false}`},
		answer{status: 202, body: `{"object":"customer_deletion","id":"cdl_1","status":"pending"}`},
		answer{body: segment}, answer{status: 204, body: ``},
		answer{body: `{"object":"list","data":[{"object":"segment_member","customer_id":"CUS-1"}],"has_more":false}`},
	)
	if _, err := c.Customers.Get(ctx, "CUS/1042"); err != nil {
		t.Fatalf("customers get failed")
	}
	if _, err := c.Customers.SetAttributes(ctx, "CUS/1042", map[string]any{"plan": "gold", "trial_source": nil}); err != nil {
		t.Fatalf("set_attributes failed")
	}
	referred := true
	minPaid := int64(100000)
	if _, err := c.Customers.ListPage(ctx, CustomerListParams{Filters: &CustomerFilters{Status: []string{"repeat"}, Referred: &referred, PaidMinMinor: &minPaid}, Limit: 2}); err != nil {
		t.Fatalf("customers list failed")
	}
	if _, err := c.Customers.Timeline(ctx, "CUS/1042", CustomerTimelineOptions{Limit: 50}); err != nil {
		t.Fatalf("timeline failed")
	}
	if _, err := c.Customers.Delete(ctx, "CUS/1042"); err != nil {
		t.Fatalf("delete failed")
	}
	if _, err := c.Segments.Update(ctx, "seg_1", SegmentUpdateParams{ClearDescription: true, Rules: map[string]any{"match": "any"}}); err != nil {
		t.Fatalf("segments update failed")
	}
	if err := c.Segments.Delete(ctx, "seg_1"); err != nil {
		t.Fatalf("segments delete failed")
	}
	members, err := c.Segments.Members("seg_1", SegmentMembersOptions{Limit: 10}).Collect(ctx, 0)
	if err != nil || len(members) != 1 {
		t.Fatalf("members failed")
	}
	got := rc.all()
	checkRequests(t, "customers", got,
		want{method: "POST", path: "/v1/customers/lookup", body: `{"customer_id":"CUS/1042"}`, key: true},
		want{method: "POST", path: "/v1/customers/attributes", body: `{"customer_id":"CUS/1042","attributes":{"plan":"gold","trial_source":null}}`, key: true},
		want{method: "POST", path: "/v1/customers/search", body: `{"filters":{"status":["repeat"],"referred":true,"paid_min_minor":100000},"limit":2}`, key: true},
		want{method: "POST", path: "/v1/customers/timeline", body: `{"customer_id":"CUS/1042","limit":50}`, key: true},
		want{method: "POST", path: "/v1/customer-deletions", body: `{"customer_id":"CUS/1042"}`, key: true},
		want{method: "PATCH", path: "/v1/segments/seg_1", body: `{"description":null,"rules":{"match":"any"}}`, key: true},
		want{method: "DELETE", path: "/v1/segments/seg_1"},
		want{method: "GET", path: "/v1/segments/seg_1/members", query: "limit=10"},
	)
	for _, r := range got {
		if strings.Contains(r.path, "CUS") || strings.Contains(r.query, "CUS") {
			t.Errorf("a customer ID must never be in a path or query")
		}
	}
	// Local checks.
	_, err = c.Customers.SetAttributes(ctx, "CUS-1", nil)
	wantCode(t, "nil attributes", err, "invalid_argument", "attributes")
	if _, err := c.Segments.Create(ctx, SegmentCreateParams{Name: "No rules"}); !errors.Is(err, ErrInvalidRequest) {
		t.Errorf("create without rules must be refused")
	}
	if _, err := c.Segments.Update(ctx, "seg_1", SegmentUpdateParams{Description: "x", ClearDescription: true}); !errors.Is(err, ErrInvalidRequest) {
		t.Errorf("a description and its clear flag together must be refused")
	}
	if _, err := c.Segments.Members("", SegmentMembersOptions{}).Collect(ctx, 0); !errors.Is(err, ErrInvalidRequest) {
		t.Errorf("members with an empty id must be refused")
	}
	if len(rc.all()) != len(got) {
		t.Errorf("local checks must not send requests")
	}
}
