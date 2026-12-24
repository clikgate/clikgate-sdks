package engine

// Port of signing/src/approval.ts: approval (SPEC 12). In approval mode a request waits until a person in the
// organisation's own system says yes. The signer keeps nothing between requests: what it must remember travels in
// tokens that it signs with its own key, which Clikgate stores and sends back but can't make or change.
//
// Every decision, however it arrives, names the exact documents it is for (`documents_sha256`). A decision that
// doesn't is no decision: whoever controls Clikgate could otherwise send a harmless message, wait for the approval,
// and offer the same request ID again with other documents.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// The decisions an approval answer may carry.
const (
	DecisionApproved = "approved"
	DecisionRefused  = "refused"
	DecisionPending  = "pending"
)

// ApprovalAnswer is an answer to "may this be signed?". Decision is approved, refused or pending (anything else
// counts as pending). DocumentsSHA256 is the hash of the documents the decision is for: without it, or with the
// hash of other documents, approved and refused count as pending.
type ApprovalAnswer struct {
	Decision        string
	DocumentsSHA256 *string
	// Approver is who decided, for the organisation's own records; nil when not given.
	Approver *string
}

// ApprovalView is what an approver is asked about: the request as Clikgate sent it, with the hash that names its
// documents. It is also the JSON the approval webhook is sent under "request".
type ApprovalView struct {
	ID             string  `json:"id"`
	Purpose        string  `json:"purpose"`
	Mode           string  `json:"mode"`
	OrganizationID string  `json:"organization_id"`
	Publisher      Person  `json:"publisher"`
	Approver       *Person `json:"approver"`
	// Info is passed on as Clikgate sent it.
	Info map[string]any `json:"info"`
	// Documents are the canonical text of each document.
	Documents []string `json:"documents"`
	// DocumentsSHA256 is one hash for these documents, in this order. An approval is for this hash and nothing else.
	DocumentsSHA256 string `json:"documents_sha256"`
}

func answerFor(decision string, documentsSHA256 string, approver []string) ApprovalAnswer {
	answer := ApprovalAnswer{Decision: decision, DocumentsSHA256: &documentsSHA256}
	if len(approver) > 0 {
		answer.Approver = &approver[0]
	}
	return answer
}

// Approve is the answer for documents a person approved: documentsSHA256 is the hash the organisation's own tool
// kept when the person decided, never the one of the request in front of it. It counts only when the two are the
// same, so a decision can never move to other documents. approver optionally names who decided.
//
// TypeScript: the approve function of the callback's view.
//
//	return view.Approve(storedHash, "ngozi@payease.com"), nil
func (v ApprovalView) Approve(documentsSHA256 string, approver ...string) ApprovalAnswer {
	return answerFor(DecisionApproved, documentsSHA256, approver)
}

// Refuse is the answer for documents a person refused, in the same way as Approve.
//
// TypeScript: the refuse function of the callback's view.
//
//	return view.Refuse(storedHash), nil
func (v ApprovalView) Refuse(documentsSHA256 string, approver ...string) ApprovalAnswer {
	return answerFor(DecisionRefused, documentsSHA256, approver)
}

// ApprovalCallback is the organisation's own answer for a request: look it up in, or add it to, its own approval
// tool. It is called each time the request is offered, so it answers pending until a person has decided. Keep
// what was approved by DocumentsSHA256, never by the request's ID alone, and answer with view.Approve(storedHash)
// or view.Refuse(storedHash). An error (or a panic) keeps the request on hold.
type ApprovalCallback func(ctx context.Context, view ApprovalView) (ApprovalAnswer, error)

// TOKENS

// MakeToken makes a token: `<base64url of canonical JSON>.<key ID>.<signature>`, signed for the purpose approval.
//
// TypeScript: makeToken.
//
//	token, err := MakeToken(ctx, key, map[string]any{"v": 1, "type": "approval_state", …})
func MakeToken(ctx context.Context, key sigcore.SigningKey, payload map[string]any) (string, error) {
	text, err := sigcore.CanonicalBytes(payload)
	if err != nil {
		return "", err
	}
	signature, err := sigcore.SignDocument(ctx, key, sigcore.PurposeApproval, text)
	if err != nil {
		return "", err
	}
	return sigcore.Base64URLEncode(text) + "." + signature.KID + "." + signature.Sig, nil
}

// ReadSignedToken gives the payload of a token and the ID of the key that signed it, only when one of keys did,
// for the purpose approval, and the payload is an object with "v": 1. It never panics.
//
// TypeScript: readSignedToken (null there is false here).
//
//	payload, keyID, ok := ReadSignedToken(token, signer.PublicKeys())
func ReadSignedToken(token string, keys []sigcore.PublicKey) (map[string]any, string, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, "", false
	}
	data, ok := sigcore.Base64URLDecode(parts[0])
	key := findKey(keys, parts[1])
	if !ok || key == nil {
		return nil, "", false
	}
	if !sigcore.VerifyDocument(*key, sigcore.PurposeApproval, data, sigcore.Signature{KID: parts[1], Sig: parts[2]}) {
		return nil, "", false
	}
	value, err := sigcore.ParseCanonical(data)
	if err != nil {
		return nil, "", false
	}
	payload, ok := value.(map[string]any)
	if !ok || payload["v"] != int64(1) {
		return nil, "", false
	}
	return payload, key.KeyID, true
}

// ReadToken gives the payload of a token, only when one of keys signed it for the purpose approval.
//
// TypeScript: readToken (null there is nil here).
//
//	payload := ReadToken(token, signer.PublicKeys())
func ReadToken(token string, keys []sigcore.PublicKey) map[string]any {
	payload, _, _ := ReadSignedToken(token, keys)
	return payload
}

// View gives what an approver is asked about for a request.
//
// TypeScript: view.
//
//	view := View(request, sigcore.DocumentsDigest(request.Documents))
func View(request *Request, digest string) ApprovalView {
	return ApprovalView{
		ID:              request.ID,
		Purpose:         request.Purpose,
		Mode:            string(request.Mode),
		OrganizationID:  request.OrganizationID,
		Publisher:       request.Publisher,
		Approver:        request.Approver,
		Info:            request.Info,
		Documents:       request.Documents,
		DocumentsSHA256: digest,
	}
}

// THE STEP

// NotifiedMemory is what the signer remembers inside one process: which requests it already sent a link for, and
// when.
type NotifiedMemory interface {
	Has(key string) bool
	Add(key string, nowSeconds int64)
	// SentInTheLastHour is how many links this process sent in the hour before nowSeconds.
	SentInTheLastHour(nowSeconds int64) int
}

// ApprovalContext is everything one pass of the approval step needs.
type ApprovalContext struct {
	Request *Request
	Digest  string
	// Keys are the keys this request would be signed with: the first signs tokens, any of them verifies one.
	Keys         []sigcore.SigningKey
	NowSeconds   int64
	TimeoutHours int
	// Callback, Webhook and Links: the ways to ask, in that order of preference. Each may be nil.
	Callback ApprovalCallback
	Webhook  *ApprovalWebhook
	Links    *ApprovalLinks
	// Secret reads a secret by the name of its environment variable.
	Secret func(name string) (string, bool)
	Fetch  Fetcher
	// Warn logs a warning with its code.
	Warn func(code, message string)
	// Notified holds the requests a link was already sent for, by this process; nil for none.
	Notified NotifiedMemory
}

// The outcomes of the approval step.
const (
	OutcomeApproved = "approved"
	OutcomeRefused  = "refused"
	OutcomeTimedOut = "timed_out"
	OutcomeHeld     = "held"
)

// ApprovalOutcome is what one pass of the approval step decided.
type ApprovalOutcome struct {
	// Outcome is approved, refused, timed_out or held.
	Outcome string
	// Approver is who decided (approved, refused), or "".
	Approver string
	// State and RetryAfter (held): the state token, and how many seconds Clikgate waits before it asks again.
	State      string
	RetryAfter int
}

const (
	linkHours = 168
	// webhookTimeout and webhookMaxBytes: the longest an approval tool may take to answer, and the most it may
	// answer with.
	webhookTimeout  = 10 * time.Second
	webhookMaxBytes = 65_536
)

// encodeJSON writes JSON as the signer's own encoder writes it for a webhook: no HTML escapes, no line feed at the
// end. Nothing depends on how a body is spelt (SPEC 12): the signature is over the exact bytes that are sent.
func encodeJSON(value any) []byte {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return []byte("null")
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n"))
}

// answerFromJSON reads an approval tool's JSON answer: the bare word, or {"decision", "documents_sha256",
// "approver"}. Anything else is pending.
func answerFromJSON(value any) ApprovalAnswer {
	switch v := value.(type) {
	case string:
		return ApprovalAnswer{Decision: v}
	case map[string]any:
		answer := ApprovalAnswer{}
		answer.Decision, _ = v["decision"].(string)
		if digest, ok := v["documents_sha256"].(string); ok {
			answer.DocumentsSHA256 = &digest
		}
		if approver, ok := v["approver"].(string); ok {
			answer.Approver = &approver
		}
		return answer
	}
	return ApprovalAnswer{Decision: DecisionPending}
}

// normalise gives an answer as the step uses it. Anything that isn't a decision is pending, and so is a decision
// that doesn't name the documents in front of the signer.
func normalise(answer ApprovalAnswer, digest string, warn func(code, message string)) ApprovalAnswer {
	pending := ApprovalAnswer{Decision: DecisionPending}
	if answer.Decision != DecisionApproved && answer.Decision != DecisionRefused {
		return pending
	}
	if answer.DocumentsSHA256 == nil {
		warn("approval_answer_not_tied", `an approval answer said "`+answer.Decision+`" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for`)
		return pending
	}
	if *answer.DocumentsSHA256 != digest {
		warn("approval_answer_not_tied", `an approval answer said "`+answer.Decision+`" for other documents than the ones in this request: it doesn't count`)
		return pending
	}
	out := ApprovalAnswer{Decision: answer.Decision, DocumentsSHA256: &digest}
	if answer.Approver != nil && utf8.ValidString(*answer.Approver) {
		name := approverName(*answer.Approver)
		out.Approver = &name
	}
	return out
}

// approverName is a name as it is kept: control characters (U+0000 to U+001F, U+007F) as spaces, and at most 200
// code points.
func approverName(value string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r <= 0x1f || r == 0x7f {
			return ' '
		}
		return r
	}, value)
	return sigcore.FirstCodePoints(cleaned, 200)
}

// WebhookSignature gives the header an approval or notify webhook can check: `t=<unix seconds>,v1=<hex
// HMAC-SHA256(secret, "<t>." + body)>`.
//
// TypeScript: webhookSignature.
//
//	header := WebhookSignature(body, secret, now)
func WebhookSignature(body []byte, secret string, timestamp int64) string {
	t := strconv.FormatInt(timestamp, 10)
	return "t=" + t + ",v1=" + sigcore.HexEncode(sigcore.HMACSHA256([]byte(secret), append([]byte(t+"."), body...)))
}

func askWebhook(ctx context.Context, c *ApprovalContext, webhook *ApprovalWebhook) ApprovalAnswer {
	pending := ApprovalAnswer{Decision: DecisionPending}
	secret, _ := c.Secret(webhook.SecretEnv)
	if secret == "" {
		c.Warn("approval_webhook_secret_missing", "the approval webhook's secret ("+webhook.SecretEnv+") isn't set: nothing can be approved")
		return pending
	}
	body := encodeJSON(struct {
		Type    string       `json:"type"`
		Request ApprovalView `json:"request"`
	}{"clikgate.signing.approval_request", View(c.Request, c.Digest)})
	response, err := c.Fetch.Fetch(ctx, FetchRequest{
		Method:   "POST",
		URL:      webhook.URL,
		Headers:  map[string]string{"Content-Type": "application/json", "Clikgate-Signing-Signature": WebhookSignature(body, secret, c.NowSeconds)},
		Body:     body,
		Timeout:  webhookTimeout,
		MaxBytes: webhookMaxBytes,
	})
	if err == nil && response.Status != 200 {
		c.Warn("approval_webhook_failed", "the approval webhook answered "+strconv.Itoa(response.Status))
		return pending
	}
	var value any
	if err == nil {
		value, err = sigcore.ParseJSON(response.Body)
	}
	if err != nil {
		c.Warn("approval_webhook_failed", "the approval webhook couldn't be reached or didn't answer JSON")
		return pending
	}
	return normalise(answerFromJSON(value), c.Digest, c.Warn)
}

// encodeURIComponent percent-encodes a text as ECMAScript's encodeURIComponent does: everything but A-Z a-z 0-9
// and - _ . ! ~ * ' ( ).
func encodeURIComponent(text string) string {
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		c := text[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || strings.IndexByte("-_.!~*'()", c) >= 0 {
			out.WriteByte(c)
		} else {
			fmt.Fprintf(&out, "%%%02X", c)
		}
	}
	return out.String()
}

// ReviewURL gives the address of the review page for a request: the organisation's own address with a signed link
// token, valid for 168 hours. key is the first key the request would be signed with.
//
// TypeScript: reviewUrl.
//
//	url, err := ReviewURL(ctx, key, request.ID, request.Mode, digest, now, "https://admin.example.com/approvals")
func ReviewURL(ctx context.Context, key sigcore.SigningKey, requestID string, mode sigcore.Mode, digest string, nowSeconds int64, baseURL string) (string, error) {
	token, err := MakeToken(ctx, key, map[string]any{
		"v":                1,
		"type":             "approval_link",
		"request_id":       requestID,
		"mode":             string(mode),
		"documents_sha256": digest,
		"expires_at":       nowSeconds + linkHours*3600,
	})
	if err != nil {
		return "", err
	}
	separator := "?"
	if strings.Contains(baseURL, "?") {
		separator = "&"
	}
	return baseURL + separator + "token=" + encodeURIComponent(token), nil
}

// ChatText puts a text from Clikgate into a chat message: no invisible character (the `remove` ranges of the
// folding table, which hold the marks that turn a line around), control characters and backticks as spaces, cut to
// 120 characters, and none of the three characters a chat tool reads as markup (`<https://…|Review it>`,
// `<!channel>`). It is then shown as code, between backticks; a text of spaces only is `-`.
//
// TypeScript: chatText.
//
//	ChatText("Black <Friday>") // "`Black &lt;Friday&gt;`"
func ChatText(value string) string {
	if !utf8.ValidString(value) {
		value = ""
	}
	var visible strings.Builder
	for _, char := range value {
		if char < 0x80 || !textrules.InRanges(char, textrules.FoldRemove) {
			visible.WriteRune(char)
		}
	}
	cleaned := strings.Map(func(r rune) rune {
		if r <= 0x1f || r == 0x7f || r == '`' {
			return ' '
		}
		return r
	}, visible.String())
	clean := sigcore.FirstCodePoints(cleaned, 120)
	// Nothing but spaces is shown as a dash
	if strings.ReplaceAll(clean, " ", "") == "" {
		return "`-`"
	}
	escaped := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(clean)
	return "`" + escaped + "`"
}

// postJSON sends one notification and reports whether it was answered 2xx.
func postJSON(ctx context.Context, c *ApprovalContext, url string, headers map[string]string, body []byte) bool {
	response, err := c.Fetch.Fetch(ctx, FetchRequest{Method: "POST", URL: url, Headers: headers, Body: body, Timeout: webhookTimeout, MaxBytes: webhookMaxBytes})
	return err == nil && response.Status >= 200 && response.Status < 300
}

// sendLinks sends the review link every way that is set up. It returns whether every one answered 2xx; an error
// only when the link itself couldn't be made (the key couldn't sign).
func sendLinks(ctx context.Context, c *ApprovalContext, links *ApprovalLinks) (bool, error) {
	url, err := ReviewURL(ctx, c.Keys[0], c.Request.ID, c.Request.Mode, c.Digest, c.NowSeconds, links.BaseURL)
	if err != nil {
		return false, err
	}
	name, ok := c.Request.Info["message_name"].(string)
	if !ok {
		name = c.Request.ID
	}
	who := c.Request.Publisher.Email
	if who == "" {
		who = "API key " + c.Request.Publisher.APIKeyPrefix
	}
	failedToSend := func() (bool, error) {
		c.Warn("approval_notify_failed", "the approval link couldn't be sent; it will be tried again")
		return false, nil
	}
	if links.SlackWebhookEnv != "" {
		hook, _ := c.Secret(links.SlackWebhookEnv)
		if hook == "" {
			c.Warn("approval_notify_failed", links.SlackWebhookEnv+" isn't set: the approval link can't be sent")
			return false, nil
		}
		if !textrules.ReadServiceAddress(hook).OK {
			c.Warn("approval_notify_failed", links.SlackWebhookEnv+" isn't an https address: the approval link can't be sent")
			return false, nil
		}
		text := "An in-app message is waiting for your approval before it is signed: " + ChatText(name) + " (" + string(c.Request.Mode) + "), published in Clikgate by " + ChatText(who) + ". Review it: " + url
		if c.Request.Purpose == PurposeWithdraw {
			text = "Taking an in-app message away is waiting for your approval before it is signed: " + ChatText(name) + " (" + string(c.Request.Mode) + "), ended in Clikgate by " + ChatText(who) + ". Review it: " + url
		}
		if c.Request.Purpose == PurposeSettings {
			text = "The delivery settings of your in-app messages (" + string(c.Request.Mode) + ") are waiting for your approval before they are signed. They were changed in Clikgate by " + ChatText(who) + ". Review them: " + url
		}
		body := encodeJSON(map[string]string{"text": text})
		if !postJSON(ctx, c, hook, map[string]string{"Content-Type": "application/json"}, body) {
			return failedToSend()
		}
	}
	if links.NotifyWebhook != "" {
		secret := ""
		if links.NotifySecretEnv != "" {
			secret, _ = c.Secret(links.NotifySecretEnv)
		}
		if secret == "" {
			c.Warn("approval_notify_failed", "the notify webhook's secret ("+links.NotifySecretEnv+") isn't set: the approval link can't be sent")
			return false, nil
		}
		view := View(c.Request, c.Digest)
		// The request without its documents
		body := encodeJSON(struct {
			Type    string `json:"type"`
			Request struct {
				ID              string         `json:"id"`
				Purpose         string         `json:"purpose"`
				Mode            string         `json:"mode"`
				OrganizationID  string         `json:"organization_id"`
				Publisher       Person         `json:"publisher"`
				Approver        *Person        `json:"approver"`
				Info            map[string]any `json:"info"`
				DocumentsSHA256 string         `json:"documents_sha256"`
			} `json:"request"`
			ReviewURL string `json:"review_url"`
		}{
			Type: "clikgate.signing.approval_requested",
			Request: struct {
				ID              string         `json:"id"`
				Purpose         string         `json:"purpose"`
				Mode            string         `json:"mode"`
				OrganizationID  string         `json:"organization_id"`
				Publisher       Person         `json:"publisher"`
				Approver        *Person        `json:"approver"`
				Info            map[string]any `json:"info"`
				DocumentsSHA256 string         `json:"documents_sha256"`
			}{view.ID, view.Purpose, view.Mode, view.OrganizationID, view.Publisher, view.Approver, view.Info, view.DocumentsSHA256},
			ReviewURL: url,
		})
		headers := map[string]string{"Content-Type": "application/json", "Clikgate-Signing-Signature": WebhookSignature(body, secret, c.NowSeconds)}
		if !postJSON(ctx, c, links.NotifyWebhook, headers, body) {
			return failedToSend()
		}
	}
	return true, nil
}

// tokenFor reports whether a token's payload is of this type and names this request, this mode and these exact
// documents.
func tokenFor(token map[string]any, tokenType string, request *Request, digest string) bool {
	return token != nil && token["type"] == tokenType && token["request_id"] == request.ID && token["mode"] == string(request.Mode) && token["documents_sha256"] == digest
}

func publicKeysOf(keys []sigcore.SigningKey) []sigcore.PublicKey {
	out := make([]sigcore.PublicKey, len(keys))
	for i, key := range keys {
		out[i] = key.PublicKey()
	}
	return out
}

// RenewsWhatWasSigned reports whether a request is a renewal of what this signer signed: for every document,
// Renews holds a signed document that is the same but for its end, which hasn't passed, and a signature of it by
// one of keys, the keys this request would be signed with. Only publish and settings requests renew. Anything
// that doesn't hold is false, and the request then waits like any other.
//
//	renewal := RenewsWhatWasSigned(request, publicKeysOf(keys), now)
func RenewsWhatWasSigned(request *Request, keys []sigcore.PublicKey, nowSeconds int64) bool {
	renews := request.Renews
	if renews == nil || (request.Purpose != PurposePublish && request.Purpose != PurposeSettings) {
		return false
	}
	if len(renews.Documents) != len(request.Documents) || len(renews.Signatures) != len(request.Documents) {
		return false
	}
	settings := request.Purpose == PurposeSettings
	purpose := sigcore.PurposeInAppMessage
	if settings {
		purpose = sigcore.PurposeInAppSettings
	}
	for index, text := range request.Documents {
		previous := renews.Documents[index]
		// Both read as documents of the kind this request signs, so both are canonical; a preview has no end to renew
		var end, endBefore int64
		if settings {
			now, problem := sigcore.ReadSettingsDocument(text)
			before, problemBefore := sigcore.ReadSettingsDocument(previous)
			if problem != nil || problemBefore != nil {
				return false
			}
			end, endBefore = now.NotAfter, before.NotAfter
		} else {
			now, problem := sigcore.ReadMessageDocument(text, sigcore.DocumentRequest)
			before, problemBefore := sigcore.ReadMessageDocument(previous, sigcore.DocumentSigned)
			if problem != nil || problemBefore != nil {
				return false
			}
			if now.PreviewDevice != nil || before.PreviewDevice != nil || now.NotAfter == nil || before.NotAfter == nil {
				return false
			}
			end, endBefore = *now.NotAfter, *before.NotAfter
		}
		// A signature that has run out renews nothing, and a renewal ends later than what it renews
		if endBefore <= nowSeconds || end <= endBefore {
			return false
		}
		// The same bytes but for the end: nothing added, nothing left out, nothing changed
		value, err := sigcore.ParseCanonicalString(previous)
		if err != nil {
			return false
		}
		object, ok := value.(map[string]any)
		if !ok {
			return false
		}
		withEnd := make(map[string]any, len(object)+1)
		for key, item := range object {
			withEnd[key] = item
		}
		withEnd["not_after"] = end
		same, err := sigcore.Canonicalize(withEnd)
		if err != nil || same != text {
			return false
		}
		// Signed by a key this request would be signed with, for the purpose it would be signed for
		signed := false
		for _, signature := range renews.Signatures[index] {
			for _, key := range keys {
				if key.KeyID == signature.KID && sigcore.VerifyDocument(key, purpose, []byte(previous), signature) {
					signed = true
				}
			}
		}
		if !signed {
			return false
		}
	}
	return true
}

// WithdrawsWhatWasSigned reports whether a withdrawal brings what shows that this signer signed the message it
// takes away: one signed message document that is not a preview, for the notice's organisation, mode and message,
// of a version not below the one the notice names, with a signature of it by one of keys, the keys this request
// would be signed with. Its end plays no part: a message that ended long ago can still be taken away.
//
//	proven := WithdrawsWhatWasSigned(request, notice, publicKeysOf(keys))
func WithdrawsWhatWasSigned(request *Request, notice *sigcore.WithdrawalNotice, keys []sigcore.PublicKey) bool {
	withdraws := request.Withdraws
	if request.Purpose != PurposeWithdraw || notice == nil || withdraws == nil || len(withdraws.Documents) != 1 || len(withdraws.Signatures) != 1 {
		return false
	}
	text := withdraws.Documents[0]
	d, problem := sigcore.ReadMessageDocument(text, sigcore.DocumentSigned)
	if problem != nil {
		return false
	}
	if d.PreviewDevice != nil || d.Org != notice.Org || d.Mode != notice.Mode || d.MessageID != notice.MessageID {
		return false
	}
	// Only versions this signer signed: a notice never reaches past them, so a later version can always be published
	if notice.ThroughVersion > d.Version {
		return false
	}
	for _, signature := range withdraws.Signatures[0] {
		for _, key := range keys {
			if key.KeyID == signature.KID && sigcore.VerifyDocument(key, sigcore.PurposeInAppMessage, []byte(text), signature) {
				return true
			}
		}
	}
	return false
}

// IsHeldAlready reports whether a state token of this signer says this request, with these documents, is already
// on hold.
//
// TypeScript: isHeldAlready.
//
//	waiting := IsHeldAlready(request, digest, signer.SigningKeys(request.Mode))
func IsHeldAlready(request *Request, digest string, keys []sigcore.SigningKey) bool {
	if request.SignerState == nil {
		return false
	}
	return tokenFor(ReadToken(*request.SignerState, publicKeysOf(keys)), "approval_state", request, digest)
}

// callCallback asks the organisation's callback, and turns an error or a panic into pending.
func callCallback(ctx context.Context, c *ApprovalContext) (answer ApprovalAnswer) {
	defer func() {
		if recover() != nil {
			c.Warn("approval_callback_failed", "the approval callback threw: the request stays on hold")
			answer = ApprovalAnswer{Decision: DecisionPending}
		}
	}()
	given, err := c.Callback(ctx, View(c.Request, c.Digest))
	if err != nil {
		c.Warn("approval_callback_failed", "the approval callback threw: the request stays on hold")
		return ApprovalAnswer{Decision: DecisionPending}
	}
	return normalise(given, c.Digest, c.Warn)
}

// ApprovalStep is one pass of the approval step (SPEC 12) for a request that passed the rules. The error is only
// for a key that couldn't sign a token; nothing else stops the step.
//
// TypeScript: approvalStep.
//
//	outcome, err := ApprovalStep(ctx, &ApprovalContext{…})
func ApprovalStep(ctx context.Context, c *ApprovalContext) (ApprovalOutcome, error) {
	publicKeys := publicKeysOf(c.Keys)
	heldSince := c.NowSeconds
	notified := false
	if c.Request.SignerState != nil {
		earlier := ReadToken(*c.Request.SignerState, publicKeys)
		since, isNumber := earlier["held_since"].(int64)
		if tokenFor(earlier, "approval_state", c.Request, c.Digest) && isNumber && since <= c.NowSeconds {
			heldSince = since
			notified = earlier["notified"] == true
		}
	}
	if c.NowSeconds-heldSince > int64(c.TimeoutHours)*3600 {
		return ApprovalOutcome{Outcome: OutcomeTimedOut}, nil
	}

	// A decision made on the organisation's own review page, carried here by Clikgate
	for _, handed := range c.Request.Approvals {
		token := ReadToken(handed, publicKeys)
		expires, isNumber := token["expires_at"].(int64)
		if !tokenFor(token, "approval", c.Request, c.Digest) || !isNumber || expires < c.NowSeconds {
			continue
		}
		approver, _ := token["approver"].(string)
		switch token["decision"] {
		case DecisionApproved:
			return ApprovalOutcome{Outcome: OutcomeApproved, Approver: approver}, nil
		case DecisionRefused:
			return ApprovalOutcome{Outcome: OutcomeRefused, Approver: approver}, nil
		}
	}

	retryAfter := 30
	switch {
	case c.Callback != nil:
		if answer := callCallback(ctx, c); answer.Decision != DecisionPending {
			return decided(answer), nil
		}
	case c.Webhook != nil:
		if answer := askWebhook(ctx, c, c.Webhook); answer.Decision != DecisionPending {
			return decided(answer), nil
		}
	case c.Links != nil:
		// One link per request and content from this process, however often Clikgate offers the request
		key := c.Request.ID + ":" + c.Digest
		if !notified && c.Notified != nil && c.Notified.Has(key) {
			notified = true
		}
		if !notified {
			// Whoever controls Clikgate can make up requests without end. The approvers' channel gets only so many
			// links an hour; a request over that waits, and gets its link when there is room
			if c.Notified != nil && c.Notified.SentInTheLastHour(c.NowSeconds) >= c.Links.MaxPerHour {
				c.Warn("approval_links_limit", "more than "+strconv.Itoa(c.Links.MaxPerHour)+" approval links in an hour: this request waits for its link (approval.links.max_per_hour)")
			} else {
				sent, err := sendLinks(ctx, c, c.Links)
				if err != nil {
					return ApprovalOutcome{}, err
				}
				notified = sent
				if notified && c.Notified != nil {
					c.Notified.Add(key, c.NowSeconds)
				}
			}
		}
		// Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
		retryAfter = 60
		if notified {
			retryAfter = 300
		}
	}
	state, err := MakeToken(ctx, c.Keys[0], map[string]any{
		"v":                1,
		"type":             "approval_state",
		"request_id":       c.Request.ID,
		"mode":             string(c.Request.Mode),
		"documents_sha256": c.Digest,
		"held_since":       heldSince,
		"notified":         notified,
	})
	if err != nil {
		return ApprovalOutcome{}, err
	}
	return ApprovalOutcome{Outcome: OutcomeHeld, State: state, RetryAfter: retryAfter}, nil
}

func decided(answer ApprovalAnswer) ApprovalOutcome {
	approver := ""
	if answer.Approver != nil {
		approver = *answer.Approver
	}
	return ApprovalOutcome{Outcome: answer.Decision, Approver: approver}
}

// DecisionToken makes a decision of the review page as a token for Clikgate to carry back to a signer: valid for
// 24 hours. approver is a name typed into a form or taken from a sign-in; control characters have no place in it.
//
// TypeScript: decisionToken.
//
//	token, err := DecisionToken(ctx, key, "sgr_1", sigcore.ModeLive, digest, DecisionApproved, "Ngozi", now)
func DecisionToken(ctx context.Context, key sigcore.SigningKey, requestID string, mode sigcore.Mode, digest string, decision string, approver string, nowSeconds int64) (string, error) {
	if !utf8.ValidString(approver) {
		approver = ""
	}
	return MakeToken(ctx, key, map[string]any{
		"v":                1,
		"type":             "approval",
		"request_id":       requestID,
		"mode":             string(mode),
		"documents_sha256": digest,
		"decision":         decision,
		"approver":         approverName(approver),
		"decided_at":       nowSeconds,
		"expires_at":       nowSeconds + 24*3600,
	})
}
