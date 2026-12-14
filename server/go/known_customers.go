package clikgate

import (
	"context"
	"regexp"
	"strconv"
	"time"

	"github.com/clikgate/clikgate-go/api"
)

// Known customers (SPEC 27): people who were already your customers before you added Clikgate. Clikgate uses them
// so an existing customer is never counted as a referral or a new customer. It stores a keyed fingerprint of each
// ID, not the ID itself. Not available in private mode.

// KnownCustomersBatchSize is the API's batch size: Import splits longer lists.
const KnownCustomersBatchSize = 10000

// KnownCustomer is one existing customer: your customer ID and, optionally, when they became a customer.
type KnownCustomer struct {
	// CustomerID is your own user ID (never an email or phone number).
	CustomerID string
	// CustomerSince is when they became a customer: "2024-03-02", RFC 3339 text or clikgate.Time(t). Only the UTC
	// day is sent. "" means not given.
	CustomerSince DateTime
}

// KnownCustomersImportResult is the answer of Import, summed over every batch. Refused rows are counted by
// reason (looks_like_email, too_long, bad_date, …); the API never returns the refused IDs.
type KnownCustomersImportResult struct {
	Accepted        int64            `json:"accepted"`
	Refused         int64            `json:"refused"`
	RefusedByReason map[string]int64 `json:"refused_by_reason"`
}

// KnownCustomerRemoved is the answer of Remove: whether the customer was in the list.
type KnownCustomerRemoved struct {
	rawObject
	Removed bool `json:"removed"`
}

// UnmarshalJSON reads the answer and keeps its JSON as it was sent.
func (m *KnownCustomerRemoved) UnmarshalJSON(b []byte) error {
	type plain KnownCustomerRemoved
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the answer back as the API sent it.
func (m KnownCustomerRemoved) MarshalJSON() ([]byte, error) {
	type plain KnownCustomerRemoved
	return writeModel(m.rawObject, plain(m))
}

var dayPattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// sinceDay is the UTC day (YYYY-MM-DD) of a CustomerSince value: a day as it is, an RFC 3339 date-time converted
// to its UTC day.
func sinceDay(v DateTime) (string, error) {
	s := string(v)
	if dayPattern.MatchString(s) {
		return s, nil
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC().Format("2006-01-02"), nil
	}
	return "", localError("invalid_argument", "CustomerSince must be 'YYYY-MM-DD', an RFC 3339 date-time or clikgate.Time(t).", "customer_since")
}

// privateModeConflict is the refusal of known customers while the guard is on (the API answers the same, 409).
func privateModeConflict() *Error {
	return &Error{Kind: KindConflict, Code: "private_mode_conflict", Message: "Private mode is on: known customers can't be imported or removed."}
}

// Import sends your existing customers (POST /v1/known-customers/import), in batches of 10,000, in order, and
// sums the answers. It is idempotent per customer ID. An empty list sends nothing. With several batches, an
// idempotency key you pass gets "-<batch number>" appended (-0, -1, …). In private mode it returns a
// ConflictError private_mode_conflict before sending anything.
//
//	result, err := client.KnownCustomers.Import(ctx, []clikgate.KnownCustomer{
//		{CustomerID: "u_10482", CustomerSince: "2024-03-02"},
//	})
//	if err == nil {
//		log.Print(result.Accepted, " accepted")
//	}
func (s *KnownCustomersService) Import(ctx context.Context, customers []KnownCustomer, reqOpts ...RequestOption) (*KnownCustomersImportResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	rows := make([]map[string]any, len(customers))
	for i, k := range customers {
		row := map[string]any{"customer_id": k.CustomerID}
		if k.CustomerSince != "" {
			day, err := sinceDay(k.CustomerSince)
			if err != nil {
				return nil, err
			}
			row["customer_since"] = day
		}
		rows[i] = row
	}
	total := &KnownCustomersImportResult{RefusedByReason: map[string]int64{}}
	if len(rows) == 0 {
		return total, nil
	}
	if s.c.guardState(ctx).guard {
		return nil, privateModeConflict()
	}
	// The caller's idempotency key, if any, so each batch can get its own.
	probe := &api.Call{}
	api.Apply(probe, reqOpts)
	several := len(rows) > KnownCustomersBatchSize
	for start := 0; start < len(rows); start += KnownCustomersBatchSize {
		end := start + KnownCustomersBatchSize
		if end > len(rows) {
			end = len(rows)
		}
		call := &api.Call{Method: "POST", Path: "/v1/known-customers/import", Body: map[string]any{"customers": rows[start:end]}}
		api.Apply(call, reqOpts)
		if several && probe.IdempotencyKey != "" {
			call.IdempotencyKey = probe.IdempotencyKey + "-" + strconv.Itoa(start/KnownCustomersBatchSize)
		}
		res, err := s.c.req.Do(ctx, call)
		if err != nil {
			return nil, err
		}
		part, err := decodeResult[KnownCustomersImportResult](res)
		if err != nil {
			return nil, err
		}
		if part == nil {
			continue
		}
		total.Accepted += part.Accepted
		total.Refused += part.Refused
		for reason, n := range part.RefusedByReason {
			total.RefusedByReason[reason] += n
		}
	}
	return total, nil
}

// Remove removes one imported customer (POST /v1/known-customers/remove; the ID travels in the body, never in a
// URL). In private mode it returns a ConflictError private_mode_conflict before sending anything.
//
//	answer, err := client.KnownCustomers.Remove(ctx, "u_10482")
//	if err == nil && answer.Removed {
//		log.Print("removed")
//	}
func (s *KnownCustomersService) Remove(ctx context.Context, customerID string, reqOpts ...RequestOption) (*KnownCustomerRemoved, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if customerID == "" {
		return nil, localError("invalid_customer_id", "customerID must be a non-empty string.", "customer_id")
	}
	if s.c.guardState(ctx).guard {
		return nil, privateModeConflict()
	}
	call := &api.Call{Method: "POST", Path: "/v1/known-customers/remove", Body: map[string]any{"customer_id": customerID}}
	api.Apply(call, reqOpts)
	res, err := s.c.req.Do(ctx, call)
	if err != nil {
		return nil, err
	}
	return decodeResult[KnownCustomerRemoved](res)
}
