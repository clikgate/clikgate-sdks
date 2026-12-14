package clikgate

// How a client, and the options that can hold a secret, look when they are printed or logged. A client holds the
// API key and the identity secrets; whoever reads a log line with an identity secret could make identity tokens
// for any customer. So every way Go has to show a value (fmt's verbs, %#v, encoding/json, log/slog) shows the
// mode and the signing status here, never a key or a secret.

import (
	"encoding/json"
	"fmt"
	"log/slog"
)

// clientShown is what a printed client shows.
type clientShown struct {
	Mode    string `json:"mode"`
	Signing any    `json:"signing"`
}

func (c *Client) shown() clientShown {
	if c == nil {
		return clientShown{}
	}
	var signingShown any = map[string]bool{"enabled": false}
	if c.Signing != nil {
		signingShown = c.Signing
	}
	return clientShown{Mode: c.mode, Signing: signingShown}
}

// String shows the mode and the signing status: never the API key or an identity secret.
//
//	fmt.Println(client) // clikgate.Client({"mode":"test","signing":{"enabled":false}})
func (c *Client) String() string {
	data, _ := json.Marshal(c.shown())
	return "clikgate.Client(" + string(data) + ")"
}

// GoString is String, for %#v.
//
//	fmt.Sprintf("%#v", client)
func (c *Client) GoString() string { return c.String() }

// Format makes every fmt verb (%v, %+v, %s, %q, …) print String.
//
//	fmt.Sprintf("%+v", client)
func (c *Client) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(c.String())) }

// MarshalJSON writes the mode and the signing status.
//
//	json.Marshal(client) // {"mode":"test","signing":{"enabled":false}}
func (c *Client) MarshalJSON() ([]byte, error) { return json.Marshal(c.shown()) }

// LogValue is what log/slog shows: String.
//
//	slog.Info("ready", "clikgate", client)
func (c *Client) LogValue() slog.Value { return slog.StringValue(c.String()) }

// shown is the options with the secret replaced by whether one is set.
func (o IdentityTokenOptions) shown() map[string]any {
	out := map[string]any{"app_id": o.AppID, "secret_set": o.Secret.IsSet()}
	if o.IssuedAt != nil {
		out["issued_at"] = *o.IssuedAt
	}
	if o.CustomerSince != nil {
		out["customer_since"] = o.CustomerSince.UTC().Format("2006-01-02T15:04:05Z")
	}
	return out
}

// String shows the options without the secret: only whether one is set.
//
//	fmt.Println(opts) // IdentityTokenOptions({"app_id":"","secret_set":true})
func (o IdentityTokenOptions) String() string {
	data, _ := json.Marshal(o.shown())
	return "IdentityTokenOptions(" + string(data) + ")"
}

// GoString is String, for %#v.
func (o IdentityTokenOptions) GoString() string { return o.String() }

// Format makes every fmt verb print String.
func (o IdentityTokenOptions) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(o.String())) }

// MarshalJSON writes the options without the secret.
func (o IdentityTokenOptions) MarshalJSON() ([]byte, error) { return json.Marshal(o.shown()) }

// LogValue is what log/slog shows: String.
func (o IdentityTokenOptions) LogValue() slog.Value { return slog.StringValue(o.String()) }
