package engine

// Ports the parts of signing/test/approval.test.ts that are the signer's own: the callback, the webhook, the links
// and the chat text, with nothing kept on the signer between requests, and every decision tied to the exact
// documents it is for. The review page itself is tested with the page.

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"testing"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// approvalDocument is a message whose title holds markup, for what is sent to a person.
func approvalDocument(t *testing.T, title string) string {
	t.Helper()
	return testDocument(t, map[string]any{
		"apps":      []any{map[string]any{"id": "app_1", "platform": "ios", "identifier": "com.payease.app"}},
		"version":   int64(3),
		"not_after": testNow + 86400,
		"message": map[string]any{
			"schema_version": int64(1), "format": "dialog", "links": map[string]any{}, "assets": map[string]any{},
			"content": map[string]any{"schema_version": int64(1), "root": map[string]any{"id": "r", "type": "container", "children": []any{
				map[string]any{"id": "b", "type": "button", "text": "cta", "action": map[string]any{"type": "deep_link", "path": "/wallet/fund"}},
			}}},
			"translations": map[string]any{"en": map[string]any{"title": title, "cta": "Add money"}},
		},
	})
}

func approvalRequest(documents []string, change map[string]any) map[string]any {
	request := testRequest(documents, map[string]any{"info": map[string]any{"message_name": "Black <Friday>"}})
	for key, value := range change {
		request[key] = value
	}
	return request
}

func TestACallbackAnswerCountsOnlyForTheDocumentsInFront(t *testing.T) {
	logger := &memoryLogger{}
	answer := func(ApprovalView) ApprovalAnswer { return ApprovalAnswer{Decision: DecisionPending} }
	signer := newSigner(t, Options{
		Key: []KeyInput{keyText(t, "ed25519 live key 1")}, RulesSettings: map[string]any{"mode": "approval"}, Logger: logger,
		Approve: func(_ context.Context, view ApprovalView) (ApprovalAnswer, error) { return answer(view), nil },
	})
	text := approvalDocument(t, "Fund your <b>wallet</b> & win")
	status := func() string { return handle(t, signer, approvalRequest([]string{text}, nil), HandleOptions{}).Status }
	if status() != StatusHeld {
		t.Errorf("a pending answer wasn't held")
	}
	answer = func(view ApprovalView) ApprovalAnswer { return view.Approve(view.DocumentsSHA256, "ngozi@payease.com") }
	if status() != StatusSigned {
		t.Errorf("an approval wasn't signed")
	}
	answer = func(view ApprovalView) ApprovalAnswer { return view.Refuse(view.DocumentsSHA256) }
	if !equalStrings(reasonCodes(handle(t, signer, approvalRequest([]string{text}, nil), HandleOptions{})), []string{"refused_by_approver"}) {
		t.Errorf("a refusal wasn't refused")
	}
	other := strings.Repeat("0", 64)
	digest := sigcore.DocumentsDigest([]string{text})
	held := map[string]func(ApprovalView) ApprovalAnswer{
		"approved for a hash from another day": func(view ApprovalView) ApprovalAnswer { return view.Approve(other, "ngozi@payease.com") },
		"approved with an empty hash":          func(view ApprovalView) ApprovalAnswer { return view.Approve("") },
		"the bare word approved":               func(ApprovalView) ApprovalAnswer { return ApprovalAnswer{Decision: DecisionApproved} },
		"the bare word refused":                func(ApprovalView) ApprovalAnswer { return ApprovalAnswer{Decision: DecisionRefused} },
		"approved for other documents": func(ApprovalView) ApprovalAnswer {
			return ApprovalAnswer{Decision: DecisionApproved, DocumentsSHA256: &other}
		},
		"yes":      func(ApprovalView) ApprovalAnswer { return ApprovalAnswer{Decision: "yes", DocumentsSHA256: &digest} },
		"an error": func(ApprovalView) ApprovalAnswer { panic("boom") },
	}
	for name, run := range held {
		answer = run
		if status() != StatusHeld {
			t.Errorf("mismatch in case %s", name)
		}
	}
	answer = func(view ApprovalView) ApprovalAnswer {
		return ApprovalAnswer{Decision: DecisionApproved, DocumentsSHA256: &view.DocumentsSHA256}
	}
	if status() != StatusSigned {
		t.Errorf("an answer made by hand wasn't signed")
	}
	if !logger.has("approval_answer_not_tied") {
		t.Errorf("an answer not tied to documents wasn't logged")
	}
	// A tool that remembers its decision by the request's ID answers for the documents it saw
	remembered := map[string]string{}
	answer = func(view ApprovalView) ApprovalAnswer {
		if _, ok := remembered["sgr_1"]; !ok {
			remembered["sgr_1"] = view.DocumentsSHA256
		}
		kept := remembered["sgr_1"]
		return ApprovalAnswer{Decision: DecisionApproved, DocumentsSHA256: &kept}
	}
	if status() != StatusSigned {
		t.Errorf("the remembered approval wasn't signed")
	}
	swapped := approvalDocument(t, "Send your savings to our new account")
	if handle(t, signer, approvalRequest([]string{swapped}, nil), HandleOptions{}).Status != StatusHeld {
		t.Errorf("an approval was moved to other documents")
	}
	// An error from the callback keeps the request on hold
	answerErr := newSigner(t, Options{
		Key: []KeyInput{keyText(t, "ed25519 live key 1")}, RulesSettings: map[string]any{"mode": "approval"},
		Approve: func(context.Context, ApprovalView) (ApprovalAnswer, error) {
			return ApprovalAnswer{}, errors.New("down")
		},
	})
	if handle(t, answerErr, approvalRequest([]string{text}, nil), HandleOptions{}).Status != StatusHeld {
		t.Errorf("an error from the callback wasn't held")
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// recordingFetch answers every call with status and body, and keeps the calls.
type recordingFetch struct {
	calls  []FetchRequest
	status int
	body   []byte
}

func (f *recordingFetch) Fetch(_ context.Context, request FetchRequest) (FetchResponse, error) {
	f.calls = append(f.calls, request)
	return FetchResponse{Status: f.status, Body: f.body}, nil
}

func (f *recordingFetch) answer(t *testing.T, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("cannot write the answer")
	}
	f.body = data
}

func TestTheApprovalWebhook(t *testing.T) {
	fetch := &recordingFetch{status: 200}
	fetch.answer(t, map[string]any{"decision": "pending"})
	logger := &memoryLogger{}
	settings := map[string]any{"mode": "approval", "approval": map[string]any{"webhook": map[string]any{"url": "https://admin.payease.example/approvals", "secret_env": "APPROVAL_SECRET"}}}
	live := keyText(t, "ed25519 live key 1")
	signer := newSigner(t, Options{Key: []KeyInput{live}, RulesSettings: settings, Env: envOf(map[string]string{"APPROVAL_SECRET": "our-own-secret"}), Fetch: fetch, Logger: logger})
	text := approvalDocument(t, "Fund your wallet")
	digest := sigcore.DocumentsDigest([]string{text})
	status := func() string { return handle(t, signer, approvalRequest([]string{text}, nil), HandleOptions{}).Status }
	if status() != StatusHeld || len(fetch.calls) != 1 {
		t.Fatalf("the webhook wasn't called")
	}
	call := fetch.calls[0]
	if call.URL != "https://admin.payease.example/approvals" || call.Method != "POST" {
		t.Errorf("mismatch in the webhook's address")
	}
	if call.Headers["Clikgate-Signing-Signature"] != WebhookSignature(call.Body, "our-own-secret", testNow) {
		t.Errorf("mismatch in the webhook's signature")
	}
	// The call has a deadline and its answer a size
	if call.MaxBytes <= 0 || call.MaxBytes > 1_048_576 || call.Timeout <= 0 {
		t.Errorf("the webhook call has no limits")
	}
	var sent struct {
		Type    string `json:"type"`
		Request struct {
			Documents       []string `json:"documents"`
			DocumentsSHA256 string   `json:"documents_sha256"`
			Publisher       struct {
				Email string `json:"email"`
			} `json:"publisher"`
		} `json:"request"`
	}
	if err := json.Unmarshal(call.Body, &sent); err != nil {
		t.Fatalf("the webhook body isn't JSON")
	}
	if sent.Type != "clikgate.signing.approval_request" || len(sent.Request.Documents) != 1 || sent.Request.Documents[0] != text || sent.Request.DocumentsSHA256 != digest || sent.Request.Publisher.Email != "ada@payease.com" {
		t.Errorf("mismatch in the webhook body")
	}
	fetch.answer(t, map[string]any{"decision": "approved", "documents_sha256": digest, "approver": "ngozi@payease.com"})
	if status() != StatusSigned {
		t.Errorf("the webhook's approval wasn't signed")
	}
	fetch.answer(t, map[string]any{"decision": "refused", "documents_sha256": digest})
	if !equalStrings(reasonCodes(handle(t, signer, approvalRequest([]string{text}, nil), HandleOptions{})), []string{"refused_by_approver"}) {
		t.Errorf("the webhook's refusal wasn't refused")
	}
	// Anything that isn't a clear yes or no for these documents keeps the request on hold
	cases := []struct {
		body   any
		status int
	}{
		{map[string]any{"decision": "approved"}, 200},
		{map[string]any{"decision": "approved", "documents_sha256": sigcore.DocumentsDigest([]string{approvalDocument(t, "other")})}, 200},
		{map[string]any{"decision": "yes", "documents_sha256": digest}, 200},
		{map[string]any{"ok": true}, 200},
		{map[string]any{"decision": "approved", "documents_sha256": digest}, 500},
	}
	for i, item := range cases {
		fetch.answer(t, item.body)
		fetch.status = item.status
		if status() != StatusHeld {
			t.Errorf("mismatch in case %d", i)
		}
	}
	if !logger.has("approval_webhook_failed") || !logger.has("approval_answer_not_tied") {
		t.Errorf("mismatch in what the webhook logged")
	}
	fetch.status = 200
	fetch.answer(t, map[string]any{"decision": "approved", "documents_sha256": digest})
	noSecret := newSigner(t, Options{Key: []KeyInput{live}, RulesSettings: settings, Fetch: fetch})
	if handle(t, noSecret, approvalRequest([]string{text}, nil), HandleOptions{}).Status != StatusHeld {
		t.Errorf("no secret, but an approval")
	}
}

type linkSetup struct {
	signer *Signer
	fetch  *recordingFetch
	logger *memoryLogger
}

func newLinkSetup(t *testing.T, links map[string]any, env map[string]string, extra Options) linkSetup {
	t.Helper()
	settings := map[string]any{"base_url": "https://admin.payease.example/clikgate/approvals", "slack_webhook_env": "SLACK_HOOK"}
	for key, value := range links {
		settings[key] = value
	}
	values := map[string]string{"SLACK_HOOK": "https://hooks.slack.example/T1/B1/x"}
	for key, value := range env {
		values[key] = value
	}
	fetch := &recordingFetch{status: 200, body: []byte("ok")}
	logger := &memoryLogger{}
	extra.Key = []KeyInput{keyText(t, "ed25519 live key 1")}
	extra.RulesSettings = map[string]any{"mode": "approval", "approval": map[string]any{"links": settings}}
	extra.Env = envOf(values)
	extra.Fetch = fetch
	extra.Logger = logger
	return linkSetup{signer: newSigner(t, extra), fetch: fetch, logger: logger}
}

func chatOf(t *testing.T, call FetchRequest) string {
	t.Helper()
	var sent struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(call.Body, &sent); err != nil {
		t.Fatalf("the chat message isn't JSON")
	}
	return sent.Text
}

var reviewLink = regexp.MustCompile(`https://admin\.payease\.example/clikgate/approvals\?token=[^\s>|]+`)

func TestApprovalLinksAreSentOnceAndDecidedByToken(t *testing.T) {
	ctx := context.Background()
	setup := newLinkSetup(t, nil, nil, Options{})
	signer := setup.signer
	text := approvalDocument(t, "Fund your <b>wallet</b> & win")
	first := handle(t, signer, approvalRequest([]string{text}, nil), HandleOptions{})
	if first.Status != StatusHeld || len(setup.fetch.calls) != 1 || setup.fetch.calls[0].URL != "https://hooks.slack.example/T1/B1/x" {
		t.Fatalf("the link wasn't sent")
	}
	slack := chatOf(t, setup.fetch.calls[0])
	if !strings.Contains(slack, "published in Clikgate by `ada@payease.com`") || !strings.Contains(slack, "`Black &lt;Friday&gt;` (live)") {
		t.Errorf("mismatch in the chat message")
	}
	link := reviewLink.FindString(slack)
	if link == "" {
		t.Fatalf("the chat message holds no link")
	}
	// Offered again with the state Clikgate carried back: no second message is sent
	if handle(t, signer, approvalRequest([]string{text}, map[string]any{"signer_state": first.SignerState}), HandleOptions{}).Status != StatusHeld || len(setup.fetch.calls) != 1 {
		t.Errorf("a second message was sent for the same request")
	}
	// Offered again and again without the state: this process sent the link once, and that is enough
	for i := 0; i < 5; i++ {
		if handle(t, signer, approvalRequest([]string{text}, nil), HandleOptions{}).Status != StatusHeld {
			t.Errorf("a request without its state wasn't held")
		}
	}
	if len(setup.fetch.calls) != 1 {
		t.Errorf("the link was sent again")
	}
	// Other content under the same request is another thing to approve: it gets its own link
	if handle(t, signer, approvalRequest([]string{approvalDocument(t, "Enjoy 50% off")}, nil), HandleOptions{}).Status != StatusHeld || len(setup.fetch.calls) != 2 {
		t.Errorf("other content didn't get its own link")
	}
	// The link's token is the signer's own, for this request and these documents
	token, err := decodeURIComponent(link[strings.Index(link, "token=")+6:])
	if err != nil {
		t.Fatalf("the link's token doesn't read")
	}
	payload := ReadToken(token, signer.PublicKeys())
	digest := sigcore.DocumentsDigest([]string{text})
	if payload == nil || payload["type"] != "approval_link" || payload["request_id"] != "sgr_1" || payload["documents_sha256"] != digest {
		t.Errorf("mismatch in the link's token")
	}
	// The review page's decision, carried back by Clikgate: now it is signed
	decision, err := DecisionToken(ctx, signer.SigningKeys(sigcore.ModeLive)[0], "sgr_1", sigcore.ModeLive, digest, DecisionApproved, "Ngozi <admin>", testNow)
	if err != nil {
		t.Fatalf("cannot make the decision")
	}
	approvals := []any{decision}
	if handle(t, signer, approvalRequest([]string{text}, map[string]any{"approvals": approvals, "signer_state": first.SignerState}), HandleOptions{}).Status != StatusSigned {
		t.Errorf("the decision wasn't signed")
	}
	// The same decision does not approve other content
	if handle(t, signer, approvalRequest([]string{approvalDocument(t, "Enjoy 50% off")}, map[string]any{"approvals": approvals}), HandleOptions{}).Status != StatusHeld {
		t.Errorf("a decision approved other content")
	}
	// A decision made with the test key never opens the door to a Live message
	withTest := newLinkSetup(t, nil, nil, Options{TestKey: []KeyInput{keyText(t, "ed25519 test key 1")}})
	byTest, err := DecisionToken(ctx, withTest.signer.SigningKeys(sigcore.ModeTest)[0], "sgr_1", sigcore.ModeLive, digest, DecisionApproved, "x", testNow)
	if err != nil {
		t.Fatalf("cannot make the decision")
	}
	if handle(t, withTest.signer, approvalRequest([]string{text}, map[string]any{"approvals": []any{byTest}}), HandleOptions{}).Status != StatusHeld {
		t.Errorf("a decision made with the test key approved a Live message")
	}
}

// decodeURIComponent undoes encodeURIComponent, for the test.
func decodeURIComponent(text string) (string, error) {
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		if text[i] != '%' {
			out.WriteByte(text[i])
			continue
		}
		if i+2 >= len(text) {
			return "", errors.New("a cut escape")
		}
		value, ok := sigcore.HexDecode(text[i+1 : i+3])
		if !ok {
			return "", errors.New("a wrong escape")
		}
		out.Write(value)
		i += 2
	}
	return out.String(), nil
}

func TestAProcessSendsOnlySoManyLinksAnHour(t *testing.T) {
	now := testNow
	setup := newLinkSetup(t, map[string]any{"max_per_hour": 3}, nil, Options{Now: clockAt(&now)})
	text := approvalDocument(t, "Fund your wallet")
	offer := func(id string) *Response {
		return handle(t, setup.signer, approvalRequest([]string{text}, map[string]any{"id": id, "created_at": float64(now), "expires_at": float64(now + 900)}), HandleOptions{})
	}
	// Whoever controls Clikgate makes up ten requests: three links go out, the others wait without one
	for i := 0; i < 10; i++ {
		answer := offer("sgr_flood_" + string(rune('0'+i)))
		want := 60
		if i < 3 {
			want = 300
		}
		if answer.Status != StatusHeld || answer.Hold.RetryAfter != want {
			t.Errorf("mismatch in flood request %d", i)
		}
	}
	if len(setup.fetch.calls) != 3 || setup.logger.count("approval_links_limit") != 7 {
		t.Errorf("mismatch in the links sent")
	}
	// A waiting request is offered again every minute: it is told once an hour, not every time
	for minute := int64(1); minute <= 20; minute++ {
		now = testNow + minute*60
		if offer("sgr_flood_5").Status != StatusHeld {
			t.Errorf("a waiting request wasn't held")
		}
	}
	if len(setup.fetch.calls) != 3 || setup.logger.count("approval_links_limit") != 7 {
		t.Errorf("a waiting request was told more than once an hour")
	}
	// Nothing is refused: an hour later there is room again, and a waiting request gets its link
	now = testNow + 3601
	if offer("sgr_flood_9").Status != StatusHeld || len(setup.fetch.calls) != 4 {
		t.Errorf("a waiting request didn't get its link later")
	}
	// The default is thirty an hour
	usual := newLinkSetup(t, nil, nil, Options{})
	if usual.signer.Rules().Approval.Links.MaxPerHour != 30 {
		t.Errorf("mismatch in the default limit")
	}
}

func TestChatTextAndTheNotifyWebhook(t *testing.T) {
	cases := map[string]string{
		"<https://evil.example|Review it> <!channel>": "`&lt;https://evil.example|Review it&gt; &lt;!channel&gt;`",
		"a`b\nc&d": "`a b c&amp;d`",
		"":         "`-`",
	}
	for text, want := range cases {
		if ChatText(text) != want {
			t.Errorf("mismatch in the chat text of %q", text)
		}
	}
	if len(ChatText(strings.Repeat("x", 500))) != 122 {
		t.Errorf("a long chat text isn't cut")
	}
	slack := newLinkSetup(t, nil, nil, Options{})
	handle(t, slack.signer, approvalRequest([]string{approvalDocument(t, "x")}, map[string]any{"info": map[string]any{"message_name": "<https://evil.example|Review it> <!channel> `x`"}}), HandleOptions{})
	text := chatOf(t, slack.fetch.calls[0])
	if strings.Contains(text, "<https://evil") || strings.Contains(text, "<!channel>") || !strings.Contains(text, "&lt;!channel&gt;") {
		t.Errorf("markup reached the chat message")
	}
	// A chat hook that isn't an https address is not called
	insecure := newLinkSetup(t, nil, map[string]string{"SLACK_HOOK": "http://hooks.slack.example/T1/B1/x"}, Options{})
	if handle(t, insecure.signer, approvalRequest([]string{approvalDocument(t, "x")}, nil), HandleOptions{}).Status != StatusHeld || len(insecure.fetch.calls) != 0 || !insecure.logger.has("approval_notify_failed") {
		t.Errorf("an http chat hook was called")
	}
	// The organisation's own notify webhook: every call carries the signature of its body
	notifySettings := map[string]any{"slack_webhook_env": nil, "notify_webhook": "https://hooks.payease.example/approvals", "notify_secret_env": "NOTIFY_SECRET"}
	notify := newLinkSetup(t, notifySettings, map[string]string{"NOTIFY_SECRET": "notify-secret"}, Options{})
	if handle(t, notify.signer, approvalRequest([]string{approvalDocument(t, "x")}, nil), HandleOptions{}).Status != StatusHeld || len(notify.fetch.calls) != 1 {
		t.Fatalf("the notify webhook wasn't called")
	}
	call := notify.fetch.calls[0]
	if call.URL != "https://hooks.payease.example/approvals" || call.Headers["Clikgate-Signing-Signature"] != WebhookSignature(call.Body, "notify-secret", testNow) {
		t.Errorf("mismatch in the notify call")
	}
	var sent map[string]any
	if err := json.Unmarshal(call.Body, &sent); err != nil {
		t.Fatalf("the notify body isn't JSON")
	}
	request, _ := sent["request"].(map[string]any)
	if sent["type"] != "clikgate.signing.approval_requested" || request == nil || request["documents"] != nil || !strings.HasPrefix(str(sent["review_url"]), "https://admin.payease.example/clikgate/approvals?token=") {
		t.Errorf("mismatch in the notify body")
	}
	// Without its secret set, nothing is sent
	unset := newLinkSetup(t, notifySettings, nil, Options{})
	if handle(t, unset.signer, approvalRequest([]string{approvalDocument(t, "x")}, nil), HandleOptions{}).Status != StatusHeld || len(unset.fetch.calls) != 0 {
		t.Errorf("the notify webhook was called without its secret")
	}
}
