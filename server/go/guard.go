package clikgate

import (
	"sort"
	"strings"
)

// guardKind names the kind of payload the private-mode guard checks.
type guardKind string

const (
	guardGoal                guardKind = "goal"
	guardConversion          guardKind = "conversion"
	guardIdentify            guardKind = "identify"
	guardReversal            guardKind = "reversal"
	guardPaymentConfirmation guardKind = "payment_confirmation"
)

// set makes a lookup set from a list of field names.
func set(names ...string) map[string]bool {
	m := make(map[string]bool, len(names))
	for _, n := range names {
		m[n] = true
	}
	return m
}

// privateAllowed lists the wire fields allowed while private mode is on (SPEC 12.2, 22.2, 24, 25). These lists
// match the API's own lists; the reversal list is stricter on purpose (free-text reason stays local).
var privateAllowed = map[guardKind]map[string]bool{
	guardGoal: set("goal", "click_id", "code", "reference", "value", "currency", "is_first", "occurred_at", "consent",
		"provider", "kept_by", "browser_engine", "platform", "label", "hashed_email", "hashed_phone_e164", "hashed_phone_digits"),
	guardConversion: set("goal", "click_id", "code", "reference", "value", "currency", "is_first", "occurred_at", "consent",
		"provider", "kept_by", "browser_engine", "platform", "external_id", "hashed_email", "hashed_phone_e164", "hashed_phone_digits"),
	guardIdentify: set("click_id", "app_id", "installation_id", "label"),
	guardReversal: set("goal", "reference", "value", "external_id", "amount_minor"),
	guardPaymentConfirmation: set("provider", "reference", "status", "amount", "amount_minor", "currency", "occurred_at",
		"aliases", "click_id", "goal", "test", "refund_id", "source_plugin"),
}

// redacted is shown instead of a reference while private mode is (or may be) on.
const redacted = "[redacted]"

// guardPayload refuses the first wire field that private mode doesn't allow: metadata first, then consent, then
// the others in alphabetical order. Fields whose value is nil are not checked. The error names the field, never
// its value, and nothing is sent.
func guardPayload(kind guardKind, wire map[string]any) error {
	allowed := privateAllowed[kind]
	var refused []string
	for k, v := range wire {
		if v == nil || allowed[k] {
			continue
		}
		refused = append(refused, k)
	}
	if len(refused) == 0 {
		return nil
	}
	rank := func(k string) int {
		switch k {
		case "metadata":
			return 0
		case "consent":
			return 1
		}
		return 2
	}
	sort.Slice(refused, func(i, j int) bool {
		ri, rj := rank(refused[i]), rank(refused[j])
		if ri != rj {
			return ri < rj
		}
		return refused[i] < refused[j]
	})
	field := refused[0]
	names := make([]string, 0, len(allowed))
	for n := range allowed {
		names = append(names, n)
	}
	sort.Strings(names)
	return privateFieldError(field, `Private mode is on: the field "`+field+`" can't be sent. Only `+strings.Join(names, ", ")+" are allowed.")
}
