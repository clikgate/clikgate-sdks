package engine

// Renewing what was approved: in approval mode a renewal of what this signer signed, with nothing changed but its
// end, is signed without a second approval. Anything else about it waits for a person like any request.
//
// Failures name the case only, never a key.

import (
	"context"
	"strings"
	"testing"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

const renewalDay int64 = 86400

// renewalSigner is a signer in approval mode whose approver always says pending, and counts how often it is asked.
func renewalSigner(t *testing.T, approval map[string]any, now *int64, asked *int, logger *memoryLogger) *Signer {
	t.Helper()
	settings := map[string]any{"mode": "approval"}
	if approval != nil {
		settings["approval"] = approval
	}
	return newSigner(t, Options{
		Key: []KeyInput{keyText(t, "ed25519 live key 1")}, Now: clockAt(now), Logger: logger, RulesSettings: settings,
		Approve: func(context.Context, ApprovalView) (ApprovalAnswer, error) {
			*asked++
			return ApprovalAnswer{Decision: DecisionPending}, nil
		},
	})
}

// renewalProof is `renews` for one document, signed for a message by the signer's first live key.
func renewalProof(t *testing.T, signer *Signer, previous string) map[string]any {
	t.Helper()
	signature, err := sigcore.SignDocument(context.Background(), signer.SigningKeys(sigcore.ModeLive)[0], sigcore.PurposeInAppMessage, []byte(previous))
	if err != nil {
		t.Fatalf("a test document couldn't be signed")
	}
	return map[string]any{"documents": []any{previous}, "signatures": []any{[]any{map[string]any{"kid": signature.KID, "sig": signature.Sig}}}}
}

func TestARenewalOfUnchangedContentIsSignedWithoutTheApprover(t *testing.T) {
	now, asked, logger := testNow, 0, &memoryLogger{}
	signer := renewalSigner(t, nil, &now, &asked, logger)
	before := testDocument(t, map[string]any{"not_after": testNow + 10*renewalDay})
	after := testDocument(t, map[string]any{"not_after": testNow + 40*renewalDay})
	response := handle(t, signer, testRequest([]string{after}, map[string]any{"renews": renewalProof(t, signer, before)}), HandleOptions{})
	if response.Status != StatusSigned || asked != 0 {
		t.Fatalf("a renewal of unchanged content waited for a person")
	}
	if logger.count("signing_renewed_unchanged") != 1 {
		t.Errorf("the log doesn't say once that a renewal was signed")
	}
	keyID := signer.SigningKeys(sigcore.ModeLive)[0].PublicKey().KeyID
	for _, line := range logger.lines {
		if line.code == "signing_renewed_unchanged" && (line.level != "info" || !strings.Contains(line.message, "sgr_1")) {
			t.Errorf("the line about a renewal isn't an info line that names the request")
		}
		if strings.Contains(line.message, "inapp_message") || strings.Contains(line.message, keyID) {
			t.Errorf("a log line carries a document or a key")
		}
	}
	// The same request without what it renews waits, and then the approver is asked
	if handle(t, signer, testRequest([]string{after}, nil), HandleOptions{}).Status != StatusHeld || asked != 1 {
		t.Errorf("a request that renews nothing didn't wait for a person")
	}
}

func TestTheSwitchForRenewalsInSettingsGivenInCode(t *testing.T) {
	before := testDocument(t, map[string]any{"not_after": testNow + 10*renewalDay})
	after := testDocument(t, map[string]any{"not_after": testNow + 40*renewalDay})
	cases := []struct {
		name     string
		approval map[string]any
		status   string
		switched bool
	}{
		{"off", map[string]any{"renew_unchanged": false}, StatusHeld, false},
		{"on", map[string]any{"renew_unchanged": true}, StatusSigned, true},
		{"not given", nil, StatusSigned, true},
	}
	for _, item := range cases {
		now, asked := testNow, 0
		signer := renewalSigner(t, item.approval, &now, &asked, &memoryLogger{})
		response := handle(t, signer, testRequest([]string{after}, map[string]any{"renews": renewalProof(t, signer, before)}), HandleOptions{})
		if response.Status != item.status || signer.rules.Approval.RenewUnchanged != item.switched {
			t.Errorf("the switch %s: the renewal was %s", item.name, response.Status)
		}
	}
	live := keyText(t, "ed25519 live key 1")
	wrong := Options{Key: []KeyInput{live}, RulesSettings: map[string]any{"mode": "approval", "approval": map[string]any{"renew_unchanged": "no"}}}
	if startCode(wrong) != CodeRulesInvalid {
		t.Errorf("a switch that is a text was taken")
	}
}

func TestASignatureThatRanOutASecondAgoRenewsNothing(t *testing.T) {
	now, asked := testNow, 0
	signer := renewalSigner(t, nil, &now, &asked, &memoryLogger{})
	before := testDocument(t, map[string]any{"not_after": testNow + 10*renewalDay})
	after := testDocument(t, map[string]any{"not_after": testNow + 40*renewalDay})
	body := func(id string) map[string]any {
		return testRequest([]string{after}, map[string]any{"id": id, "expires_at": float64(testNow + 20*renewalDay), "renews": renewalProof(t, signer, before)})
	}
	now = testNow + 10*renewalDay - 1
	if handle(t, signer, body("sgr_a"), HandleOptions{}).Status != StatusSigned {
		t.Errorf("a renewal in the last second of the earlier signature waited")
	}
	now = testNow + 10*renewalDay
	if handle(t, signer, body("sgr_b"), HandleOptions{}).Status != StatusHeld {
		t.Errorf("a signature that had run out renewed a message")
	}
}

func TestWhatARenewalBringsIsReadStrictlyAndNeverRefusesTheRequest(t *testing.T) {
	signature := map[string]any{"kid": "k", "sig": "s"}
	good := ReadRenews(map[string]any{"documents": []any{"a"}, "signatures": []any{[]any{signature}}}, 1)
	if good == nil || good.Documents[0] != "a" || good.Signatures[0][0] != (sigcore.Signature{KID: "k", Sig: "s"}) {
		t.Fatalf("a well-formed renews didn't read")
	}
	nine := make([]any, 9)
	for i := range nine {
		nine[i] = signature
	}
	wrong := map[string]any{
		"nothing":               nil,
		"a number":              float64(7),
		"a text":                "x",
		"a list":                []any{},
		"an empty object":       map[string]any{},
		"no signatures":         map[string]any{"documents": []any{"a"}},
		"documents not a list":  map[string]any{"documents": "a", "signatures": []any{[]any{signature}}},
		"signatures not nested": map[string]any{"documents": []any{"a"}, "signatures": []any{signature}},
		"an empty list":         map[string]any{"documents": []any{"a"}, "signatures": []any{[]any{}}},
		"a key ID not a text":   map[string]any{"documents": []any{"a"}, "signatures": []any{[]any{map[string]any{"kid": float64(1), "sig": "s"}}}},
		"too many documents":    map[string]any{"documents": []any{"a", "b"}, "signatures": []any{[]any{signature}, []any{signature}}},
		"nine signatures":       map[string]any{"documents": []any{"a"}, "signatures": []any{nine}},
	}
	for name, value := range wrong {
		if ReadRenews(value, 1) != nil {
			t.Errorf("renews read: %s", name)
		}
	}
	after := testDocument(t, map[string]any{"not_after": testNow + 40*renewalDay})
	read := ReadRequest(testRequest([]string{after}, map[string]any{"renews": map[string]any{"documents": float64(7)}}))
	if !read.OK || read.Request.Renews != nil {
		t.Errorf("a renews that doesn't read refused the request")
	}
}

func TestTheProofIsHeldToTheKeysThePurposeAndTheClock(t *testing.T) {
	now, asked := testNow, 0
	signer := renewalSigner(t, nil, &now, &asked, &memoryLogger{})
	before := testDocument(t, map[string]any{"not_after": testNow + 10*renewalDay})
	after := testDocument(t, map[string]any{"not_after": testNow + 40*renewalDay})
	read := ReadRequest(testRequest([]string{after}, map[string]any{"renews": renewalProof(t, signer, before)}))
	if !read.OK {
		t.Fatalf("the request didn't read")
	}
	mine := publicKeysOf(signer.SigningKeys(sigcore.ModeLive))
	other := []sigcore.PublicKey{vectorKeys(t)["ed25519 live key 2"].public}
	if !RenewsWhatWasSigned(read.Request, mine, testNow) {
		t.Fatalf("a renewal wasn't taken for one")
	}
	if RenewsWhatWasSigned(read.Request, nil, testNow) || RenewsWhatWasSigned(read.Request, other, testNow) {
		t.Errorf("a renewal counted without a key of this signer")
	}
	if RenewsWhatWasSigned(read.Request, mine, testNow+10*renewalDay) {
		t.Errorf("a renewal counted after the earlier signature ran out")
	}
	for _, purpose := range []string{PurposePreview, PurposeWithdraw, PurposeSettings, PurposeSetupCheck} {
		changed := *read.Request
		changed.Purpose = purpose
		if RenewsWhatWasSigned(&changed, mine, testNow) {
			t.Errorf("a %s request renewed a message", purpose)
		}
	}
	without := *read.Request
	without.Renews = nil
	if RenewsWhatWasSigned(&without, mine, testNow) {
		t.Errorf("a request that brings nothing renewed a message")
	}
}
