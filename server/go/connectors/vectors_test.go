package connectors

// conformance/vectors/message-connector-cases.json: what each connector asks its provider and what it makes of the
// answer. Nothing is sent: the HTTP client is a stand-in, the mail server runs on this machine, and every key is made
// here.

import (
	"bufio"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/seam"
)

type object = map[string]any

type vectorCase struct {
	ID        string `json:"id"`
	Connector string `json:"connector"`
	Options   object `json:"options"`
	Message   object `json:"message"`
	Exchanges []struct {
		Request struct {
			Method  string `json:"method"`
			URL     string `json:"url"`
			Headers object `json:"headers"`
			JSON    any    `json:"json"`
			Form    object `json:"form"`
		} `json:"request"`
		Answer *struct {
			Status  int               `json:"status"`
			Headers map[string]string `json:"headers"`
			JSON    json.RawMessage   `json:"json"`
			Text    string            `json:"text"`
		} `json:"answer"`
		Fail failure `json:"fail"`
	} `json:"exchanges"`
	Outcome       object   `json:"outcome"`
	Log           *string  `json:"log"`
	InvalidTokens []string `json:"invalid_tokens"`
	Send          int      `json:"send"`
	Server        any      `json:"server"`
	Session       object   `json:"session"`
}

var vectors struct {
	NowMS   int64 `json:"now_ms"`
	Options []struct {
		Connector string  `json:"connector"`
		Options   object  `json:"options"`
		Error     *string `json:"error"`
	} `json:"options"`
	Cases []vectorCase `json:"cases"`
	SMTP  []vectorCase `json:"smtp"`
}

var (
	rsaKey, _  = rsa.GenerateKey(rand.Reader, 2048)
	p256Key, _ = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	rsaPEM     = keyPEM(rsaKey)
	p256PEM    = keyPEM(p256Key)
)

func keyPEM(key any) string {
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		panic(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

var conformance = filepath.Join("..", "..", "conformance")

func readVectors(t *testing.T) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(conformance, "vectors", "message-connector-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.Options) < 200 || len(vectors.Cases) < 300 || len(vectors.SMTP) < 28 {
		t.Fatalf("%d options, %d cases, %d smtp", len(vectors.Options), len(vectors.Cases), len(vectors.SMTP))
	}
}

// prepared puts the test's keys and JSON texts in place.
func prepared(value any) any {
	switch v := value.(type) {
	case []any:
		for i, item := range v {
			v[i] = prepared(item)
		}
	case object:
		switch {
		case v["$key"] == "rsa":
			return rsaPEM
		case v["$key"] != nil:
			return p256PEM
		case v["json_text"] != nil:
			return encode(prepared(v["json_text"]))
		}
		out := object{}
		for name, item := range v {
			out[name] = prepared(item)
		}
		return out
	}
	return value
}

// given reads a case's options as Go has them. cant says why Go can't: a value of another type, an unknown name, or a
// zero value, which means "not given" here. The compiler or the type refuses what the other SDKs check.
type given struct {
	options object
	read    map[string]bool
	cant    string
}

func (g *given) text(name string, required bool) string {
	g.read[name] = true
	value, there := g.options[name]
	if !there || value == nil {
		return ""
	}
	text, ok := value.(string)
	if !ok {
		g.cant = name + " of another type"
	} else if text == "" && !required {
		g.cant = name + " given as an empty text"
	}
	return text
}

func (g *given) secret(name string, required bool) clikgate.Secret {
	return clikgate.SecretText(g.text(name, required))
}

func (g *given) number(name string) float64 {
	g.read[name] = true
	value, there := g.options[name]
	if !there || value == nil {
		return 0
	}
	number, ok := value.(float64)
	if !ok {
		g.cant = name + " of another type"
	} else if number == 0 {
		g.cant = name + " given as 0"
	}
	return number
}

func (g *given) done() string {
	for name := range g.options {
		if !g.read[name] {
			return "no option " + name
		}
	}
	return g.cant
}

// makeConnector makes a case's connector. cant isn't empty when its options can't be written in Go.
func makeConnector(t *testing.T, name string, options object, with seams, gone InvalidTokenFunc) (send clikgate.SendFunc, shown any, cant string, err error) {
	t.Helper()
	ready, _ := prepared(options).(object)
	g := &given{options: ready, read: map[string]bool{}}
	timeout := time.Duration(g.number("timeout") * float64(time.Second))
	email := func() (string, string, string) {
		return g.text("from_email", true), g.text("from_name", false), g.text("reply_to", false)
	}
	var run func() (clikgate.SendFunc, error)
	switch name {
	case "fcm":
		o := FCMOptions{Timeout: timeout, OnInvalidToken: gone}
		if account, isObject := ready["service_account"].(object); isObject {
			ready["service_account"] = encode(account)
		}
		o.ServiceAccount = g.secret("service_account", true)
		shown, run = o, func() (clikgate.SendFunc, error) { return newFCM(o, with) }
	case "apns":
		o := APNsOptions{Timeout: timeout, OnInvalidToken: gone, KeyID: g.text("key_id", true), TeamID: g.text("team_id", true), P8: g.secret("p8", true), Topic: g.text("topic", true), Environment: g.text("environment", false)}
		shown, run = o, func() (clikgate.SendFunc, error) { return newAPNs(o, with) }
	case "sendgrid":
		o := SendGridOptions{Timeout: timeout, APIKey: g.secret("api_key", true), Region: g.text("region", false)}
		o.FromEmail, o.FromName, o.ReplyTo = email()
		shown, run = o, func() (clikgate.SendFunc, error) { return newSendGrid(o, with) }
	case "brevo":
		o := BrevoOptions{Timeout: timeout, APIKey: g.secret("api_key", true)}
		o.FromEmail, o.FromName, o.ReplyTo = email()
		shown, run = o, func() (clikgate.SendFunc, error) { return newBrevo(o, with) }
	case "ses":
		o := SESOptions{Timeout: timeout, Region: g.text("region", true), ConfigurationSet: g.text("configuration_set", false)}
		o.FromEmail, o.FromName, o.ReplyTo = email()
		g.read["credentials"] = true
		if credentials, isObject := ready["credentials"].(object); isObject {
			inner := &given{options: credentials, read: map[string]bool{}}
			o.Credentials = &SESCredentials{AccessKeyID: inner.text("access_key_id", true), SecretAccessKey: inner.secret("secret_access_key", true), SessionToken: inner.secret("session_token", true)}
			if why := inner.done(); why != "" {
				g.cant = "credentials: " + why
			}
		} else if ready["credentials"] != nil {
			g.cant = "credentials of another type"
		}
		shown, run = o, func() (clikgate.SendFunc, error) { return newSES(o, with) }
	case "smtp":
		port := g.number("port")
		if port != float64(int(port)) {
			g.cant = "a port that isn't whole"
		}
		o := SMTPOptions{Timeout: timeout, Host: g.text("host", true), Port: int(port), Security: g.text("security", false), Username: g.text("username", false), Password: g.secret("password", false)}
		o.FromEmail, o.FromName, o.ReplyTo = email()
		shown, run = o, func() (clikgate.SendFunc, error) { return newSMTP(o, with.now, nil) }
	case "termii":
		o := TermiiOptions{Timeout: timeout, APIKey: g.secret("api_key", true), Sender: g.text("sender", true), BaseURL: g.text("base_url", true), Channel: g.text("channel", false)}
		shown, run = o, func() (clikgate.SendFunc, error) { return newTermii(o, with) }
	case "infobip":
		o := InfobipOptions{Timeout: timeout, APIKey: g.secret("api_key", true), Sender: g.text("sender", true), BaseURL: g.text("base_url", true)}
		shown, run = o, func() (clikgate.SendFunc, error) { return newInfobip(o, with) }
	case "africas_talking":
		o := AfricasTalkingOptions{Timeout: timeout, APIKey: g.secret("api_key", true), Username: g.text("username", true), Sender: g.text("sender", false)}
		shown, run = o, func() (clikgate.SendFunc, error) { return newAfricasTalking(o, with) }
	case "twilio":
		o := TwilioOptions{Timeout: timeout, AccountSID: g.text("account_sid", true), AuthToken: g.secret("auth_token", false), APIKey: g.secret("api_key", false), APIKeySecret: g.secret("api_key_secret", false), Sender: g.text("sender", false), MessagingServiceSID: g.text("messaging_service_sid", false)}
		shown, run = o, func() (clikgate.SendFunc, error) { return newTwilio(o, with) }
	default:
		t.Fatalf("no connector %s", name)
	}
	if cant = g.done(); cant != "" {
		return nil, nil, cant, nil
	}
	send, err = run()
	return send, shown, "", err
}

// secrets may be in nothing that is shown.
func secrets() []string {
	return []string{"made-up", "madeup", "PRIVATE KEY", rsaPEM[40:80], p256PEM[40:80]}
}

func TestOptions(t *testing.T) {
	readVectors(t)
	noCall := seams{now: time.Now, post: func(context.Context, *ask) (*answer, failure) { t.Error("a call"); return nil, lost }}
	checked := 0
	for _, item := range vectors.Options {
		where := fmt.Sprintf("%s %.200s", item.Connector, encode(item.Options))
		send, shown, cant, err := makeConnector(t, item.Connector, item.Options, noCall, nil)
		if cant != "" {
			if item.Error == nil {
				t.Errorf("%s: good options that Go can't have (%s)", where, cant)
			}
			continue
		}
		checked++
		_, _ = fmt.Fprintln(&collected, err)
		for _, secret := range append(secrets(), "evil", "mauve", "Bcc") {
			for _, verb := range []string{"%v", "%+v", "%#v", "%s", "%q", "%x"} {
				if text := fmt.Sprintf(verb, err); strings.Contains(text, secret) {
					t.Errorf("%s: the error shows %s", where, secret)
				}
				if secret == "made-up" || secret == "PRIVATE KEY" {
					if text := fmt.Sprintf(verb, shown) + fmt.Sprintf(verb, struct{ o any }{shown}) + fmt.Sprintf(verb, send); strings.Contains(text, secret) {
						t.Errorf("%s: the options show %s", where, secret)
					}
				}
			}
		}
		if item.Error == nil {
			if err != nil || send == nil {
				t.Errorf("%s: %v", where, err)
			}
			continue
		}
		var e *clikgate.Error
		if send != nil || !errors.As(err, &e) || !errors.Is(err, clikgate.ErrConfiguration) || e.Code != "invalid_option" || e.Param != *item.Error {
			t.Errorf("%s: %v, want %s", where, err, *item.Error)
		}
	}
	if checked < 140 {
		t.Errorf("only %d of %d cases can be written in Go", checked, len(vectors.Options))
	}
	t.Logf("%d of %d", checked, len(vectors.Options))
}

func messageOf(wire object) *clikgate.Message {
	text := func(from object, name string) string { s, _ := from[name].(string); return s }
	texts := func(value any) map[string]string {
		given, ok := value.(object)
		if !ok {
			return nil
		}
		out := map[string]string{}
		for name, item := range given {
			out[name], _ = item.(string)
		}
		return out
	}
	m := &clikgate.Message{ID: text(wire, "id"), CustomerID: text(wire, "customer_id"), ExpiresAt: text(wire, "expires_at"), Channel: clikgate.MessageChannel(text(wire, "channel")), Contact: wire["contact"]}
	content, _ := wire[text(wire, "channel")].(object)
	switch m.Channel {
	case clikgate.ChannelEmail:
		m.Email = &clikgate.EmailContent{Subject: text(content, "subject"), FromName: text(content, "from_name"), HTML: text(content, "html"), Text: text(content, "text"),
			ProviderTemplateID: text(content, "provider_template_id"), TemplateData: texts(content["template_data"]), Headers: texts(content["headers"])}
	case clikgate.ChannelSMS:
		m.SMS = &clikgate.SMSContent{Text: text(content, "text")}
	case clikgate.ChannelPush:
		m.Push = &clikgate.PushContent{AppID: text(content, "app_id"), Title: text(content, "title"), Body: text(content, "body"), ImageURL: text(content, "image_url"), DeepLink: text(content, "deep_link"), Rich: richOf(content["rich"])}
	}
	return m
}

// richOf is the wire form of message.push.rich (SPEC 42.1) as the typed one.
func richOf(value any) *clikgate.RichPush {
	given, ok := value.(object)
	if !ok {
		return nil
	}
	number := func(v any) int64 { n, _ := v.(float64); return int64(n) }
	text := func(name string) string { s, _ := given[name].(string); return s }
	values := map[string]any{}
	if wire, ok := given["values"].(object); ok {
		for name, v := range wire {
			if n, isNumber := v.(float64); isNumber {
				values[name] = int64(n)
			} else {
				values[name] = v
			}
		}
	}
	data, _ := given["android_data"].(bool)
	return &clikgate.RichPush{DesignID: text("design_id"), Version: number(given["version"]), Variant: text("variant"), Group: text("group"), Template: text("template"),
		AndroidData: data, Values: values, ExpiresAt: number(given["expires_at"])}
}

// same compares a value with an expected one and its matchers.
func same(t *testing.T, got, want any, where string) {
	t.Helper()
	switch w := want.(type) {
	case object:
		text, _ := got.(string)
		if pattern, ok := w["$regex"].(string); ok {
			if !regexp.MustCompile(pattern).MatchString(text) {
				t.Errorf("%s: %q isn't %s", where, text, pattern)
			}
			return
		}
		if jwt, ok := w["$jwt"].(object); ok {
			checkJWT(t, text, jwt, where)
			return
		}
		if inner, ok := w["json_text"]; ok {
			var value any
			if json.Unmarshal([]byte(text), &value) != nil || !reflect.DeepEqual(value, inner) {
				t.Errorf("%s: %s", where, text)
			}
			return
		}
		g, ok := got.(object)
		if !ok || len(g) != len(w) {
			t.Errorf("%s: got %v, want %v", where, got, want)
			return
		}
		for name, inner := range w {
			same(t, g[name], inner, where+"."+name)
		}
	case []any:
		g, ok := got.([]any)
		if !ok || len(g) != len(w) {
			t.Errorf("%s: got %v, want %v", where, got, want)
			return
		}
		for i, inner := range w {
			same(t, g[i], inner, fmt.Sprintf("%s[%d]", where, i))
		}
	default:
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %v, want %v", where, got, want)
		}
	}
}

func checkJWT(t *testing.T, text string, want object, where string) {
	t.Helper()
	prefix, _ := want["prefix"].(string)
	parts := strings.Split(strings.TrimPrefix(text, prefix), ".")
	if !strings.HasPrefix(text, prefix) || len(parts) != 3 {
		t.Errorf("%s: no token", where)
		return
	}
	for i, name := range []string{"header", "claims"} {
		data, _ := base64.RawURLEncoding.DecodeString(parts[i])
		var value any
		if json.Unmarshal(data, &value) != nil || !reflect.DeepEqual(value, want[name]) {
			t.Errorf("%s: the %s is %s", where, name, data)
		}
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	signature, _ := base64.RawURLEncoding.DecodeString(parts[2])
	if want["header"].(object)["alg"] == "RS256" {
		if rsa.VerifyPKCS1v15(&rsaKey.PublicKey, crypto.SHA256, digest[:], signature) != nil {
			t.Errorf("%s: the signature", where)
		}
		return
	}
	if len(signature) != 64 || !ecdsa.Verify(&p256Key.PublicKey, digest[:], new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])) {
		t.Errorf("%s: the signature", where)
	}
}

// checkOutcome compares an outcome as it would go to Clikgate, and the note for the log.
func checkOutcome(t *testing.T, item vectorCase, got clikgate.SendOutcome, note string) {
	t.Helper()
	_, _ = fmt.Fprintln(&collected, note)
	wire := object{"status": got.Status}
	if got.Code != "" {
		wire["code"] = got.Code
	}
	if got.RetryAfter != 0 {
		wire["retry_after_seconds"] = got.RetryAfter.Seconds()
	}
	if !reflect.DeepEqual(wire, item.Outcome) {
		t.Errorf("%s: outcome %v, want %v", item.ID, wire, item.Outcome)
	}
	want := ""
	if item.Log != nil {
		want = *item.Log
	}
	if note != want {
		t.Errorf("%s: the note is %q, want %q", item.ID, note, want)
	}
}

func TestEveryCase(t *testing.T) {
	readVectors(t)
	now := time.UnixMilli(vectors.NowMS)
	ran := map[string]int{}
	for _, item := range vectors.Cases {
		made := 0
		with := seams{now: func() time.Time { return now }, post: func(_ context.Context, request *ask) (*answer, failure) {
			if made == len(item.Exchanges) {
				t.Errorf("%s: a call too many to %s", item.ID, request.url)
				return nil, notConnected
			}
			next := item.Exchanges[made]
			made++
			if request.url != next.Request.URL || next.Request.Method != http.MethodPost || request.timeout <= 0 || request.timeout > maxTimeout {
				t.Errorf("%s: a call to %s", item.ID, request.url)
			}
			header := http.Header{}
			for name, value := range request.header {
				header.Set(name, value)
			}
			for name, want := range next.Request.Headers {
				same(t, header.Get(name), want, item.ID+": "+name)
			}
			if next.Request.JSON != nil {
				var body any
				if err := json.Unmarshal([]byte(request.body), &body); err != nil {
					t.Errorf("%s: %v", item.ID, err)
				}
				same(t, body, next.Request.JSON, item.ID)
			} else {
				fields, _ := url.ParseQuery(request.body)
				body := object{}
				for name, values := range fields {
					body[name] = values[0]
				}
				same(t, body, next.Request.Form, item.ID)
			}
			if next.Fail != "" {
				return nil, next.Fail
			}
			got := &answer{status: next.Answer.Status, header: http.Header{}, body: []byte(next.Answer.Text)}
			if next.Answer.JSON != nil {
				got.body = next.Answer.JSON
			}
			for name, value := range next.Answer.Headers {
				got.header.Set(name, value)
			}
			return got, ""
		}}
		gone := []string{}
		send, _, cant, err := makeConnector(t, item.Connector, item.Options, with, func(_ context.Context, token InvalidToken) {
			if token.CustomerID != "user_8841" || token.AppID != "app_1" {
				t.Errorf("%s: the dead token of somebody else", item.ID)
			}
			gone = append(gone, token.Token)
			panic("the application failed")
		})
		if err != nil || cant != "" {
			t.Errorf("%s: %v %s", item.ID, err, cant)
			continue
		}
		var got clikgate.SendOutcome
		note := ""
		for i := 0; i < max(item.Send, 1); i++ {
			ctx, notes := seam.WithNotes(context.Background())
			if got, err = send(ctx, messageOf(item.Message)); err != nil {
				t.Errorf("%s: %v", item.ID, err)
			}
			note = notes.Of(got)
		}
		checkOutcome(t, item, got, note)
		if made != len(item.Exchanges) {
			t.Errorf("%s: %d calls, want %d", item.ID, made, len(item.Exchanges))
		}
		if !reflect.DeepEqual(gone, append([]string{}, item.InvalidTokens...)) {
			t.Errorf("%s: dead tokens %v, want %v", item.ID, gone, item.InvalidTokens)
		}
		ran[item.Connector]++
	}
	if len(ran) != 9 {
		t.Errorf("connectors %v", ran)
	}
}

// mailServerProcess starts the stand-in mail server, and gives its port and the address that controls it.
func mailServerProcess(t *testing.T) (int, string) {
	t.Helper()
	command := exec.Command("node", filepath.Join(conformance, "mock-server", "smtp.mjs"))
	input, err := command.StdinPipe() // it ends with its input
	if err != nil {
		t.Fatal(err)
	}
	output, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = input.Close()
		_ = command.Wait()
	})
	line, err := bufio.NewReader(output).ReadString('\n')
	text, ok := strings.CutPrefix(line, "CLIKGATE_SMTP_READY ")
	var ready struct {
		Port    int    `json:"port"`
		Control string `json:"control"`
	}
	if err != nil || !ok || json.Unmarshal([]byte(text), &ready) != nil {
		t.Fatalf("the mail server said %q, %v", line, err)
	}
	return ready.Port, ready.Control
}

func withoutQuit(commands any) []any {
	out := []any{}
	list, _ := commands.([]any)
	for _, item := range list {
		if item != "QUIT" { // it may still be on its way
			out = append(out, item)
		}
	}
	return out
}

func TestEverySMTPCase(t *testing.T) {
	readVectors(t)
	port, control := mailServerProcess(t)
	now := time.UnixMilli(vectors.NowMS)
	for _, item := range vectors.SMTP {
		answer, err := http.Post(control+"/script", "application/json", strings.NewReader(encode(item.Server)))
		if err != nil {
			t.Fatal(err)
		}
		_ = answer.Body.Close()
		item.Options["port"] = float64(port)
		send, _, cant, err := makeConnector(t, "smtp", item.Options, seams{now: func() time.Time { return now }}, nil)
		if err != nil || cant != "" {
			t.Errorf("%s: %v %s", item.ID, err, cant)
			continue
		}
		ctx, notes := seam.WithNotes(context.Background())
		got, err := send(ctx, messageOf(item.Message))
		if err != nil {
			t.Errorf("%s: %v", item.ID, err)
		}
		checkOutcome(t, item, got, notes.Of(got))

		answer, err = http.Get(control + "/session")
		if err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(answer.Body)
		_ = answer.Body.Close()
		var session object
		if err := json.Unmarshal(data, &session); err != nil {
			t.Fatal(err)
		}
		for name, want := range item.Session {
			mail, hasMail := want.(object)
			switch {
			case name == "commands":
				same(t, withoutQuit(session[name]), withoutQuit(want), item.ID)
			case name == "mail" && hasMail:
				checkMail(t, item.ID, session[name], mail)
			default:
				same(t, session[name], want, item.ID+": "+name)
			}
		}
	}
}

func checkMail(t *testing.T, id string, given any, want object) {
	t.Helper()
	mail, ok := given.(object)
	if !ok {
		t.Errorf("%s: no email arrived", id)
		return
	}
	headers, _ := mail["headers"].(object)
	for name, value := range want {
		switch name {
		case "headers":
			for header, text := range value.(object) {
				same(t, headers[header], text, id+": "+header)
			}
		case "absent":
			for _, header := range value.([]any) {
				if _, there := headers[header.(string)]; there {
					t.Errorf("%s: the email has the header %s", id, header)
				}
			}
		default:
			same(t, mail[name], value, id+": "+name)
		}
	}
}
