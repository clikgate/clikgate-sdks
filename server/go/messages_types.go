package clikgate

// What an application gives to client.Messages, and what it gets.

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/clikgate/clikgate-go/internal/sendmsg"
)

// MessageChannel is where a message goes: ChannelEmail, ChannelSMS or ChannelPush.
type MessageChannel string

// The channels of a message.
const (
	ChannelEmail MessageChannel = "email"
	ChannelSMS   MessageChannel = "sms"
	ChannelPush  MessageChannel = "push"
)

// VariableStyle is how a variable is written in a message's content.
type VariableStyle string

// The styles.
const (
	// StyleDoubleBraces is {{first_name}}, the default.
	StyleDoubleBraces VariableStyle = "{{ }}"
	// StyleBraces is {first_name}.
	StyleBraces VariableStyle = "{ }"
	// StyleStarPipes is *|first_name|*.
	StyleStarPipes VariableStyle = "*| |*"
	// StylePercents is %first_name%.
	StylePercents VariableStyle = "% %"
)

// FillFormat says where a filled content goes.
type FillFormat string

// The formats of Fill.
const (
	// FormatHTML escapes every value.
	FormatHTML FillFormat = "html"
	// FormatText is a text that isn't HTML: nothing is escaped.
	FormatText FillFormat = "text"
	// FormatLine is one line (a subject, a name): nothing is escaped, and line breaks become spaces.
	FormatLine FillFormat = "line"
)

// MessagesOptions are the options of WithMessages. A zero value is the default.
type MessagesOptions struct {
	// VariableStyle is how variables are written in the content your server gets (default StyleDoubleBraces).
	VariableStyle VariableStyle
	// ValuesTimeout is how long your OnValues function may take (default 2 s, at most 30 s).
	ValuesTimeout time.Duration
	// SendTimeout is how long a send function may take (default 60 s, at most 10 minutes).
	SendTimeout time.Duration
	// Concurrency is how many messages the connection handles at the same time, 1 to 20 (default 5).
	Concurrency int
}

// MessageVariable is a variable your server fills: its name and what it is, never a value.
type MessageVariable struct {
	// Name is a letter, then up to 39 letters, digits or "_".
	Name string
	// Description says what it is, for your team in the flow editor (at most 120 characters).
	Description string
}

// ValuesRequest is what your OnValues function gets.
type ValuesRequest struct {
	// CustomerID is your own ID of the customer.
	CustomerID string
	// Needed are the names the message uses.
	Needed []string
	// Channel is the message's channel.
	Channel MessageChannel
}

// ContactRequest is what your OnContact function gets.
type ContactRequest struct {
	// CustomerID is your own ID of the customer.
	CustomerID string
	// Channel is the message's channel.
	Channel MessageChannel
}

// ValuesFunc gives the values of a customer's variables, by name. A value is a text or a whole number (a string, an
// int, a json.Number, a type made from one of them, or a pointer to one); nil and anything else (a float64, a bool, a
// list) counts as missing. A value that is missing takes the fallback your team wrote.
type ValuesFunc func(ctx context.Context, request ValuesRequest) (map[string]any, error)

// ContactFunc finds where a message goes: what it returns is Message.Contact in your send function, whatever its
// type. nil, "", or an empty list means the customer has none, and the message is skipped. A SendOutcome ends the
// message with that outcome.
type ContactFunc func(ctx context.Context, request ContactRequest) (any, error)

// SendFunc sends one message through your provider.
//
// Return OutcomeAccepted() (or the zero SendOutcome) when the provider took the message, another outcome when it
// didn't, or an error. An error, a panic and a function that takes longer than MessagesOptions.SendTimeout are
// "failed", never a second try: the provider may have taken the message. Return OutcomeRetry only when it is certain
// that nothing was sent. An outcome you name, OutcomeAccepted() too, counts even next to an error (the error is logged by
// its type, never its text): return the zero SendOutcome with an error.
//
// The package connectors has send functions ready for well-known providers.
//
// ctx ends after SendTimeout: pass it to your provider's client.
type SendFunc func(ctx context.Context, message *Message) (SendOutcome, error)

// Message is what a send function gets. Exactly one of Email, SMS and Push is set, that of Channel.
//
// Printing a message, and logging it, shows its ID and channel only. Its fields are as they are: don't log them.
type Message struct {
	// ID is the message's ID (srq_…). It never changes for one message: give it to a provider that takes an
	// idempotency key, and to ReportDelivery.
	ID string
	// Channel is ChannelEmail, ChannelSMS or ChannelPush.
	Channel MessageChannel
	// CustomerID is your own ID of the customer.
	CustomerID string
	// Livemode is false for a Test message.
	Livemode bool
	FlowID   string
	StepID   string
	// Purpose is "marketing" or "service".
	Purpose string
	// ExpiresAt is when the message is too late to send, an RFC 3339 text.
	ExpiresAt string
	// Contact is what your OnContact function returned; nil without one.
	Contact any
	Email   *EmailContent
	SMS     *SMSContent
	Push    *PushContent
}

// EmailContent is the filled content of an email. A field that isn't given is "".
type EmailContent struct {
	Subject string
	// FromName is the sender's name your team wrote; the address is your own.
	FromName string
	// HTML is the filled HTML, its values escaped. It is safe to send as it is; don't parse it as a template.
	HTML string
	Text string
	// ProviderTemplateID is the ID of a template at your provider, instead of HTML.
	ProviderTemplateID string
	// TemplateData is, with a ProviderTemplateID, every variable by name, for the template to escape. Else nil.
	TemplateData map[string]string
	// Headers are headers to set on the email: List-Unsubscribe, when the message has an unsubscribe link.
	Headers map[string]string
}

// SMSContent is the filled content of an SMS.
type SMSContent struct {
	Text string
}

// PushContent is the filled content of a push. A field that isn't given is "".
type PushContent struct {
	AppID    string
	Title    string
	Body     string
	ImageURL string
	DeepLink string
	// Rich is set when the push has a rich push design for the app's rich push add-on to draw; nil for a plain push.
	// RichPushData gives what the push carries for it. Title and Body stay the plain push.
	Rich *RichPush
}

// RichPush is the rich push design of a push (SPEC 42.1). Its Values are the person's own: don't log them.
type RichPush struct {
	// DesignID is the design's ID (iam_…).
	DesignID string
	// Version is the design's version, 1 or more.
	Version int64
	// Variant is the A/B version this person gets ("a" to "e"), "" without an A/B test.
	Variant string
	// Group is the push's identity for a later clean-up (pug_…): the notification tag and the APNs collapse ID.
	Group string
	// Template is the design's template: "big_image", "countdown", "progress" or "carousel".
	Template string
	// AndroidData is true when every Android device of the person can draw it: then Android gets a data message.
	AndroidData bool
	// Values are the values the design shows, filled and shaped: "ends_at" and "progress" are int64, the others string.
	Values map[string]any
	// ExpiresAt is when the phone no longer shows the design, in Unix seconds; 0 without one.
	ExpiresAt int64
}

// FillVariable is a variable of Fill.
type FillVariable struct {
	Name string
	// Source is "server" (the default): the value comes from values; or "clikgate": it is Value.
	Source string
	// Kind is "text" (the default) or "link", an https:// address.
	Kind string
	// Fallback stands in for a missing value (clikgate.String("there")). nil: the content can't be filled without
	// a value.
	Fallback *string
	// Value is the value of a variable whose Source is "clikgate".
	Value any
}

// FillOptions are the options of Fill.
type FillOptions struct {
	// Format says where the content goes. It is required: a text put into HTML must be escaped.
	Format FillFormat
	// Variables are the content's variables. nil: those of SetVariables, and unsubscribe_url (a link).
	Variables []FillVariable
	// Style is how variables are written. "": the client's MessagesOptions.VariableStyle.
	Style VariableStyle
}

// OptOutParams are the optional fields of OptOut and OptIn.
type OptOutParams struct {
	// At is when the person chose: clikgate.Time(t) or RFC 3339 text. "": now.
	At DateTime
}

// OptOutItem is one item of ReportOptOuts.
type OptOutItem struct {
	// CustomerID is your own ID of the customer. Required.
	CustomerID string
	// Channel is the channel. Required.
	Channel MessageChannel
	// OptedOut is whether the customer opted out: nil is true; clikgate.Bool(false) is an opt-in.
	OptedOut *bool
	// At is when the person chose: clikgate.Time(t) or RFC 3339 text. "": now.
	At DateTime
}

// The delivery statuses of ReportDelivery. A status added to the API later can be sent as a plain string.
const (
	DeliverySent         = "sent"
	DeliveryDelivered    = "delivered"
	DeliveryOpened       = "opened"
	DeliveryClicked      = "clicked"
	DeliveryBounced      = "bounced"
	DeliveryFailed       = "failed"
	DeliveryUnsubscribed = "unsubscribed"
)

// DeliveryReport is one item of ReportDelivery: what your provider said later about a message.
type DeliveryReport struct {
	// ID is the message's ID (srq_…). Required.
	ID string
	// Status is DeliveryDelivered, DeliveryBounced, … Required.
	Status string
	// At is when it happened: clikgate.Time(t) or RFC 3339 text. "": when Clikgate gets it.
	At DateTime
}

// RejectedReport is an item Clikgate refused.
type RejectedReport struct {
	rawObject
	// Index is the item's position in the list you sent.
	Index int    `json:"index"`
	Code  string `json:"code"`
}

// UnmarshalJSON reads the item and keeps its JSON as it was sent.
func (m *RejectedReport) UnmarshalJSON(b []byte) error {
	type plain RejectedReport
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the item back as the API sent it.
func (m RejectedReport) MarshalJSON() ([]byte, error) {
	type plain RejectedReport
	return writeModel(m.rawObject, plain(m))
}

// ReportResult is what Clikgate took of a list of opt-outs or delivery reports, and what it refused.
type ReportResult struct {
	rawObject
	Accepted int               `json:"accepted"`
	Rejected []*RejectedReport `json:"rejected"`
}

// UnmarshalJSON reads the result and keeps its JSON as it was sent.
func (m *ReportResult) UnmarshalJSON(b []byte) error {
	type plain ReportResult
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the result back as the API sent it.
func (m ReportResult) MarshalJSON() ([]byte, error) {
	type plain ReportResult
	return writeModel(m.rawObject, plain(m))
}

// OptOutStatus says which channels a customer opted out of: true where they did.
type OptOutStatus struct {
	rawObject
	Object string `json:"object"`
	Email  bool   `json:"email"`
	SMS    bool   `json:"sms"`
	Push   bool   `json:"push"`
}

// UnmarshalJSON reads the status and keeps its JSON as it was sent.
func (m *OptOutStatus) UnmarshalJSON(b []byte) error {
	type plain OptOutStatus
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the status back as the API sent it.
func (m OptOutStatus) MarshalJSON() ([]byte, error) {
	type plain OptOutStatus
	return writeModel(m.rawObject, plain(m))
}

// SendServer is the answer to Declare.
type SendServer struct {
	rawObject
	Object        string              `json:"object"`
	VariableStyle string              `json:"variable_style"`
	Variables     SendServerVariables `json:"variables"`
}

// SendServerVariables says how many variables Clikgate took, and which it refused.
type SendServerVariables struct {
	Accepted int               `json:"accepted"`
	Refused  []RefusedVariable `json:"refused"`
}

// RefusedVariable is a variable Clikgate didn't take.
type RefusedVariable struct {
	Name string `json:"name"`
	Code string `json:"code"`
}

// UnmarshalJSON reads the answer and keeps its JSON as it was sent.
func (m *SendServer) UnmarshalJSON(b []byte) error {
	type plain SendServer
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the answer back as the API sent it.
func (m SendServer) MarshalJSON() ([]byte, error) {
	type plain SendServer
	return writeModel(m.rawObject, plain(m))
}

// SendRequestState is the answer to Start and Result.
type SendRequestState struct {
	rawObject
	ID     string `json:"id"`
	Status string `json:"status"`
	// AttemptID is the one Start sent, for Result.
	AttemptID string `json:"attempt_id,omitempty"`
}

// UnmarshalJSON reads the answer and keeps its JSON as it was sent.
func (m *SendRequestState) UnmarshalJSON(b []byte) error {
	type plain SendRequestState
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the answer back as the API sent it, with the AttemptID.
func (m SendRequestState) MarshalJSON() ([]byte, error) {
	type plain SendRequestState
	if fields := sendmsg.Object(m.raw); fields != nil && m.AttemptID != "" {
		fields["attempt_id"], _ = json.Marshal(m.AttemptID)
		return json.Marshal(fields)
	}
	return writeModel(m.rawObject, plain(m))
}

// StartParams are the optional fields of Start.
type StartParams struct {
	// AttemptID names this attempt: 32 lower-case hex digits you made at random. "": a fresh one. Give two calls
	// the same one only to ask again after an answer that never came.
	AttemptID string
}

// ResultParams are the optional fields of Result.
type ResultParams struct {
	// AttemptID is SendRequestState.AttemptID, from Start. "": none is sent.
	AttemptID string
}

// Printing -----------------------------------------------------------------------------------------------------
//
// A message holds an address, names and content; whoever prints one in a log line by accident must not put them
// there. So every way Go has to show a value (fmt's verbs, %#v, encoding/json, log/slog) shows what is safe. The
// methods are on the values, so a copy and a pointer show the same.

func show(state fmt.State, text string) { _, _ = state.Write([]byte(text)) }

func quoted(value any) string {
	data, _ := json.Marshal(value)
	return string(data)
}

// shown is what a printed message shows: its ID (when it is one) and its channel.
func (m Message) shown() map[string]any {
	return map[string]any{"id": shownID(m.ID), "channel": m.Channel}
}

// String shows the message's ID and channel only.
//
//	fmt.Println(message) // clikgate.Message({"channel":"email","id":"srq_…"})
func (m Message) String() string { return "clikgate.Message(" + quoted(m.shown()) + ")" }

// GoString is String, for %#v.
func (m Message) GoString() string { return m.String() }

// Format makes every fmt verb print String.
func (m Message) Format(state fmt.State, _ rune) { show(state, m.String()) }

// MarshalJSON writes the message's ID and channel only. To hand a message to another process, write the fields you
// need yourself.
func (m Message) MarshalJSON() ([]byte, error) { return json.Marshal(m.shown()) }

// LogValue is what log/slog shows: String.
func (m Message) LogValue() slog.Value { return slog.StringValue(m.String()) }

const hiddenContent = "clikgate content (not shown)"

// String shows nothing of the content.
func (c EmailContent) String() string { return hiddenContent }

// GoString is String, for %#v.
func (c EmailContent) GoString() string { return hiddenContent }

// Format makes every fmt verb print String.
func (c EmailContent) Format(state fmt.State, _ rune) { show(state, hiddenContent) }

// MarshalJSON writes nothing of the content.
func (c EmailContent) MarshalJSON() ([]byte, error) { return json.Marshal(hiddenContent) }

// LogValue is what log/slog shows: String.
func (c EmailContent) LogValue() slog.Value { return slog.StringValue(hiddenContent) }

// String shows nothing of the content.
func (c SMSContent) String() string { return hiddenContent }

// GoString is String, for %#v.
func (c SMSContent) GoString() string { return hiddenContent }

// Format makes every fmt verb print String.
func (c SMSContent) Format(state fmt.State, _ rune) { show(state, hiddenContent) }

// MarshalJSON writes nothing of the content.
func (c SMSContent) MarshalJSON() ([]byte, error) { return json.Marshal(hiddenContent) }

// LogValue is what log/slog shows: String.
func (c SMSContent) LogValue() slog.Value { return slog.StringValue(hiddenContent) }

// String shows nothing of the content.
func (c RichPush) String() string { return hiddenContent }

// GoString is String, for %#v.
func (c RichPush) GoString() string { return hiddenContent }

// Format makes every fmt verb print String.
func (c RichPush) Format(state fmt.State, _ rune) { show(state, hiddenContent) }

// MarshalJSON writes nothing of the content.
func (c RichPush) MarshalJSON() ([]byte, error) { return json.Marshal(hiddenContent) }

// LogValue is what log/slog shows: String.
func (c RichPush) LogValue() slog.Value { return slog.StringValue(hiddenContent) }

// String shows nothing of the content.
func (c PushContent) String() string { return hiddenContent }

// GoString is String, for %#v.
func (c PushContent) GoString() string { return hiddenContent }

// Format makes every fmt verb print String.
func (c PushContent) Format(state fmt.State, _ rune) { show(state, hiddenContent) }

// MarshalJSON writes nothing of the content.
func (c PushContent) MarshalJSON() ([]byte, error) { return json.Marshal(hiddenContent) }

// LogValue is what log/slog shows: String.
func (c PushContent) LogValue() slog.Value { return slog.StringValue(hiddenContent) }

func (r ValuesRequest) text() string {
	return "clikgate.ValuesRequest(" + quoted(map[string]any{"channel": r.Channel, "needed": r.Needed}) + ")"
}

// String shows the channel and the names needed, never the customer ID.
func (r ValuesRequest) String() string { return r.text() }

// GoString is String, for %#v.
func (r ValuesRequest) GoString() string { return r.text() }

// Format makes every fmt verb print String.
func (r ValuesRequest) Format(state fmt.State, _ rune) { show(state, r.text()) }

// MarshalJSON writes the channel and the names needed, never the customer ID.
func (r ValuesRequest) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]any{"channel": r.Channel, "needed": r.Needed})
}

// LogValue is what log/slog shows: String.
func (r ValuesRequest) LogValue() slog.Value { return slog.StringValue(r.text()) }

func (r ContactRequest) text() string {
	return "clikgate.ContactRequest(" + quoted(map[string]any{"channel": r.Channel}) + ")"
}

// String shows the channel, never the customer ID.
func (r ContactRequest) String() string { return r.text() }

// GoString is String, for %#v.
func (r ContactRequest) GoString() string { return r.text() }

// Format makes every fmt verb print String.
func (r ContactRequest) Format(state fmt.State, _ rune) { show(state, r.text()) }

// MarshalJSON writes the channel, never the customer ID.
func (r ContactRequest) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]any{"channel": r.Channel})
}

// LogValue is what log/slog shows: String.
func (r ContactRequest) LogValue() slog.Value { return slog.StringValue(r.text()) }
