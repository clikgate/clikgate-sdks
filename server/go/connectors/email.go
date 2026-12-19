package connectors

// Email through SendGrid and Brevo.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go"
)

const messageIDField = "clikgate_message_id"

// letter is what is to be sent, and to whom.
type letter struct {
	id, to, fromName, subject string
	text, html, template      string
	data, headers             map[string]string
}

// letterOf reads a message; a result when it can't be sent.
func letterOf(message *clikgate.Message, from sender) (*letter, *result) {
	stop := func(outcome clikgate.SendOutcome, note string) (*letter, *result) {
		r := noted(outcome, note, nil)
		return nil, &r
	}
	contact, ok := textOf(message.Contact)
	if !ok {
		return stop(notConfigured, "contact_missing")
	}
	to, ok := emailAddress(contact)
	if !ok {
		return stop(noContact, "contact_unusable")
	}
	email := message.Email
	if email == nil || email.Text == "" && email.HTML == "" && email.ProviderTemplateID == "" {
		return stop(notConfigured, "content_empty")
	}
	l := &letter{id: message.ID, to: to, fromName: email.FromName, subject: email.Subject, text: email.Text, html: email.HTML,
		template: email.ProviderTemplateID, data: email.TemplateData, headers: email.Headers}
	if l.fromName == "" {
		l.fromName = from.name
	}
	if l.data == nil {
		l.data = map[string]string{}
	}
	return l, nil
}

// emailConnector is a send function: request is what it asks for one letter (or why it can't), read what it makes of
// the answer.
func emailConnector(connector string, from sender, post postFunc, request func(context.Context, *letter) (*ask, *result), read func(*answer) result) clikgate.SendFunc {
	return func(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
		l, stopped := letterOf(message, from)
		if stopped != nil {
			return stopped.tell(ctx, connector)
		}
		made, stopped := request(ctx, l)
		if stopped != nil {
			return stopped.tell(ctx, connector)
		}
		return call(ctx, post, made, read).tell(ctx, connector)
	}
}

// encode is a value as JSON. The values are texts, numbers, lists and objects, which always can be written.
func encode(value any) string {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(value)
	return string(bytes.TrimSuffix(out.Bytes(), []byte("\n")))
}

func jsonHeader(more ...string) map[string]string {
	return withHeaders("application/json", more)
}

func withHeaders(contentType string, more []string) map[string]string {
	out := map[string]string{"Content-Type": contentType, "Accept": "application/json"}
	for i := 0; i+1 < len(more); i += 2 {
		out[more[i]] = more[i+1]
	}
	return out
}

// uuidOf is a UUID that is always the same for the same text, for providers that take the message's ID in this form only.
func uuidOf(text string) string {
	sum := sha256.Sum256([]byte(text))
	sum[6] = sum[6]&0x0f | 0x40
	sum[8] = sum[8]&0x3f | 0x80
	digits := hex.EncodeToString(sum[:16])
	return digits[:8] + "-" + digits[8:12] + "-" + digits[12:16] + "-" + digits[16:20] + "-" + digits[20:]
}

// address is an email address in a provider's JSON.
type address struct {
	Email string `json:"email"`
	Name  string `json:"name,omitempty"`
}

func replyTo(from sender) *address {
	if from.replyTo == "" {
		return nil
	}
	return &address{Email: from.replyTo}
}

// SendGridOptions are the options of SendGrid.
type SendGridOptions struct {
	// APIKey is an API key with "Mail Send". Required.
	APIKey clikgate.Secret
	// FromEmail is the address your emails come from. The provider must know it. Required.
	FromEmail string
	// FromName is the name next to it, unless your team wrote one in the message.
	FromName string
	// ReplyTo is where answers go.
	ReplyTo string
	// Region is "eu" for an account in SendGrid's EU region, else "global" (the default).
	Region string
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

// SendGrid sends email through SendGrid. A provider template of your team's is a dynamic template (d-…). Its event
// webhook gives the message's ID back as clikgate_message_id.
//
//	send, err := connectors.SendGrid(connectors.SendGridOptions{APIKey: clikgate.SecretText(key), FromEmail: "hello@shop.example"})
func SendGrid(options SendGridOptions) (clikgate.SendFunc, error) {
	return newSendGrid(options, live())
}

func newSendGrid(options SendGridOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "SendGrid"}
	apiKey := s.secret("api_key", options.APIKey)
	from := s.sender(options.FromEmail, options.FromName, options.ReplyTo)
	url := "https://api.sendgrid.com/v3/mail/send"
	if s.oneOf("region", options.Region, "global", "eu") == "eu" {
		url = "https://api.eu.sendgrid.com/v3/mail/send"
	}
	timeout := s.timeout(options.Timeout)
	if s.err != nil {
		return nil, s.err
	}
	type content struct {
		Type  string `json:"type"`
		Value string `json:"value"`
	}
	return emailConnector("sendgrid", from, with.post, func(_ context.Context, l *letter) (*ask, *result) {
		person := map[string]any{"to": []address{{Email: l.to}}, "custom_args": map[string]string{messageIDField: l.id}}
		body := map[string]any{"personalizations": []any{person}, "from": address{from.email, l.fromName}, "subject": l.subject}
		if to := replyTo(from); to != nil {
			body["reply_to"] = to
		}
		if l.template != "" {
			person["dynamic_template_data"] = l.data
			body["template_id"] = l.template
		} else {
			var parts []content
			if l.text != "" {
				parts = append(parts, content{"text/plain", l.text})
			}
			if l.html != "" {
				parts = append(parts, content{"text/html", l.html})
			}
			body["content"] = parts
		}
		if len(l.headers) > 0 {
			body["headers"] = l.headers
		}
		return &ask{url: url, header: jsonHeader("Authorization", "Bearer "+apiKey), body: encode(body), timeout: timeout}, nil
	}, func(a *answer) result { return byStatus(a, nil) }), nil
}

// BrevoOptions are the options of Brevo.
type BrevoOptions struct {
	// APIKey is an API key (not an SMTP key). Required.
	APIKey clikgate.Secret
	// FromEmail is the address your emails come from. The provider must know it. Required.
	FromEmail string
	// FromName is the name next to it, unless your team wrote one in the message.
	FromName string
	// ReplyTo is where answers go.
	ReplyTo string
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

var brevoTemplate = regexp.MustCompile(`^[1-9][0-9]{0,14}$`)

// brevoText is a text that Brevo doesn't read as its template language, which it does in every content: a customer's
// "{{contact.EMAIL}}" stays what it is, with a space in it.
func brevoText(text string) string {
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		out.WriteByte(text[i])
		if text[i] == '{' && i+1 < len(text) && strings.IndexByte("{%#", text[i+1]) >= 0 {
			out.WriteByte(' ')
		}
	}
	return out.String()
}

// Brevo sends email through Brevo. A provider template of your team's is the template's number. Its webhook gives the
// message's ID back as X-Mailin-custom.
//
//	send, err := connectors.Brevo(connectors.BrevoOptions{APIKey: clikgate.SecretText(key), FromEmail: "hello@shop.example"})
func Brevo(options BrevoOptions) (clikgate.SendFunc, error) { return newBrevo(options, live()) }

func newBrevo(options BrevoOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "Brevo"}
	apiKey := s.secret("api_key", options.APIKey)
	from := s.sender(options.FromEmail, options.FromName, options.ReplyTo)
	timeout := s.timeout(options.Timeout)
	if s.err != nil {
		return nil, s.err
	}
	return emailConnector("brevo", from, with.post, func(_ context.Context, l *letter) (*ask, *result) {
		headers := map[string]string{}
		for name, value := range l.headers {
			headers[name] = value
		}
		headers["idempotencyKey"], headers["X-Mailin-custom"] = uuidOf(l.id), l.id
		body := map[string]any{"sender": address{from.email, brevoText(l.fromName)}, "to": []address{{Email: l.to}}, "subject": brevoText(l.subject), "headers": headers}
		if to := replyTo(from); to != nil {
			body["replyTo"] = to
		}
		switch {
		case l.template != "" && !brevoTemplate.MatchString(l.template):
			// Brevo numbers its templates
			r := noted(notConfigured, "template", nil)
			return nil, &r
		case l.template != "":
			body["templateId"] = json.Number(l.template)
			if len(l.data) > 0 {
				body["params"] = l.data
			}
		default:
			if l.text != "" {
				body["textContent"] = brevoText(l.text)
			}
			if l.html != "" {
				body["htmlContent"] = brevoText(l.html)
			}
		}
		return &ask{url: "https://api.brevo.com/v3/smtp/email", header: jsonHeader("api-key", apiKey), body: encode(body), timeout: timeout}, nil
	}, func(a *answer) result {
		code := at(a.json(), "code")
		if a.status == 400 && code == "duplicate_parameter" {
			// It has an email with this key already: this one
			return noted(accepted, a.code(), nil)
		}
		return byStatus(a, code)
	}), nil
}
