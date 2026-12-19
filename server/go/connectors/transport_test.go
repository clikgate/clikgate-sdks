package connectors

// The connectors' own HTTP, HTTP/2 and SMTP connections, against servers on this machine: above all, when it is certain
// that nothing was sent and when it isn't, and that no call is ever written twice. Then a connector's note in the log of
// a whole client.

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/seam"
)

func asking(url string, timeout time.Duration) *ask {
	return &ask{url: url + "/x?y=1", header: map[string]string{"Content-Type": "application/json", "Idempotency-Key": "k"}, body: `{"a":"é"}`, timeout: timeout}
}

func failsAs(t *testing.T, post postFunc, request *ask, want failure) {
	t.Helper()
	if got, why := post(context.Background(), request); why != want || got != nil {
		t.Errorf("failed as %q, want %q", why, want)
	}
}

// listen takes connections on this machine and hands each to serve.
func listen(t *testing.T, serve func(conn net.Conn)) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var open sync.Map
	t.Cleanup(func() {
		_ = listener.Close()
		open.Range(func(conn, _ any) bool { _ = conn.(net.Conn).Close(); return true })
	})
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			open.Store(conn, true)
			go serve(conn)
		}
	}()
	return listener.Addr().String()
}

func closedAddress(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	return listener.Addr().String()
}

func TestEachCallHasAConnectionOfItsOwn(t *testing.T) {
	var mu sync.Mutex
	connections := map[string]bool{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		connections[r.RemoteAddr] = true
		mu.Unlock()
		if string(body) != `{"a":"é"}` || r.URL.RawQuery != "y=1" || r.Method != http.MethodPost || r.Header.Get("Accept-Encoding") != "" {
			t.Error("another request")
		}
		w.Header().Set("Retry-After", "7")
		w.Header().Set("Location", "http://127.0.0.1:1/")
		w.WriteHeader(302)
		_, _ = io.WriteString(w, "ok é")
	}))
	defer server.Close()
	for i := 0; i < 2; i++ {
		got, why := live().post(context.Background(), asking(server.URL, 2*time.Second))
		if why != "" || got.status != 302 || got.retryAfter() != 7*time.Second || string(got.body) != "ok é" {
			t.Fatalf("%v %s", got, why)
		}
	}
	if len(connections) != 2 {
		t.Errorf("%d connections for 2 calls", len(connections))
	}
}

func TestWhyThereIsNoAnswer(t *testing.T) {
	post := live().post
	failsAs(t, post, asking("http://"+closedAddress(t), 2*time.Second), notConnected)
	failsAs(t, post, asking("http://no-such-host.invalid", 2*time.Second), notConnected)
	var hang atomic.Bool
	var requests atomic.Int64
	address := listen(t, func(conn net.Conn) {
		reader := bufio.NewReader(conn)
		if first, err := reader.Peek(1); err != nil || first[0] != 'P' { // not "POST": the begin of TLS
			if !hang.Load() {
				_ = conn.Close()
			}
			return
		}
		if request, err := http.ReadRequest(reader); err == nil {
			_, _ = io.ReadAll(request.Body)
			requests.Add(1)
		}
		if !hang.Load() {
			_ = conn.Close()
		}
	})
	failsAs(t, post, asking("http://"+address, 2*time.Second), lost)
	// TLS that never comes about: nothing was written
	failsAs(t, post, asking("https://"+address, 2*time.Second), notConnected)
	hang.Store(true)
	failsAs(t, post, asking("http://"+address, 200*time.Millisecond), timedOut)
	failsAs(t, post, asking("https://"+address, 200*time.Millisecond), notConnected)
	if n := requests.Load(); n != 2 {
		t.Errorf("%d requests for 2 calls that were lost", n)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, why := post(ctx, asking("http://"+address, time.Second)); why != notConnected {
		t.Errorf("a context that is over: %s", why)
	}
}

func TestALongAnswerIsNotReadForEver(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for r.Context().Err() == nil {
			if _, err := w.Write(make([]byte, 65_536)); err != nil {
				return
			}
		}
	}))
	defer server.Close()
	failsAs(t, live().post, asking(server.URL, 10*time.Second), lost)
}

// trusting is a TLS server on this machine with HTTP/2, and the connection that trusts it.
func trusting(t *testing.T, handler http.HandlerFunc) (*httptest.Server, *keptConnection) {
	t.Helper()
	server := httptest.NewUnstartedServer(handler)
	server.EnableHTTP2 = true
	server.StartTLS()
	t.Cleanup(server.Close)
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	return server, &keptConnection{idle: keptFor, trust: &tls.Config{RootCAs: roots}}
}

func TestOneHTTP2ConnectionIsKept(t *testing.T) {
	var mu sync.Mutex
	connections := map[string]bool{}
	server, kept := trusting(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		connections[r.RemoteAddr] = true
		mu.Unlock()
		if r.ProtoMajor != 2 {
			t.Errorf("HTTP/%d", r.ProtoMajor)
		}
		w.WriteHeader(410)
		_, _ = io.WriteString(w, `{"reason":"Unregistered"}`)
	})
	kept.idle = 300 * time.Millisecond
	calls := func(want int) {
		t.Helper()
		got, why := kept.post(context.Background(), asking(server.URL, 5*time.Second))
		if why != "" || got.status != 410 || string(got.body) != `{"reason":"Unregistered"}` {
			t.Fatalf("%v %s", got, why)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(connections) != want {
			t.Errorf("%d connections, want %d", len(connections), want)
		}
	}
	calls(1)
	calls(1)
	calls(1)
	// Not used for its time: a new one
	time.Sleep(900 * time.Millisecond)
	calls(2)
	// Nor one the other side closed
	server.CloseClientConnections()
	time.Sleep(50 * time.Millisecond)
	calls(3)
}

// frames is the least of an HTTP/2 server: it answers the first stream of each connection with one frame.
func frames(t *testing.T, certificate tls.Certificate, streams *atomic.Int64, answer func(conn net.Conn, stream uint32)) string {
	t.Helper()
	address := listen(t, func(raw net.Conn) {
		conn := tls.Server(raw, &tls.Config{Certificates: []tls.Certificate{certificate}, NextProtos: []string{"h2"}})
		preface := make([]byte, len("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"))
		if _, err := io.ReadFull(conn, preface); err != nil {
			return
		}
		_ = frame(conn, 4, 0, 0, nil) // SETTINGS
		for {
			head := make([]byte, 9)
			if _, err := io.ReadFull(conn, head); err != nil {
				return
			}
			length := int64(head[0])<<16 | int64(head[1])<<8 | int64(head[2])
			if _, err := io.CopyN(io.Discard, conn, length); err != nil {
				return
			}
			if head[3] == 0 && head[4]&1 != 0 { // the end of the body: the whole request is here
				streams.Add(1)
				answer(conn, binary.BigEndian.Uint32(head[5:])&0x7fffffff)
			}
		}
	})
	return "https://" + address
}

func frame(conn net.Conn, kind, flags byte, stream uint32, payload []byte) error {
	head := []byte{byte(len(payload) >> 16), byte(len(payload) >> 8), byte(len(payload)), kind, flags}
	_, err := conn.Write(append(binary.BigEndian.AppendUint32(head, stream), payload...))
	return err
}

func word(values ...uint32) []byte {
	var out []byte
	for _, v := range values {
		out = binary.BigEndian.AppendUint32(out, v)
	}
	return out
}

func TestWhyThereIsNoAnswerOverHTTP2(t *testing.T) {
	server, kept := trusting(t, func(http.ResponseWriter, *http.Request) {})
	failsAs(t, kept.post, asking("https://"+closedAddress(t), 2*time.Second), notConnected)
	// A certificate nobody trusts
	failsAs(t, (&keptConnection{idle: keptFor}).post, asking(server.URL, 2*time.Second), notConnected)
	const reset, goAway = 3, 7
	for name, test := range map[string]struct {
		answer func(conn net.Conn, stream uint32)
		want   failure
	}{
		"refused":                       {func(conn net.Conn, stream uint32) { _ = frame(conn, reset, 0, stream, word(7)) }, notConnected},
		"above the last stream":         {func(conn net.Conn, _ uint32) { _ = frame(conn, goAway, 0, 0, word(0, 0)) }, notConnected},
		"above it, with an error":       {func(conn net.Conn, _ uint32) { _ = frame(conn, goAway, 0, 0, word(0, 2)) }, notConnected},
		"the last stream, then no more": {func(conn net.Conn, stream uint32) { _ = frame(conn, goAway, 0, 0, word(stream, 0)); _ = conn.Close() }, lost},
		"reset with an internal error":  {func(conn net.Conn, stream uint32) { _ = frame(conn, reset, 0, stream, word(2)) }, lost},
		"reset with a protocol error":   {func(conn net.Conn, stream uint32) { _ = frame(conn, reset, 0, stream, word(1)) }, lost},
		"the connection closed":         {func(conn net.Conn, _ uint32) { _ = conn.Close() }, lost},
		"silence":                       {func(net.Conn, uint32) {}, timedOut},
	} {
		t.Run(name, func(t *testing.T) {
			var streams atomic.Int64
			url := frames(t, server.TLS.Certificates[0], &streams, test.answer)
			one := &keptConnection{idle: keptFor, trust: kept.trust}
			timeout := 5 * time.Second
			if test.want == timedOut {
				timeout = 300 * time.Millisecond
			}
			failsAs(t, one.post, asking(url, timeout), test.want)
			time.Sleep(50 * time.Millisecond)
			if n := streams.Load(); n != 1 {
				t.Errorf("it was written %d times", n)
			}
			if one.transport != nil && test.want != notConnected {
				t.Error("a connection that gave no answer is kept")
			}
		})
	}
}

// mailOverTLS is a mail server with STARTTLS or TLS from the first byte. It gives what it heard, "TLS" where TLS began.
func mailOverTLS(t *testing.T, certificate tls.Certificate, security string, injected string) (port int, heard func() string) {
	t.Helper()
	var mu sync.Mutex
	var lines []string
	address := listen(t, func(conn net.Conn) {
		note := func(text string) { mu.Lock(); lines = append(lines, text); mu.Unlock() }
		protect := func() {
			conn = tls.Server(conn, &tls.Config{Certificates: []tls.Certificate{certificate}})
			note("TLS")
		}
		if security == "tls" {
			protect()
		}
		reader := bufio.NewReader(conn)
		_, _ = io.WriteString(conn, "220 mail.test\r\n")
		for body := false; ; {
			line, err := reader.ReadString('\n')
			if err != nil {
				return
			}
			line = strings.TrimRight(line, "\r\n")
			if body {
				if line == "." {
					body = false
					_, _ = io.WriteString(conn, "250 Ok\r\n")
				}
				continue
			}
			verb, _, _ := strings.Cut(line, " ")
			note(verb)
			switch verb {
			case "EHLO":
				_, _ = io.WriteString(conn, "250-mail.test\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n")
			case "STARTTLS":
				_, _ = io.WriteString(conn, "220 Go\r\n"+injected)
				protect()
				reader = bufio.NewReader(conn)
			case "DATA":
				body = true
				_, _ = io.WriteString(conn, "354 Go\r\n")
			default:
				_, _ = io.WriteString(conn, "250 Ok\r\n")
			}
		}
	})
	_, text, _ := net.SplitHostPort(address)
	port, _ = net.LookupPort("tcp", text)
	return port, func() string {
		mu.Lock()
		defer mu.Unlock()
		return strings.TrimSuffix(strings.Join(lines, " "), " QUIT")
	}
}

func anEmail() *clikgate.Message {
	return &clikgate.Message{ID: "srq_1", Channel: clikgate.ChannelEmail, Contact: "ada@shop.example", Email: &clikgate.EmailContent{Subject: "Hi", Text: ".\r\n..\r\nHi"}}
}

func TestMailOverTLS(t *testing.T) {
	server, kept := trusting(t, nil)
	for name, test := range map[string]struct {
		security, injected string
		trust              *tls.Config
		want               clikgate.SendOutcome
		heard, note        string
	}{
		"starttls":                  {"starttls", "", kept.trust, accepted, "EHLO STARTTLS TLS EHLO AUTH MAIL RCPT DATA", ""},
		"tls":                       {"tls", "", kept.trust, accepted, "TLS EHLO AUTH MAIL RCPT DATA", ""},
		"a certificate of nobody's": {"starttls", "", nil, unavailable, "EHLO STARTTLS TLS", "smtp: not_connected"},
		"the same, tls":             {"tls", "", nil, unavailable, "TLS", "smtp: not_connected"},
	} {
		t.Run(name, func(t *testing.T) {
			port, heard := mailOverTLS(t, server.TLS.Certificates[0], test.security, test.injected)
			send, err := newSMTP(SMTPOptions{Host: "127.0.0.1", Port: port, Security: test.security, Username: "user", Password: clikgate.SecretText("made-up"), FromEmail: "hello@shop.example", Timeout: 5 * time.Second}, time.Now, test.trust)
			if err != nil {
				t.Fatal(err)
			}
			ctx, notes := seam.WithNotes(context.Background())
			got, err := send(ctx, anEmail())
			if err != nil || got != test.want || notes.Of(got) != test.note {
				t.Errorf("%v %v %q", got, err, notes.Of(got))
			}
			if text := heard(); text != test.heard {
				t.Errorf("heard %q, want %q", text, test.heard)
			}
		})
	}
}

// What is said before TLS began, in the same packet as the 220, is no answer to anything after it.
func TestNothingSaidBeforeTLSCounts(t *testing.T) {
	server, kept := trusting(t, nil)
	port, _ := mailOverTLS(t, server.TLS.Certificates[0], "starttls", "250-evil\r\n250 AUTH LOGIN\r\n")
	send, err := newSMTP(SMTPOptions{Host: "127.0.0.1", Port: port, Username: "user", Password: clikgate.SecretText("made-up"), FromEmail: "hello@shop.example", Timeout: 5 * time.Second}, time.Now, kept.trust)
	if err != nil {
		t.Fatal(err)
	}
	// Either the TLS handshake sees them and fails, or they are gone; never an answer
	if got, _ := send(context.Background(), anEmail()); got != unavailable && got != accepted {
		t.Errorf("%v", got)
	}
}

func TestAnEndedContextStopsTheMailServersWait(t *testing.T) {
	address := listen(t, func(net.Conn) {}) // it never greets
	_, text, _ := net.SplitHostPort(address)
	port, _ := net.LookupPort("tcp", text)
	send, err := SMTP(SMTPOptions{Host: "127.0.0.1", Port: port, Security: "none", FromEmail: "hello@shop.example"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(100*time.Millisecond, cancel)
	start := time.Now()
	if got, err := send(ctx, anEmail()); err != nil || got != unavailable || time.Since(start) > 5*time.Second {
		t.Errorf("%v %v after %v", got, err, time.Since(start))
	}
}

func TestSESCredentials(t *testing.T) {
	var asked int
	post := func(_ context.Context, request *ask) (*answer, failure) {
		asked++
		if request.header["x-amz-security-token"] != "session" || !strings.Contains(request.header["authorization"], "Credential=AKIA") {
			t.Error("not the credentials of the function")
		}
		return &answer{status: 200, header: http.Header{}}, ""
	}
	made := SESCredentials{AccessKeyID: "AKIA", SecretAccessKey: clikgate.SecretText("made-up"), SessionToken: clikgate.SecretText("session")}
	for name, test := range map[string]struct {
		find func(context.Context) (SESCredentials, error)
		want clikgate.SendOutcome
	}{
		"given":   {func(context.Context) (SESCredentials, error) { return made, nil }, accepted},
		"error":   {func(context.Context) (SESCredentials, error) { return made, errors.New("not now") }, unavailable},
		"panic":   {func(context.Context) (SESCredentials, error) { panic("not now") }, unavailable},
		"nothing": {func(context.Context) (SESCredentials, error) { return SESCredentials{}, nil }, notConfigured},
	} {
		send, err := newSES(SESOptions{Region: "eu-west-1", FromEmail: "hello@shop.example", CredentialsFunc: test.find}, seams{post: post, now: time.Now})
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := send(context.Background(), anEmail()); got != test.want {
			t.Errorf("%s: %v", name, got)
		}
	}
	// Found where the process runs, as the AWS key vault finds them
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIAMADEUP")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "made-up")
	t.Setenv("AWS_SESSION_TOKEN", "session")
	send, err := newSES(SESOptions{Region: "eu-west-1", FromEmail: "hello@shop.example"}, seams{post: post, now: time.Now})
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := send(context.Background(), anEmail()); got != accepted || asked != 2 {
		t.Errorf("from the environment: %v, %d calls", got, asked)
	}
	if _, err := SES(SESOptions{Region: "eu-west-1", FromEmail: "hello@shop.example", Credentials: &made, CredentialsFunc: func(context.Context) (SESCredentials, error) { return made, nil }}); !errors.Is(err, clikgate.ErrConfiguration) {
		t.Errorf("both kinds of credentials: %v", err)
	}
}

type (
	ownToken  string
	ownTokens []ownToken
)

func TestTheContactsGoCanGive(t *testing.T) {
	text := "ab12"
	usable := func(token string) bool { return appleToken.MatchString(token) }
	for name, test := range map[string]struct {
		contact any
		want    int // -1: not a contact
	}{
		"text": {text, 1}, "pointer": {&text, 1}, "own type": {ownToken(text), 1}, "own list": {ownTokens{"ab", "cd", "ab", "x"}, 2}, "pointer to a list": {&[]string{"ab"}, 1}, "array": {[2]string{"ab", "cd"}, 2},
		"any list": {[]any{"ab", 7, nil}, 1}, "nothing": {nil, -1}, "nil pointer": {(*string)(nil), -1}, "number": {7, -1}, "too many": {make([]string, 21), -1}, "empty list": {[]string{}, 0}, "bytes": {[]byte("ab"), 0},
	} {
		tokens, ok := deviceTokens(test.contact, usable)
		if ok != (test.want >= 0) || ok && len(tokens) != test.want {
			t.Errorf("%s: %d, %v", name, len(tokens), ok)
		}
	}
	for _, channel := range []clikgate.SendFunc{
		smsConnector("twilio", nil, nil, nil),
		emailConnector("brevo", sender{}, nil, nil, nil),
		pushConnector("apns", usable, nil, time.Now, nil),
	} {
		for _, contact := range []string{"+2348030000000", "ada@shop.example", "ab12"} {
			// The connector of another channel: an outcome, not a panic
			if got, err := channel(context.Background(), &clikgate.Message{Contact: contact}); err != nil || got != notConfigured && got != noContact {
				t.Errorf("%v %v", got, err)
			}
		}
	}
}

// Many messages at once share one access token and one signed token.
func TestTokensAreSharedByGoroutines(t *testing.T) {
	var signIns, sends atomic.Int64
	bearers := sync.Map{}
	post := func(_ context.Context, request *ask) (*answer, failure) {
		if request.url == googleTokenURL {
			signIns.Add(1)
			time.Sleep(20 * time.Millisecond)
			return &answer{status: 200, body: []byte(`{"access_token":"t","expires_in":3600}`)}, ""
		}
		sends.Add(1)
		bearers.Store(request.header["authorization"], true)
		return &answer{status: 200}, ""
	}
	account := encode(object{"project_id": "shop-1", "client_email": "push@shop-1.iam.example", "private_key": rsaPEM})
	google, err := newFCM(FCMOptions{ServiceAccount: clikgate.SecretText(account)}, seams{post: post, now: time.Now})
	if err != nil {
		t.Fatal(err)
	}
	apple, err := newAPNs(APNsOptions{KeyID: "K", TeamID: "T", Topic: "com.shop.app", P8: clikgate.SecretText(p256PEM)}, seams{post: post, now: time.Now})
	if err != nil {
		t.Fatal(err)
	}
	var wait sync.WaitGroup
	for i := 0; i < 20; i++ {
		for _, send := range []clikgate.SendFunc{google, apple} {
			wait.Add(1)
			go func() {
				defer wait.Done()
				if got, err := send(context.Background(), &clikgate.Message{Contact: "ab12", Push: &clikgate.PushContent{Title: "Hi"}}); err != nil || got != accepted {
					t.Errorf("%v %v", got, err)
				}
			}()
		}
	}
	wait.Wait()
	signed := 0
	bearers.Range(func(key, _ any) bool {
		if key != "" {
			signed++
		}
		return true
	})
	if signIns.Load() != 1 || sends.Load() != 40 || signed != 1 {
		t.Errorf("%d sign-ins, %d sends, %d signed tokens", signIns.Load(), sends.Load(), signed)
	}
}

func TestADeadTokenIsNotPrinted(t *testing.T) {
	gone := InvalidToken{Token: "tok:1", CustomerID: "user_8841"}
	data, _ := json.Marshal(gone)
	for _, text := range []string{gone.String(), gone.GoString(), string(data), gone.LogValue().String()} {
		if text == "" || strings.Contains(text, "tok:1") || strings.Contains(text, "user_8841") {
			t.Error(text)
		}
	}
}

type lines struct {
	mu   sync.Mutex
	text strings.Builder
}

func (l *lines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = collected.Write(p)
	return l.text.Write(p)
}

// A connector's answer is one line of the client's log: its status and code, nobody's data.
func TestTheNoteInTheLogOfAClient(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"srq_1","status":"started"}`)
	}))
	defer api.Close()
	log := &lines{}
	client, err := clikgate.New(clikgate.WithAPIKey("cg_test_connectors0000000000"), clikgate.WithBaseURL(api.URL), clikgate.WithLogger(slog.New(slog.NewTextHandler(log, &slog.HandlerOptions{Level: slog.LevelDebug}))))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close(context.Background())
	send, err := newTwilio(TwilioOptions{AccountSID: "AC1", AuthToken: clikgate.SecretText("made-up"), Sender: "Shop"}, seams{now: time.Now, post: func(context.Context, *ask) (*answer, failure) {
		return &answer{status: 400, body: []byte(`{"code":21610,"message":"blocked +2348030000000"}`)}, ""
	}})
	if err != nil {
		t.Fatal(err)
	}
	client.Messages.OnContact(func(context.Context, clikgate.ContactRequest) (any, error) { return "+2348030000000", nil })
	if err := client.Messages.OnSend(clikgate.ChannelSMS, send); err != nil {
		t.Fatal(err)
	}
	event := func(id string) *clikgate.WebhookEvent {
		var e clikgate.WebhookEvent
		if err := json.Unmarshal([]byte(`{"type":"send_request.created","data":{"object":{"id":"`+id+`","protocol":1,"livemode":false,"channel":"sms","customer_id":"user_8841","expires_at":"2099-01-01T00:00:00Z","variable_style":"{{ }}","variables":[],"sms":{"text":"Hi Ada"},"lease_id":"lease_1"}}}`), &e); err != nil {
			t.Fatal(err)
		}
		return &e
	}
	if answer := client.Messages.HandleEvent(context.Background(), event("srq_1")); !strings.Contains(string(answer.Body), `"code":"opted_out"`) {
		t.Errorf("%s", answer.Body)
	}
	// An application around the connector that decides for itself: the note isn't about its outcome
	if err := client.Messages.OnSend(clikgate.ChannelSMS, func(ctx context.Context, m *clikgate.Message) (clikgate.SendOutcome, error) {
		_, _ = send(ctx, m)
		return clikgate.OutcomeFailed(clikgate.OutcomeProviderRejected), nil
	}); err != nil {
		t.Fatal(err)
	}
	client.Messages.HandleEvent(context.Background(), event("srq_2"))
	log.mu.Lock()
	defer log.mu.Unlock()
	if text := log.text.String(); strings.Count(text, "messages_provider_answer") != 1 || !strings.Contains(text, "srq_1 is skipped, opted_out (twilio: 400 21610)") {
		t.Errorf("the log: %s", text)
	}
}

// net/http writes a request again by itself when a connection it had kept is lost. A message's call never is, not even
// one with a header that says it may be.
func TestALostCallOnAKeptConnectionIsNotWrittenAgain(t *testing.T) {
	server, kept := trusting(t, nil)
	var streams atomic.Int64
	url := frames(t, server.TLS.Certificates[0], &streams, func(conn net.Conn, stream uint32) {
		if stream == 1 {
			_ = frame(conn, 1, 5, stream, []byte{0x88}) // HEADERS, the whole answer: ":status: 200"
			return
		}
		_ = conn.Close()
	})
	if got, why := kept.post(context.Background(), asking(url, 5*time.Second)); why != "" || got.status != 200 {
		t.Fatalf("%v %s", got, why)
	}
	failsAs(t, kept.post, asking(url, 5*time.Second), lost)
	time.Sleep(50 * time.Millisecond)
	if n := streams.Load(); n != 2 {
		t.Errorf("2 calls were written %d times", n)
	}
}

// An application can give a connector a message of its own making: no ID ends a line of the email.
func TestAnEmailIsASCII(t *testing.T) {
	l := &letter{id: "srq_1>\r\nBcc: eve@shop.example\u010a", to: "ada@shop.example", fromName: "Ọ\u010d\u010a", subject: "\u010d\u010a", text: "é\u010a", html: "\u010a",
		headers: map[string]string{"X-Campaign": "\u010d\u010ax\r\ny", "X-Long": strings.Repeat("ж", 500)}}
	var server string
	for _, line := range strings.Split(mimeText(l, sender{email: "hello@shop.example"}, notID.ReplaceAllLiteralString(l.id, "")+"@shop.example", time.Unix(0, 0)), "\r\n") {
		for _, c := range []byte(line) {
			if c < ' ' || c > '~' {
				t.Fatalf("%q", line)
			}
		}
		if strings.HasPrefix(strings.ToLower(line), "bcc") || len(line) > 998 {
			t.Errorf("%q", line)
		}
		server += line
	}
	if !strings.Contains(server, "Message-ID: <srq_1Bccevesho") {
		t.Error("no ID")
	}
}
