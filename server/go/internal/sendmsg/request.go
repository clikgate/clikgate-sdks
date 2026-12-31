package sendmsg

// Reading a send request, and filling its content.

import (
	"encoding/json"
	"regexp"
	"time"
)

// The channels, in the order they are named to Clikgate.
const (
	Email = "email"
	SMS   = "sms"
	Push  = "push"
)

// Channels are the channels, in the order they are named to Clikgate.
var Channels = []string{Email, SMS, Push}

// Protocol is the version of the send request this SDK reads.
const Protocol = 1

// UnsubscribeURL is the link variable every server fills without declaring it.
const UnsubscribeURL = "unsubscribe_url"

// Request is a send request that could be read.
type Request struct {
	ID, Channel, CustomerID string
	Livemode                bool
	FlowID, StepID, Purpose string
	ExpiresAt               string
	Expires                 time.Time
	Style                   string
	Variables               []Variable
	// Rich is the push's `rich` as it was sent (decoded, numbers as json.Number); nil without one. ReadRich reads it.
	Rich   any
	fields map[string]*string
}

// field is one field of a channel's content.
type field struct {
	name   string
	needed bool
}

// contentFields are the fields of each channel's content that a server reads.
var contentFields = map[string][]field{
	Email: {{"subject", true}, {"from_name", false}, {"html", false}, {"text", false}, {"provider_template_id", false}},
	SMS:   {{"text", true}},
	Push:  {{"app_id", false}, {"title", true}, {"body", true}, {"image_url", false}, {"deep_link", false}},
}

var timeShape = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$`)

// idShape: an ID goes into a path, and into fields and headers at a provider.
var idShape = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// RequestID is the ID of a request, however unreadable the rest is, or "" when it has none or it isn't one.
//
//	RequestID([]byte(`{"id":"srq_1"}`)) // "srq_1"
func RequestID(data json.RawMessage) string {
	id, _ := Text(Object(data)["id"])
	if !idShape.MatchString(id) {
		return ""
	}
	return id
}

// ReadRequest reads a request of this protocol; nil when something it needs is missing or unknown.
//
//	request := ReadRequest(leased.Request)
func ReadRequest(data json.RawMessage) *Request {
	value, err := decode(data)
	given, ok := value.(map[string]any)
	// Half of a surrogate pair is no character: what a provider makes of it is anyone's guess
	if err != nil || !ok || !IsUnicode(data) {
		return nil
	}
	text := func(name string) string { s, _ := given[name].(string); return s }
	protocol, _ := given["protocol"].(json.Number)
	version, err := protocol.Float64()
	if err != nil || version != Protocol {
		return nil
	}
	r := &Request{ID: text("id"), Channel: text("channel"), CustomerID: text("customer_id"), FlowID: text("flow_id"), StepID: text("step_id"),
		Purpose: text("purpose"), ExpiresAt: text("expires_at"), Style: text("variable_style"), fields: map[string]*string{}}
	if r.Livemode, ok = given["livemode"].(bool); !ok || !idShape.MatchString(r.ID) || r.CustomerID == "" || !IsStyle(r.Style) || !timeShape.MatchString(r.ExpiresAt) {
		return nil
	}
	if r.Expires, err = time.Parse(time.RFC3339, r.ExpiresAt); err != nil {
		return nil
	}
	if r.Variables, ok = readVariables(given["variables"]); !ok {
		return nil
	}
	fields, known := contentFields[r.Channel]
	content, ok := given[r.Channel].(map[string]any)
	if !known || !ok {
		return nil
	}
	if r.Channel == Push {
		r.Rich = content["rich"]
	}
	for _, f := range fields {
		switch v := content[f.name].(type) {
		case string:
			r.fields[f.name] = &v
		case nil:
			if f.needed {
				return nil
			}
		default:
			return nil
		}
	}
	return r
}

func readVariables(value any) ([]Variable, bool) {
	list, ok := value.([]any)
	if !ok {
		return nil, false
	}
	out := make([]Variable, 0, len(list))
	for _, item := range list {
		given, _ := item.(map[string]any)
		var v Variable
		if v.Name, ok = given["name"].(string); !ok {
			return nil, false
		}
		v.Source, _ = given["source"].(string)
		v.Kind, _ = given["kind"].(string)
		if (v.Source != SourceServer && v.Source != SourceClikgate) || (v.Kind != KindText && v.Kind != KindLink) {
			return nil, false
		}
		switch fallback := given["fallback"].(type) {
		case string:
			v.Fallback = &fallback
		case nil:
		default:
			return nil, false
		}
		// What comes next to a variable this server fills is not its value
		if v.Source == SourceClikgate {
			v.Value = given["value"]
		}
		out = append(out, v)
	}
	return out, true
}

// Needed are the names the server has to fill, in order.
//
//	request.Needed() // [first_name]
func (r *Request) Needed() []string {
	var out []string
	for _, item := range r.Variables {
		if item.Source == SourceServer {
			out = append(out, item.Name)
		}
	}
	return out
}

// Given is a field of the content as it was sent, "" when it is null.
//
//	request.Given("provider_template_id")
func (r *Request) Given(name string) string {
	if value := r.fields[name]; value != nil {
		return *value
	}
	return ""
}

// Headers are the headers an email needs: List-Unsubscribe when the request has the unsubscribe link.
//
//	request.Headers(filler) // map[List-Unsubscribe:<https://shop.example/stop>]
func (r *Request) Headers(filler *Filler) map[string]string {
	out := map[string]string{}
	for _, item := range r.Variables {
		if item.Name == UnsubscribeURL && item.Kind == KindLink {
			if link := filler.One(UnsubscribeURL, FormatLine); link != "" {
				out["List-Unsubscribe"] = "<" + link + ">"
			}
			break
		}
	}
	return out
}

// Content is what the text rules of message signing look at, before anything is filled (SPEC 40.9).
type Content struct {
	Texts []string
	HTML  string
	// DeepLink is the address a push opens.
	DeepLink  string
	Variables []Variable
	Style     string
}

// Content is the request's content for the text rules.
//
//	code := client.Signing.RefusedContent(request.Content())
func (r *Request) Content() *Content {
	c := &Content{Variables: r.Variables, Style: r.Style}
	switch r.Channel {
	case Email:
		c.Texts = []string{r.Given("subject"), r.Given("from_name"), r.Given("text")}
		c.HTML = r.Given("html")
	case SMS:
		c.Texts = []string{r.Given("text")}
	case Push:
		c.Texts = []string{r.Given("title"), r.Given("body")}
		c.DeepLink = r.Given("deep_link")
	}
	return c
}

// Shown is the text that stands for a variable when its content is read by a person who doesn't know its value yet:
// Clikgate's value, else the fallback. false when it has neither.
//
//	text, ok := variable.Shown()
func (v Variable) Shown() (string, bool) {
	if v.Source == SourceClikgate {
		if text, ok := plain(v.Value); ok {
			return text, true
		}
	}
	if v.Fallback != nil {
		return *v.Fallback, true
	}
	return "", false
}
