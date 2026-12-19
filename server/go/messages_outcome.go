package clikgate

// What became of a message: a fixed word and a fixed code (SPEC 40.5). Nothing else ever goes to Clikgate.

import (
	"time"
)

// The statuses of a SendOutcome.
const (
	// OutcomeStatusAccepted: the provider took the message.
	OutcomeStatusAccepted = "accepted"
	// OutcomeStatusSkipped: this customer doesn't get the message.
	OutcomeStatusSkipped = "skipped"
	// OutcomeStatusFailed: it can't be sent, and another try won't help (or it may have been sent).
	OutcomeStatusFailed = "failed"
	// OutcomeStatusRetry: it is certain that nothing was sent; Clikgate offers the message again.
	OutcomeStatusRetry = "retry"
)

// The codes of a SendOutcome. Each belongs to the statuses named next to it.
const (
	// OutcomeCustomerNotFound (skipped): your server doesn't know this customer.
	OutcomeCustomerNotFound = "customer_not_found"
	// OutcomeNoContact (skipped): the customer has no address, number or push token.
	OutcomeNoContact = "no_contact"
	// OutcomeOptedOut (skipped): the customer opted out of the channel; Clikgate records the opt-out too.
	OutcomeOptedOut = "opted_out"
	// OutcomeMissingVariable (skipped): a variable has no value and no fallback.
	OutcomeMissingVariable = "missing_variable"
	// OutcomeContentRefused (failed): your text rules refuse the content.
	OutcomeContentRefused = "content_refused"
	// OutcomeLinkNotAllowed (failed): the content has a link your text rules don't allow.
	OutcomeLinkNotAllowed = "link_not_allowed"
	// OutcomeProviderRejected (failed): your provider refused the message.
	OutcomeProviderRejected = "provider_rejected"
	// OutcomeNotConfigured (failed): this server can't send on the channel, or its provider account is wrong.
	OutcomeNotConfigured = "not_configured"
	// OutcomeInternal (failed or retry): something went wrong on this server.
	OutcomeInternal = "internal"
	// OutcomeRateLimited (retry): your provider asks to send more slowly.
	OutcomeRateLimited = "rate_limited"
	// OutcomeProviderUnavailable (retry): your provider could not be reached.
	OutcomeProviderUnavailable = "provider_unavailable"
	// OutcomeValuesUnavailable (retry): the values of the variables can't be read now.
	OutcomeValuesUnavailable = "values_unavailable"
)

// SendOutcome is what became of one message: what a send function returns. Make it with OutcomeAccepted,
// OutcomeSkipped, OutcomeFailed or OutcomeRetry. The zero value, from a send function, is OutcomeAccepted.
type SendOutcome struct {
	// Status is OutcomeStatusAccepted, OutcomeStatusSkipped, OutcomeStatusFailed or OutcomeStatusRetry.
	Status string
	// Code is why, "" with OutcomeStatusAccepted.
	Code string
	// RetryAfter is when to offer the message again, with OutcomeStatusRetry only. 0: Clikgate chooses.
	RetryAfter time.Duration
}

// OutcomeAccepted says the provider took the message.
//
//	return clikgate.OutcomeAccepted(), nil
func OutcomeAccepted() SendOutcome { return SendOutcome{Status: OutcomeStatusAccepted} }

// OutcomeSkipped says this customer doesn't get the message: OutcomeCustomerNotFound, OutcomeNoContact,
// OutcomeOptedOut (which also records the opt-out) or OutcomeMissingVariable.
//
//	return clikgate.OutcomeSkipped(clikgate.OutcomeOptedOut), nil
func OutcomeSkipped(code string) SendOutcome {
	return SendOutcome{Status: OutcomeStatusSkipped, Code: code}
}

// OutcomeFailed says the message can't be sent, and another try won't help: OutcomeProviderRejected,
// OutcomeNotConfigured, OutcomeContentRefused, OutcomeLinkNotAllowed or OutcomeInternal.
//
//	return clikgate.OutcomeFailed(clikgate.OutcomeProviderRejected), nil
func OutcomeFailed(code string) SendOutcome {
	return SendOutcome{Status: OutcomeStatusFailed, Code: code}
}

// OutcomeRetry says nothing was sent, for certain, and the message should be offered again: OutcomeRateLimited,
// OutcomeProviderUnavailable, OutcomeValuesUnavailable or OutcomeInternal. after is how long to wait first, held
// between 30 seconds and 6 hours; 0 lets Clikgate choose. When the provider may have taken the message, it is
// OutcomeFailed, never OutcomeRetry: a second try could send it twice.
//
//	return clikgate.OutcomeRetry(clikgate.OutcomeRateLimited, 2*time.Minute), nil
func OutcomeRetry(code string, after time.Duration) SendOutcome {
	return SendOutcome{Status: OutcomeStatusRetry, Code: code, RetryAfter: after}
}

// outcomeCodes are the statuses, and the codes of each.
var outcomeCodes = map[string][]string{
	OutcomeStatusAccepted: nil,
	OutcomeStatusSkipped:  {OutcomeCustomerNotFound, OutcomeNoContact, OutcomeOptedOut, OutcomeMissingVariable},
	OutcomeStatusFailed:   {OutcomeContentRefused, OutcomeLinkNotAllowed, OutcomeProviderRejected, OutcomeNotConfigured, OutcomeInternal},
	OutcomeStatusRetry:    {OutcomeRateLimited, OutcomeProviderUnavailable, OutcomeValuesUnavailable, OutcomeInternal},
}

// The limits of a retry's wait.
const (
	minRetryAfter = 30 * time.Second
	maxSendRetry  = 21_600 * time.Second
)

// wireOutcome is an outcome as it goes to Clikgate.
type wireOutcome struct {
	Status            string `json:"status"`
	Code              string `json:"code,omitempty"`
	RetryAfterSeconds int64  `json:"retry_after_seconds,omitempty"`
}

var (
	failedInternal = wireOutcome{Status: OutcomeStatusFailed, Code: OutcomeInternal}
	retryInternal  = wireOutcome{Status: OutcomeStatusRetry, Code: OutcomeInternal}
)

// wire is the form that goes to Clikgate; false when the status isn't one of the four, or the code isn't one of its.
func (o SendOutcome) wire() (wireOutcome, bool) {
	codes, known := outcomeCodes[o.Status]
	if !known {
		return wireOutcome{}, false
	}
	if o.Status == OutcomeStatusAccepted {
		return wireOutcome{Status: o.Status}, true
	}
	for _, code := range codes {
		if code != o.Code {
			continue
		}
		out := wireOutcome{Status: o.Status, Code: code}
		if o.Status == OutcomeStatusRetry && o.RetryAfter != 0 {
			after := min(max(o.RetryAfter, minRetryAfter), maxSendRetry)
			out.RetryAfterSeconds = int64((after + time.Second - 1) / time.Second)
		}
		return out, true
	}
	return wireOutcome{}, false
}
