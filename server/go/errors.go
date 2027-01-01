package clikgate

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Kind is the class of an error, named as in every Clikgate SDK (RateLimitError, NotFoundError, …).
//
// Each Kind is also an error value, so you can test for a class with errors.Is:
//
//	if errors.Is(err, clikgate.ErrRateLimit) { … }
type Kind string

// The error classes. They form a small tree: a LinkLockedError is also a ConflictError, a
// PrivateModeFieldRejectedError is also an InvalidRequestError, and every one is a ClikgateError.
const (
	KindClikgate                 Kind = "ClikgateError"
	KindConfiguration            Kind = "ConfigurationError"
	KindAuthentication           Kind = "AuthenticationError"
	KindPermission               Kind = "PermissionError"
	KindInvalidRequest           Kind = "InvalidRequestError"
	KindPrivateModeFieldRejected Kind = "PrivateModeFieldRejectedError"
	KindNotFound                 Kind = "NotFoundError"
	KindConflict                 Kind = "ConflictError"
	KindLinkLocked               Kind = "LinkLockedError"
	KindIdempotency              Kind = "IdempotencyError"
	KindRateLimit                Kind = "RateLimitError"
	KindServer                   Kind = "ServerError"
	KindNetwork                  Kind = "NetworkError"
	KindTimeout                  Kind = "TimeoutError"
	KindSignatureVerification    Kind = "SignatureVerificationError"
	KindServerOnly               Kind = "ClikgateServerOnlyError"
	KindMissingVariables         Kind = "MissingVariablesError"
)

// Error makes a Kind usable as a target of errors.Is.
func (k Kind) Error() string { return "clikgate: " + string(k) }

// parent is the class a class belongs to (the tree above).
func (k Kind) parent() Kind {
	switch k {
	case KindPrivateModeFieldRejected:
		return KindInvalidRequest
	case KindLinkLocked:
		return KindConflict
	case KindClikgate:
		return ""
	default:
		return KindClikgate
	}
}

// Sentinel errors, one per class, for errors.Is. errors.Is(err, ErrConflict) is also true for a LinkLockedError.
var (
	ErrClikgate                 error = KindClikgate
	ErrConfiguration            error = KindConfiguration
	ErrAuthentication           error = KindAuthentication
	ErrPermission               error = KindPermission
	ErrInvalidRequest           error = KindInvalidRequest
	ErrPrivateModeFieldRejected error = KindPrivateModeFieldRejected
	ErrNotFound                 error = KindNotFound
	ErrConflict                 error = KindConflict
	ErrLinkLocked               error = KindLinkLocked
	ErrIdempotency              error = KindIdempotency
	ErrRateLimit                error = KindRateLimit
	ErrServer                   error = KindServer
	ErrNetwork                  error = KindNetwork
	ErrTimeout                  error = KindTimeout
	ErrSignatureVerification    error = KindSignatureVerification
	ErrServerOnly               error = KindServerOnly
	// ErrMissingVariables: Messages.Fill has no value and no fallback for some names (Error.Names).
	ErrMissingVariables error = KindMissingVariables
)

// codeSentinel matches any *Error with this code (errors.Is(err, ErrQueueFull)).
type codeSentinel string

func (c codeSentinel) Error() string { return "clikgate: " + string(c) }

// ErrQueueFull says the background queue was full. Client.Goal returns it (and passes it to OnError) when the
// queue was full: the oldest queued goal was dropped to make room, and that goal is the one the *SendFailure
// names. The goal you passed to Goal was queued: don't send it again. errors.Is(err, ErrQueueFull) tells it
// apart.
var ErrQueueFull error = codeSentinel("queue_full")

// ErrStillRunning is the error of a Close that returned while a function of yours was still running: a signing
// approval or decision callback that didn't return before Close's deadline, or a messages function (OnValues,
// OnContact, a send function) that didn't return within its time limit. For a signing request nothing more is sent
// to Clikgate (it is offered again when its lease runs out); a message whose send function took too long was already
// answered as failed. errors.Is(err, ErrStillRunning) tells it apart.
var ErrStillRunning error = codeSentinel("still_running")

// ErrClientClosed is the error of a goal given to a client that was closed.
var ErrClientClosed error = codeSentinel("client_closed")

// Codes the API answers for customer tags, groups, exports and question answers. Each matches any *Error with that
// code: errors.Is(err, ErrTooManyTags). The class (Kind) still says how to handle it.
var (
	// ErrInvalidTag: a malformed tag in SetTags or the Tag filter.
	ErrInvalidTag error = codeSentinel("invalid_tag")
	// ErrTagNotAllowed: a tag that looks like a contact detail.
	ErrTagNotAllowed error = codeSentinel("tag_not_allowed")
	// ErrNoTags: a SetTags call with nothing to add or remove.
	ErrNoTags error = codeSentinel("no_tags")
	// ErrTooManyTags: more than 50 tags on the customer.
	ErrTooManyTags error = codeSentinel("too_many_tags")
	// ErrInvalidColumns: an export column that isn't an ExportColumn, or one listed twice.
	ErrInvalidColumns error = codeSentinel("invalid_columns")
	// ErrManualGroupRules: rules sent for a manual group.
	ErrManualGroupRules error = codeSentinel("manual_group_rules")
	// ErrNotAManualGroup: AddMembers or RemoveMembers on a rules segment.
	ErrNotAManualGroup error = codeSentinel("not_a_manual_group")
	// ErrQuestionBlocksUnavailable: question blocks are off for your organisation.
	ErrQuestionBlocksUnavailable error = codeSentinel("question_blocks_unavailable")
	// ErrTapToRevealUnavailable: the Reveal block is off for your organisation.
	ErrTapToRevealUnavailable error = codeSentinel("tap_to_reveal_unavailable")
	// ErrInvalidCursor: a StartingAfter cursor the API can't read.
	ErrInvalidCursor error = codeSentinel("invalid_cursor")
)

// Codes the API answers for flows, website messages, discount code lists and customer imports. Each matches any
// *Error with that code: errors.Is(err, ErrFlowNotLive). The class (Kind) still says how to handle it.
var (
	// ErrFlowsUnavailable: flows are off for your organisation or not on your plan (a PermissionError).
	ErrFlowsUnavailable error = codeSentinel("flows_unavailable")
	// ErrWebsiteMessagesUnavailable: website messages are off for your organisation or not on your plan.
	ErrWebsiteMessagesUnavailable error = codeSentinel("website_messages_unavailable")
	// ErrPublishNotAllowed: this key may not publish (a PermissionError).
	ErrPublishNotAllowed error = codeSentinel("publish_not_allowed")
	// ErrPlanRequired: your plan doesn't include this (a PermissionError).
	ErrPlanRequired error = codeSentinel("plan_required")
	// ErrFlowNotLive: people are added only to live flows (a ConflictError).
	ErrFlowNotLive error = codeSentinel("flow_not_live")
	// ErrFlowNotManual: people are added only to flows that start by hand.
	ErrFlowNotManual error = codeSentinel("flow_not_manual")
	// ErrFlowNotPaused: Resume on a flow that isn't paused.
	ErrFlowNotPaused error = codeSentinel("flow_not_paused")
	// ErrLiveFlowLimit: your plan's live flows are all in use.
	ErrLiveFlowLimit error = codeSentinel("live_flow_limit")
	// ErrNotWaitingForApproval: Approve or Reject on something that isn't waiting for approval.
	ErrNotWaitingForApproval error = codeSentinel("not_waiting_for_approval")
	// ErrPeopleMissing: AddPeople or RemovePeople without people (an InvalidRequestError).
	ErrPeopleMissing error = codeSentinel("people_missing")
	// ErrPeriodInvalid: a report period the API can't read (from after to, a bad date).
	ErrPeriodInvalid error = codeSentinel("period_invalid")
	// ErrPeriodTooLong: a report period longer than the API allows.
	ErrPeriodTooLong error = codeSentinel("period_too_long")
	// ErrTooManyCodes: more discount codes in one call (or in the list) than the API takes.
	ErrTooManyCodes error = codeSentinel("too_many_codes")
	// ErrAttributeNotAllowed: an attribute that names a person or holds contact details.
	ErrAttributeNotAllowed error = codeSentinel("attribute_not_allowed")
	// ErrTooManyItems: more push results in one ReportPushResults call than it takes (500).
	ErrTooManyItems error = codeSentinel("too_many_items")
	// ErrUnknownField: a body field the API doesn't know.
	ErrUnknownField error = codeSentinel("unknown_field")
	// ErrPushCredentialsMissing: UpdateSending turned sending on without a stored key that isn't marked invalid.
	ErrPushCredentialsMissing error = codeSentinel("push_credentials_missing")
	// ErrValidateOnlyNotSupported: TestCredentials with ValidateOnly for apns (Firebase only).
	ErrValidateOnlyNotSupported error = codeSentinel("validate_only_not_supported")
	// ErrInvalidAPNsKey: SetAPNsCredentials with a p8 key the API can't read.
	ErrInvalidAPNsKey error = codeSentinel("invalid_apns_key")
	// ErrTopicMismatch: SetAPNsCredentials with a topic that isn't the iOS app's bundle ID.
	ErrTopicMismatch error = codeSentinel("topic_mismatch")
	// ErrInvalidServiceAccount: SetFCMCredentials with a service account the API can't use.
	ErrInvalidServiceAccount error = codeSentinel("invalid_service_account")
)

// Codes the API answers for custom referral codes (client.ReferralCodes). Each matches any *Error with that code:
// errors.Is(err, ErrCodeTaken). The class (Kind) still says how to handle it.
var (
	// ErrCustomReferralCodesUnavailable: custom referral codes aren't turned on for your organisation (a
	// PermissionError).
	ErrCustomReferralCodesUnavailable error = codeSentinel("custom_referral_codes_unavailable")
	// ErrCodeTaken: the code is already used in your organisation (a ConflictError). For a referral code, 3 free
	// codes are in the error's raw suggestions.
	ErrCodeTaken error = codeSentinel("code_taken")
	// ErrCodeOrGenerate: neither or both of Code and Generate (an InvalidRequestError).
	ErrCodeOrGenerate error = codeSentinel("code_or_generate")
	// ErrInvalidOwner: an owner the API can't use, such as one not in the new programme.
	ErrInvalidOwner error = codeSentinel("invalid_owner")
	// ErrInvalidValidity: ValidFrom isn't before ValidUntil.
	ErrInvalidValidity error = codeSentinel("invalid_validity")
	// ErrInvalidPlatforms: a platform other than ios, android or web.
	ErrInvalidPlatforms error = codeSentinel("invalid_platforms")
	// ErrInvalidCountries: a country that isn't an ISO 3166-1 alpha-2 code.
	ErrInvalidCountries error = codeSentinel("invalid_countries")
	// ErrInvalidUpdate: an update the API refuses, such as a null code, programme, owner, platforms or countries.
	ErrInvalidUpdate error = codeSentinel("invalid_update")
	// ErrOwnerCodeLimit: the person already owns the most custom codes the programme allows (a ConflictError).
	ErrOwnerCodeLimit error = codeSentinel("owner_code_limit")
	// ErrCodeLocked: Code or ProgramID changed after the code's first use.
	ErrCodeLocked error = codeSentinel("code_locked")
	// ErrPartnerInOtherProgram: the partner belongs to another programme.
	ErrPartnerInOtherProgram error = codeSentinel("partner_in_other_program")
	// ErrProgramCodeReadOnly: a programme code changed here (change it through the referrer).
	ErrProgramCodeReadOnly error = codeSentinel("program_code_read_only")
	// ErrDailyCodeLimit: your organisation made the most new custom codes for one day (a RateLimitError).
	ErrDailyCodeLimit error = codeSentinel("daily_code_limit")
)

// Codes the API answers for the creator programme (client.CreatorProgramme). Each matches any *Error with that
// code: errors.Is(err, ErrSettledUseAdjustment).
var (
	// ErrCreatorRewardsAutomationUnavailable: creator rewards automation isn't turned on for your organisation (a
	// PermissionError).
	ErrCreatorRewardsAutomationUnavailable error = codeSentinel("creator_rewards_automation_unavailable")
	// ErrLiveModeRequired: a test key on a live-only creator programme call, such as a user link or a statement
	// adjustment (a PermissionError).
	ErrLiveModeRequired error = codeSentinel("live_mode_required")
	// ErrHoldExtensionLimit: more than 90 extra hold days in all (an InvalidRequestError, param days).
	ErrHoldExtensionLimit error = codeSentinel("hold_extension_limit")
	// ErrTestModeRequired: a test reward made with a live key (an InvalidRequestError).
	ErrTestModeRequired error = codeSentinel("test_mode_required")
	// ErrClikgateChecksFlagged: Clikgate's own checks flagged or are holding the earning; review it in the dashboard
	// (a ConflictError).
	ErrClikgateChecksFlagged error = codeSentinel("clikgate_checks_flagged")
	// ErrEarningNotDecidable: the earning was rejected or reversed already (a ConflictError).
	ErrEarningNotDecidable error = codeSentinel("earning_not_decidable")
	// ErrEarningApprovedUseReverse: the earning is approved; reverse it instead of rejecting it (a ConflictError).
	ErrEarningApprovedUseReverse error = codeSentinel("earning_approved_use_reverse")
	// ErrEarningNotApprovedUseReject: the earning isn't approved yet; reject it instead of reversing it (a
	// ConflictError).
	ErrEarningNotApprovedUseReject error = codeSentinel("earning_not_approved_use_reject")
	// ErrEarningNotApproved: a delivery call on an earning that isn't approved (a ConflictError).
	ErrEarningNotApproved error = codeSentinel("earning_not_approved")
	// ErrSettledUseAdjustment: reversing after the earning was paid or its reward given; add a statement
	// adjustment instead (a ConflictError).
	ErrSettledUseAdjustment error = codeSentinel("settled_use_adjustment")
)

// Codes of client.Messages. Each matches any *Error with that code.
var (
	// ErrNoSender: Connect before any OnSend (a ConfigurationError).
	ErrNoSender error = codeSentinel("messages_no_sender")
	// ErrFlowsSendingOff: sending by flows is switched off for your organisation (a PermissionError).
	ErrFlowsSendingOff error = codeSentinel(flowsSendingOff)
	// ErrAlreadyStarted: Start of a message someone else has (a ConflictError). Send nothing.
	ErrAlreadyStarted error = codeSentinel("already_started")
)

// Error is every error the SDK returns for a Clikgate call. Read its fields with errors.As:
//
//	var e *clikgate.Error
//	if errors.As(err, &e) {
//		log.Printf("clikgate refused: %s (%s), request %s", e.Code, e.Param, e.RequestID)
//	}
//
// The message never contains an API key, a secret, a request body, a value, a customer ID or a click ID.
type Error struct {
	// Kind is the class: KindRateLimit, KindNotFound, …
	Kind Kind
	// Code is a stable code: invalid_value, link_locked, network_error, … New codes can appear.
	Code string
	// Message explains the error in plain words.
	Message string
	// HTTPStatus is the HTTP status of the answer, or 0 when no answer was involved (a local check, a network
	// failure, a timeout).
	HTTPStatus int
	// RequestID is the request ID (req_…) to quote to Clikgate support, or "".
	RequestID string
	// Param is the request field the error is about, or "".
	Param string
	// Type is the error envelope's type (invalid_request, conflict, …), or "" for local errors.
	Type string
	// RetryAfter is the wait the server asked for, in seconds, on a 429 or 5xx answer with Retry-After; nil
	// otherwise.
	RetryAfter *int
	// Field is the refused field's name on a PrivateModeFieldRejectedError, never its value.
	Field string
	// Index is the position of the failing event in a batch, when one event of a batch failed a local check.
	Index *int
	// Names are, on a MissingVariablesError, the variables without a value or fallback, in order of first use. The
	// names only, never a value.
	Names []string
	// Raw is the API's error object as it was sent, including extra keys such as required_plan, or nil.
	Raw map[string]any

	// cause is the context error behind a cancelled call, for errors.Is(err, context.Canceled).
	cause error
}

// Unwrap gives the context error behind a call that was cancelled or ran past its deadline, else nil.
func (e *Error) Unwrap() error { return e.cause }

// Timeout reports whether the call timed out (Kind is TimeoutError), as net.Error's Timeout does.
//
//	if err.Timeout() { … }
func (e *Error) Timeout() bool { return e != nil && e.Kind == KindTimeout }

// Error returns the message, prefixed with the class and code.
func (e *Error) Error() string {
	if e == nil {
		return "<nil>"
	}
	return fmt.Sprintf("clikgate: %s %s: %s", e.Kind, e.Code, e.Message)
}

// Is lets errors.Is test an *Error against a class (ErrConflict) or a code sentinel (ErrQueueFull).
func (e *Error) Is(target error) bool {
	switch t := target.(type) {
	case Kind:
		for k := e.Kind; k != ""; k = k.parent() {
			if k == t {
				return true
			}
		}
		return false
	case codeSentinel:
		return e.Code == string(t)
	}
	return false
}

// rawString is a string field of Raw, or "".
func (e *Error) rawString(key string) string {
	if s, ok := e.Raw[key].(string); ok {
		return s
	}
	return ""
}

// RequiredPlan is, on plan errors (plan_limit_reached, plan_upgrade_required, plan_feature_unavailable,
// feature_disabled), the lowest plan that allows the call; else "".
func (e *Error) RequiredPlan() string { return e.rawString("required_plan") }

// DocURL is, on test_destination_not_allowed, the docs page about test-link destinations; else "".
func (e *Error) DocURL() string { return e.rawString("doc_url") }

// Limit is, on test_link_limit_reached, the number of active test links allowed; else nil.
func (e *Error) Limit() *int64 {
	switch v := e.Raw["limit"].(type) {
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return &n
		}
	case float64: // only when Raw was built by hand
		n := int64(v)
		return &n
	}
	return nil
}

// Allowed is, on test_destination_not_allowed, the allowed destination kinds; else nil.
func (e *Error) Allowed() []string {
	list, ok := e.Raw["allowed"].([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(list))
	for _, v := range list {
		out = append(out, fmt.Sprint(v))
	}
	return out
}

// localError is a local check that failed before anything was sent: an InvalidRequestError without a status.
func localError(code, message, param string) *Error {
	return &Error{Kind: KindInvalidRequest, Code: code, Message: message, Param: param}
}

// configError is a problem with the client's options, returned by New.
func configError(code, message, param string) *Error {
	return &Error{Kind: KindConfiguration, Code: code, Message: message, Param: param}
}

// privateFieldError is the private-mode guard refusing a field (the name only, never the value).
func privateFieldError(field, message string) *Error {
	return &Error{Kind: KindPrivateModeFieldRejected, Code: "private_mode_field_rejected", Message: message, Param: field, Field: field}
}

// asError turns any error into an *Error (an unknown error becomes a ClikgateError).
func asError(err error) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return &Error{Kind: KindClikgate, Code: "error", Message: "unexpected error"}
}

// Error mapping (SPEC section 5) ------------------------------------------------------------------------------

const errorSnippet = 200

// stripControl replaces control characters with spaces, so a proxy's HTML page can't break a log line.
func stripControl(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
}

// firstRunes is at most n characters (code points) of s.
func firstRunes(s string, n int) string {
	i := 0
	for pos := range s {
		if i == n {
			return s[:pos]
		}
		i++
	}
	return s
}

// retryAfter reads Retry-After as a wait (delta-seconds or an HTTP-date measured against now); ok is false when it
// is absent or unreadable.
func retryAfter(h http.Header, now time.Time) (time.Duration, bool) {
	v := strings.TrimSpace(h.Get("Retry-After"))
	if v == "" {
		return 0, false
	}
	if isDigits(v) {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n > 1<<31 {
			return 0, false
		}
		return time.Duration(n) * time.Second, true
	}
	t, err := http.ParseTime(v)
	if err != nil {
		return 0, false
	}
	d := t.Sub(now)
	if d < 0 {
		d = 0
	}
	return d, true
}

// isDigits is true for one or more ASCII digits.
func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// errorFromResponse maps an HTTP answer that wasn't 2xx to a typed error (SPEC section 5, rules 3 to 13).
func errorFromResponse(status int, header http.Header, body []byte, now time.Time) *Error {
	var envelope map[string]any
	var refusal map[string]any
	if parsed, err := decodeAny(body); err == nil {
		if obj, ok := parsed.(map[string]any); ok {
			if inner, has := obj["error"]; has {
				if e, ok := inner.(map[string]any); ok {
					envelope = e
				}
			} else if isRefusalBody(obj) {
				refusal = obj
			}
		}
	}
	str := func(m map[string]any, k string) string {
		if s, ok := m[k].(string); ok {
			return s
		}
		return ""
	}
	e := &Error{HTTPStatus: status}
	e.RequestID = str(envelope, "request_id")
	if e.RequestID == "" {
		e.RequestID = header.Get("X-Request-Id")
	}
	e.Code = str(envelope, "code")
	if e.Code == "" {
		e.Code = str(refusal, "reason")
	}
	if e.Code == "" {
		e.Code = "http_" + strconv.Itoa(status)
	}
	if status >= 300 && status < 400 {
		e.Code = "unexpected_status"
	}
	e.Message = str(envelope, "message")
	if e.Message == "" {
		e.Message = "HTTP " + strconv.Itoa(status)
		if len(body) > 0 {
			e.Message += ": " + stripControl(firstRunes(string(body), errorSnippet))
		}
	}
	e.Param = str(envelope, "param")
	e.Type = str(envelope, "type")
	if envelope != nil {
		e.Raw = envelope
	} else {
		e.Raw = refusal
	}
	if wait, ok := retryAfter(header, now); ok {
		secs := int((wait + time.Second - 1) / time.Second)
		e.RetryAfter = &secs
	}
	switch {
	case status == 429:
		e.Kind = KindRateLimit
		if c := str(envelope, "code"); c != "" {
			e.Code = c
		} else {
			e.Code = "rate_limit_exceeded"
		}
	case status >= 500:
		e.Kind = KindServer
	case e.Code == "private_mode_field_rejected":
		e.Kind = KindPrivateModeFieldRejected
		e.Field = e.Param
		if e.Field == "" {
			e.Field = "unknown"
		}
	case status == 401:
		e.Kind = KindAuthentication
	case status == 403:
		e.Kind = KindPermission
	case status == 404:
		e.Kind = KindNotFound
	case status == 409 && (e.Type == "idempotency" || strings.HasPrefix(e.Code, "idempotency_")):
		e.Kind = KindIdempotency
	case status == 409 && e.Code == "link_locked":
		e.Kind = KindLinkLocked
	case status == 409:
		e.Kind = KindConflict
	case status >= 400:
		e.Kind = KindInvalidRequest
	default:
		e.Kind = KindServer
	}
	if e.Kind != KindRateLimit && e.Kind != KindServer {
		e.RetryAfter = nil
	}
	if e.Kind == KindServer && status < 500 {
		e.RetryAfter = nil
	}
	return e
}

// isRefusalBody is a goal refusal sent as a result body instead of an error envelope
// (422 {"status": "refused", "reason": "unknown_goal", …}): its reason is the error code.
func isRefusalBody(m map[string]any) bool {
	s, _ := m["status"].(string)
	r, _ := m["reason"].(string)
	return s == "refused" && r != ""
}

// errorFromBatchItem maps one failed item of a batch answer ({status, error}) to a typed error.
func errorFromBatchItem(status int, item any) *Error {
	if item == nil {
		item = map[string]any{}
	}
	body, _ := json.Marshal(map[string]any{"error": item})
	return errorFromResponse(status, http.Header{}, body, time.Now())
}
