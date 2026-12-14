package clikgate

import (
	"fmt"
	"math/big"
	"strconv"
	"strings"
)

// Money is an amount in normal units (₦2,000,000 is "2000000", never kobo), held as a decimal string so no digit
// is ever lost. Money is never a float64: a float can't hold 0.1 exactly, so the type can't be made from one.
//
//	clikgate.GoalOptions{Value: "1500.50"}                 // a decimal string
//	clikgate.GoalOptions{Value: clikgate.MoneyInt(2000000)} // a whole number
//
// The empty string means "no value": the field is left out of the request.
type Money string

// MoneyInt is a whole amount: MoneyInt(2000000) is "2000000". A negative amount is refused when it is sent.
func MoneyInt(n int64) Money { return Money(strconv.FormatInt(n, 10)) }

// MoneyBig is a whole amount of any size. A nil or negative amount is refused when it is sent.
func MoneyBig(n *big.Int) Money {
	if n == nil {
		return Money("nil")
	}
	return Money(n.String())
}

// isPlainDecimal is true for one or more ASCII digits, then optionally "." and one or more ASCII digits.
func isPlainDecimal(s string) bool {
	dot := strings.IndexByte(s, '.')
	if dot < 0 {
		return isDigits(s)
	}
	return isDigits(s[:dot]) && isDigits(s[dot+1:])
}

// trimMoney removes white space at both ends, as the other SDKs do for money strings.
func trimMoney(s string) string { return strings.TrimSpace(s) }

// FormatValue turns a money amount into the plain decimal string the API takes (SPEC section 8). It accepts
// Money, string, the integer types and *big.Int. Strings are trimmed and must look like "2000000" or "1500.50":
// signs, exponents, thousands separators and a lone "." are refused. Floats are refused: pass a decimal string.
//
// The error is an *Error with code invalid_value (an InvalidRequestError).
//
//	s, err := clikgate.FormatValue("1500.50") // "1500.50"
//	s, err = clikgate.FormatValue(2000000)    // "2000000"
func FormatValue(value any) (string, error) {
	bad := func(why string) error {
		return localError("invalid_value", "value "+why+". Pass a decimal string in normal units, like '1500.50'.", "value")
	}
	switch v := value.(type) {
	case Money:
		return FormatValue(string(v))
	case string:
		s := trimMoney(v)
		if !isPlainDecimal(s) {
			return "", bad("must be a non-negative decimal number")
		}
		return s, nil
	case *big.Int:
		if v == nil {
			return "", bad("is missing")
		}
		if v.Sign() < 0 {
			return "", bad("must not be negative")
		}
		return v.String(), nil
	case int:
		return formatInt(int64(v), bad)
	case int8:
		return formatInt(int64(v), bad)
	case int16:
		return formatInt(int64(v), bad)
	case int32:
		return formatInt(int64(v), bad)
	case int64:
		return formatInt(v, bad)
	case uint:
		return strconv.FormatUint(uint64(v), 10), nil
	case uint8:
		return strconv.FormatUint(uint64(v), 10), nil
	case uint16:
		return strconv.FormatUint(uint64(v), 10), nil
	case uint32:
		return strconv.FormatUint(uint64(v), 10), nil
	case uint64:
		return strconv.FormatUint(v, 10), nil
	case float32, float64:
		return "", bad("is a floating-point number, which can't hold every amount exactly")
	case nil:
		return "", bad("is missing")
	default:
		return "", bad(fmt.Sprintf("has unsupported type %T", value))
	}
}

func formatInt(n int64, bad func(string) error) (string, error) {
	if n < 0 {
		return "", bad("must not be negative")
	}
	return strconv.FormatInt(n, 10), nil
}

// formatMoney formats a Money field for the wire, with the error's param set to the field's wire name.
// ok is false when the amount is empty (not given).
func formatMoney(m Money, param string) (string, bool, error) {
	if m == "" {
		return "", false, nil
	}
	s, err := FormatValue(string(m))
	if err != nil {
		e := asError(err)
		e.Param = param
		return "", false, e
	}
	return s, true, nil
}
