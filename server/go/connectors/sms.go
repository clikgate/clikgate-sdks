package connectors

// SMS through Termii, Infobip, Africa's Talking and Twilio.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/secret"
)

// smsConnector is a send function: request is what it asks for one text to a number (its digits), read what it makes
// of the answer.
func smsConnector(connector string, post postFunc, request func(digits, id, text string) *ask, read func(*answer) result) clikgate.SendFunc {
	return func(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
		contact, ok := textOf(message.Contact)
		if !ok {
			return noted(notConfigured, "contact_missing", nil).tell(ctx, connector)
		}
		digits, ok := phoneDigits(contact)
		if !ok {
			return noted(noContact, "contact_unusable", nil).tell(ctx, connector)
		}
		if message.SMS == nil {
			return noted(notConfigured, "content_empty", nil).tell(ctx, connector)
		}
		return call(ctx, post, request(digits, message.ID, message.SMS.Text), read).tell(ctx, connector)
	}
}

func formHeader(more ...string) map[string]string {
	return withHeaders("application/x-www-form-urlencoded", more)
}

func form(pairs ...string) string {
	values := url.Values{}
	for i := 0; i+1 < len(pairs); i += 2 {
		values.Set(pairs[i], pairs[i+1])
	}
	return values.Encode()
}

// gsm is the alphabet of a plain SMS; a text with another character is longer and dearer.
const gsm = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà\f^{}\\[~]|€"

// TermiiOptions are the options of Termii.
type TermiiOptions struct {
	// APIKey is your account's API key. Required.
	APIKey clikgate.Secret
	// Sender is your sender ID, as Termii approved it. Required.
	Sender string
	// BaseURL is your account's own address, from the Termii dashboard. Required.
	BaseURL string
	// Channel is "dnd" to reach numbers on the do-not-disturb list as well (Termii turns it on for you), else "generic"
	// (the default).
	Channel string
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

// Termii sends SMS through Termii.
//
//	send, err := connectors.Termii(connectors.TermiiOptions{APIKey: clikgate.SecretText(key), Sender: "Shop", BaseURL: os.Getenv("TERMII_BASE_URL")})
func Termii(options TermiiOptions) (clikgate.SendFunc, error) { return newTermii(options, live()) }

func newTermii(options TermiiOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "Termii"}
	apiKey := s.secret("api_key", options.APIKey)
	sender := s.text("sender", options.Sender, nil)
	url := s.baseURL("base_url", options.BaseURL) + "/api/sms/send"
	channel := s.oneOf("channel", options.Channel, "generic", "dnd")
	timeout := s.timeout(options.Timeout)
	if s.err != nil {
		return nil, s.err
	}
	return smsConnector("termii", with.post, func(digits, _, text string) *ask {
		kind := "plain"
		if strings.ContainsFunc(text, func(r rune) bool { return !strings.ContainsRune(gsm, r) }) {
			kind = "unicode"
		}
		body := encode(map[string]string{"api_key": apiKey, "to": digits, "from": sender, "sms": text, "type": kind, "channel": channel})
		return &ask{url: url, header: jsonHeader(), body: body, timeout: timeout}
	}, func(a *answer) result {
		body := a.json()
		if !a.taken() {
			return byStatus(a, at(body, "code"))
		}
		if id, _ := at(body, "message_id").(string); id != "" || at(body, "code") == "ok" {
			return noted(accepted, a.code(), nil)
		}
		return unreadable()
	}), nil
}

// InfobipOptions are the options of Infobip.
type InfobipOptions struct {
	// APIKey is an API key with the scope to send SMS. Required.
	APIKey clikgate.Secret
	// Sender is your sender ID or number. Required.
	Sender string
	// BaseURL is your account's own address: "xxxxx.api.infobip.com". Required.
	BaseURL string
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

// infobipAccount are the statuses that say something of the account: its credit, its sender, its routes.
var infobipAccount = map[int]bool{6: true, 11: true, 12: true, 13: true, 17: true, 18: true, 19: true}

// Infobip sends SMS through Infobip. Its delivery reports have the message's ID as messageId.
//
//	send, err := connectors.Infobip(connectors.InfobipOptions{APIKey: clikgate.SecretText(key), Sender: "Shop", BaseURL: "xxxxx.api.infobip.com"})
func Infobip(options InfobipOptions) (clikgate.SendFunc, error) { return newInfobip(options, live()) }

func newInfobip(options InfobipOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "Infobip"}
	apiKey := s.secret("api_key", options.APIKey)
	sender := s.text("sender", options.Sender, nil)
	url := s.baseURL("base_url", options.BaseURL) + "/sms/3/messages"
	timeout := s.timeout(options.Timeout)
	if s.err != nil {
		return nil, s.err
	}
	return smsConnector("infobip", with.post, func(digits, id, text string) *ask {
		body := encode(map[string]any{"messages": []any{map[string]any{
			"sender": sender, "destinations": []any{map[string]string{"to": digits, "messageId": id}}, "content": map[string]string{"text": text},
		}}})
		return &ask{url: url, header: jsonHeader("Authorization", "App "+apiKey), body: body, timeout: timeout}
	}, func(a *answer) result {
		body := a.json()
		if !a.taken() {
			code := at(body, "errorCode")
			if code == nil {
				code = at(body, "requestError", "serviceException", "messageId")
			}
			return byStatus(a, code)
		}
		status := at(body, "messages", 0, "status")
		group, hasGroup := number(at(status, "groupId"))
		id, hasID := number(at(status, "id"))
		if !hasGroup || !hasID {
			return unreadable()
		}
		outcome := rejected
		switch {
		case id == 23: // it has this message already
			outcome = accepted
		case id == 21:
			outcome = unavailable
		case infobipAccount[id]:
			outcome = notConfigured
		case group == 1 || group == 3:
			outcome = accepted
		}
		return noted(outcome, a.code(), at(status, "id"))
	}), nil
}

// AfricasTalkingOptions are the options of AfricasTalking.
type AfricasTalkingOptions struct {
	// APIKey is your app's API key. Required.
	APIKey clikgate.Secret
	// Username is your app's username; "sandbox" sends to the simulator. Required.
	Username string
	// Sender is your sender ID or short code. "": Africa's Talking picks its own.
	Sender string
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

// AfricasTalking sends SMS through Africa's Talking.
//
//	send, err := connectors.AfricasTalking(connectors.AfricasTalkingOptions{APIKey: clikgate.SecretText(key), Username: "shop"})
func AfricasTalking(options AfricasTalkingOptions) (clikgate.SendFunc, error) {
	return newAfricasTalking(options, live())
}

func newAfricasTalking(options AfricasTalkingOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "AfricasTalking"}
	apiKey := s.secret("api_key", options.APIKey)
	username := s.text("username", options.Username, nil)
	sender := s.optional("sender", options.Sender, nil)
	timeout := s.timeout(options.Timeout)
	if s.err != nil {
		return nil, s.err
	}
	url := "https://api.africastalking.com/version1/messaging"
	if username == "sandbox" {
		url = "https://api.sandbox.africastalking.com/version1/messaging"
	}
	return smsConnector("africas_talking", with.post, func(digits, _, text string) *ask {
		fields := []string{"username", username, "to", "+" + digits, "message", text, "bulkSMSMode", "1"}
		if sender != "" {
			fields = append(fields, "from", sender)
		}
		return &ask{url: url, header: formHeader("apiKey", apiKey), body: form(fields...), timeout: timeout}
	}, readAfricasTalking), nil
}

func readAfricasTalking(a *answer) result {
	if !a.taken() {
		return byStatus(a, nil)
	}
	data := at(a.json(), "SMSMessageData")
	given := at(data, "Recipients", 0, "statusCode")
	code, ok := number(given)
	if !ok {
		recipients, isList := at(data, "Recipients").([]any)
		message, isText := at(data, "Message").(string)
		switch {
		case !isList || len(recipients) > 0 || !isText:
			return unreadable()
		case message == "InvalidSenderId":
			return noted(notConfigured, a.code(), "no_recipient")
		}
		return noted(rejected, a.code(), "no_recipient")
	}
	switch code {
	case 100, 101, 102:
		return noted(accepted, a.code(), nil)
	case 402, 405:
		return noted(notConfigured, a.code(), given)
	case 500, 501:
		return noted(internalError, a.code(), given)
	}
	return noted(rejected, a.code(), given)
}

// TwilioOptions are the options of Twilio.
type TwilioOptions struct {
	// AccountSID is your account's SID, AC…. Required.
	AccountSID string
	// AuthToken is the account's auth token; or give APIKey and APIKeySecret.
	AuthToken clikgate.Secret
	// APIKey is an API key's SID, SK….
	APIKey       clikgate.Secret
	APIKeySecret clikgate.Secret
	// Sender is the number or sender ID messages come from; or give MessagingServiceSID.
	Sender string
	// MessagingServiceSID is a messaging service's SID, MG….
	MessagingServiceSID string
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

var (
	twilioSID = regexp.MustCompile(`^[A-Za-z0-9]{1,64}$`)
	// twilioAccount are the error codes that say something of the account: its sender, its regions, its service
	twilioAccount = map[int]bool{21212: true, 21408: true, 21603: true, 21606: true, 21608: true, 21659: true, 21703: true, 21705: true}
)

// Twilio sends SMS through Twilio. A person who answered STOP is recorded as opted out.
//
//	send, err := connectors.Twilio(connectors.TwilioOptions{AccountSID: sid, AuthToken: clikgate.SecretText(token), Sender: "+15005550006"})
func Twilio(options TwilioOptions) (clikgate.SendFunc, error) { return newTwilio(options, live()) }

func newTwilio(options TwilioOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "Twilio"}
	account := s.text("account_sid", options.AccountSID, twilioSID)
	token := s.optional("auth_token", secret.Reveal(options.AuthToken), nil)
	apiKey := s.optional("api_key", secret.Reveal(options.APIKey), nil)
	apiKeySecret := s.optional("api_key_secret", secret.Reveal(options.APIKeySecret), nil)
	sender := s.optional("sender", options.Sender, nil)
	service := s.optional("messaging_service_sid", options.MessagingServiceSID, twilioSID)
	timeout := s.timeout(options.Timeout)
	switch {
	case token != "" && (apiKey != "" || apiKeySecret != ""):
		s.refuse("auth_token", "give AuthToken, or APIKey and APIKeySecret, not both.")
	case apiKey != "" && apiKeySecret == "":
		s.refuse("api_key_secret", "api_key_secret is missing.")
	case apiKey == "" && apiKeySecret != "":
		s.refuse("api_key", "api_key is missing.")
	case token == "" && apiKey == "":
		s.refuse("auth_token", "give AuthToken, or APIKey and APIKeySecret.")
	case sender != "" && service != "":
		s.refuse("messaging_service_sid", "give Sender or MessagingServiceSID, not both.")
	case sender == "" && service == "":
		s.refuse("sender", "give Sender or MessagingServiceSID.")
	}
	if s.err != nil {
		return nil, s.err
	}
	user, password := account, token
	if token == "" {
		user, password = apiKey, apiKeySecret
	}
	authorization := "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+password))
	from := []string{"From", sender}
	if service != "" {
		from = []string{"MessagingServiceSid", service}
	}
	url := "https://api.twilio.com/2010-04-01/Accounts/" + account + "/Messages.json"
	return smsConnector("twilio", with.post, func(digits, _, text string) *ask {
		return &ask{url: url, header: formHeader("Authorization", authorization), body: form("To", "+"+digits, from[0], from[1], "Body", text), timeout: timeout}
	}, readTwilio), nil
}

func readTwilio(a *answer) result {
	if a.taken() {
		return byStatus(a, nil)
	}
	given := at(a.json(), "code")
	code, _ := given.(json.Number)
	switch whole, _ := number(code); {
	case whole == 21610:
		return noted(clikgate.OutcomeSkipped(clikgate.OutcomeOptedOut), a.code(), given)
	case whole == 20429 || whole == 21611:
		return noted(limited(a.retryAfter()), a.code(), given)
	case twilioAccount[whole]:
		return noted(notConfigured, a.code(), given)
	}
	return byStatus(a, given)
}
