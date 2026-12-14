// Package secret holds a secret text so that no way Go has of showing a value can show it.
//
// Why a function: fmt, encoding/json and log/slog call a type's own String, Format, MarshalJSON or LogValue methods
// only when they can reach them. They can't for a field that isn't exported (an application's
// `type config struct{ key signing.Secret }`), and for some verbs (%s, %q, %x, …) fmt follows a pointer and prints
// what it points to. A func is the one kind of value every one of them prints as an address, never as its
// contents, so the text lives inside a closure.
//
// The public names are signing.Secret and clikgate.Secret (aliases of Text). Reveal is in this internal package
// so that only the SDK's own code can read a secret back.
package secret

import (
	"encoding/json"
	"fmt"
	"log/slog"
)

// Text is a secret text. Its zero value is "not set". It shows itself as Secret(set) or Secret(not set), never its
// text, in every fmt verb, JSON and slog.
type Text struct {
	get func() string
}

// New wraps a text. New("") is the same as not set.
//
//	key := secret.New(os.Getenv("CLIKGATE_SIGNING_KEY"))
func New(text string) Text {
	if text == "" {
		return Text{}
	}
	return Text{get: func() string { return text }}
}

// Reveal gives the text back ("" when not set). Only the SDK's code can call it.
//
//	text := secret.Reveal(opts.Key)
func Reveal(t Text) string {
	if t.get == nil {
		return ""
	}
	return t.get()
}

// IsSet reports whether a non-empty text was given.
//
//	if opts.Key.IsSet() { … }
func (t Text) IsSet() bool { return t.get != nil }

// String shows whether the secret is set, never the secret.
//
//	fmt.Println(opts.Key) // Secret(set)
func (t Text) String() string {
	if t.IsSet() {
		return "Secret(set)"
	}
	return "Secret(not set)"
}

// GoString is String, for %#v.
func (t Text) GoString() string { return t.String() }

// Format makes every fmt verb print String.
func (t Text) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(t.String())) }

// MarshalJSON writes "[set]" or "" (never the secret).
func (t Text) MarshalJSON() ([]byte, error) {
	if t.IsSet() {
		return json.Marshal("[set]")
	}
	return json.Marshal("")
}

// LogValue is what log/slog shows: String.
func (t Text) LogValue() slog.Value { return slog.StringValue(t.String()) }
