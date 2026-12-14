package clikgate

import (
	"encoding/json"
	"math/big"
	"strings"
)

// Reward amounts (SPEC section 28): a reward side has amount_minor (whole minor units, e.g. kobo) and a currency.
// The SDK adds "amount", the same amount in normal units as a decimal string with exactly the currency's ISO 4217
// number of fraction digits. It is done on the digits, never with floating-point numbers.

// currencyExponents lists the ISO 4217 exponents other than 2 (the backend's list). Every other code has 2.
var currencyExponents = map[string]int{
	"BHD": 3, "BIF": 0, "CLF": 4, "CLP": 0, "DJF": 0, "GNF": 0, "IQD": 3, "ISK": 0, "JOD": 3, "JPY": 0, "KMF": 0,
	"KRW": 0, "KWD": 3, "LYD": 3, "OMR": 3, "PYG": 0, "RWF": 0, "TND": 3, "UGX": 0, "UYI": 0, "UYW": 4, "VND": 0,
	"VUV": 0, "XAF": 0, "XOF": 0, "XPF": 0,
}

// CurrencyExponent is the number of fraction digits of a currency's normal units (ISO 4217): 2 for NGN and USD,
// 0 for JPY, 3 for KWD. A code it doesn't know has 2. The code is matched in any case.
//
//	clikgate.CurrencyExponent("jpy") // 0
func CurrencyExponent(currency string) int {
	if e, ok := currencyExponents[strings.ToUpper(currency)]; ok {
		return e
	}
	return 2
}

// MinorToAmount writes an amount in minor units as a decimal string in normal units, with exactly the currency's
// number of fraction digits: 50000 NGN is "500.00", 1500 JPY is "1500", 12345 KWD is "12.345". No float is used.
//
//	clikgate.MinorToAmount(50000, "NGN") // "500.00"
func MinorToAmount(amountMinor int64, currency string) string {
	return minorTextToAmount(big.NewInt(amountMinor).String(), currency)
}

// minorTextToAmount is MinorToAmount for an integer written as text (any size). It moves the decimal point.
func minorTextToAmount(digits, currency string) string {
	exp := CurrencyExponent(currency)
	negative := strings.HasPrefix(digits, "-")
	digits = strings.TrimPrefix(digits, "-")
	for len(digits) < exp+1 {
		digits = "0" + digits
	}
	whole := digits
	if exp > 0 {
		whole = digits[:len(digits)-exp] + "." + digits[len(digits)-exp:]
	}
	if negative {
		return "-" + whole
	}
	return whole
}

// integerText is the base-10 text of a JSON integer (json.Number without a fraction or exponent), else "".
func integerText(v any) string {
	n, ok := v.(json.Number)
	if !ok {
		return ""
	}
	s := n.String()
	body := strings.TrimPrefix(s, "-")
	if !isDigits(body) {
		return ""
	}
	return s
}

// addRewardAmount adds "amount" to one reward side (a map) that has an integer amount_minor and a non-empty
// currency.
func addRewardAmount(side any) {
	m, ok := side.(map[string]any)
	if !ok {
		return
	}
	digits := integerText(m["amount_minor"])
	currency, _ := m["currency"].(string)
	if digits == "" || currency == "" {
		return
	}
	m["amount"] = minorTextToAmount(digits, currency)
}

// addRewardAmounts adds "amount" to both sides of a reward object (RewardInfo) held under key in m.
func addRewardAmounts(m map[string]any, key string) {
	reward, ok := m[key].(map[string]any)
	if !ok {
		return
	}
	addRewardAmount(reward["referrer"])
	addRewardAmount(reward["referee"])
}
