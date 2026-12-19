package main

import (
	"bufio"
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/clikgate/clikgate-go"
)

// mailServer answers one connection: each command's answer by its first word, "" drops the connection.
func mailServer(conn net.Conn, answers map[string]string, got *strings.Builder) {
	defer conn.Close()
	say := func(word, otherwise string) bool {
		answer, special := answers[word]
		if !special {
			answer = otherwise
		}
		if answer == "" {
			return false
		}
		_, err := conn.Write([]byte(answer + "\r\n"))
		return err == nil
	}
	if !say("GREETING", "220 ready") {
		return
	}
	lines := bufio.NewReader(conn)
	for {
		line, err := lines.ReadString('\n')
		if err != nil {
			return
		}
		word := strings.ToUpper(strings.Fields(line + " x")[0])
		otherwise := map[string]string{"EHLO": "250-mail\r\n250 AUTH PLAIN", "AUTH": "235 ok", "DATA": "354 go on", "QUIT": "221 bye"}[word]
		if otherwise == "" {
			otherwise = "250 ok"
		}
		if !say(word, otherwise) {
			return
		}
		if word != "DATA" || answers["DATA"] != "" {
			continue
		}
		for line, err = lines.ReadString('\n'); err == nil && line != ".\r\n"; line, err = lines.ReadString('\n') {
			got.WriteString(line)
		}
		if err != nil || !say("TAKEN", "250 taken") {
			return
		}
	}
}

func TestSend(t *testing.T) {
	message := &clikgate.Message{ID: "srq_1", Contact: "ada@shop.example", Email: &clikgate.EmailContent{Subject: "Héllo", FromName: "Shöp", HTML: "<p>Hi\n.\nAda</p>", Text: "Hi Ada",
		Headers: map[string]string{"List-Unsubscribe": "<https://shop.example/stop?" + strings.Repeat("a", 300) + ">"}}}
	retry, rejected := clikgate.OutcomeRetry("provider_unavailable", 0), clikgate.OutcomeFailed("provider_rejected")
	for name, test := range map[string]struct {
		answers map[string]string
		want    clikgate.SendOutcome
		failed  bool
	}{
		"taken":                            {nil, clikgate.OutcomeAccepted(), false},
		"no greeting":                      {map[string]string{"GREETING": ""}, retry, false},
		"a wrong password":                 {map[string]string{"AUTH": "535 no"}, clikgate.OutcomeFailed("not_configured"), false},
		"no such person":                   {map[string]string{"RCPT": "550 no"}, rejected, false},
		"later, please":                    {map[string]string{"RCPT": "451 later"}, retry, false},
		"refused at the end":               {map[string]string{"TAKEN": "554 spam"}, rejected, false},
		"lost after it was handed over":    {map[string]string{"TAKEN": ""}, clikgate.SendOutcome{}, true},
		"lost in the middle":               {map[string]string{"MAIL": ""}, clikgate.SendOutcome{}, true},
		"taken, then a goodbye that fails": {map[string]string{"QUIT": ""}, clikgate.OutcomeAccepted(), false},
	} {
		var got strings.Builder
		done := make(chan struct{})
		m := mailer{host: "localhost", user: "u", password: "p", from: "hello@shop.example", dial: func(context.Context, string) (net.Conn, error) {
			here, there := net.Pipe()
			go func() { defer close(done); mailServer(there, test.answers, &got) }()
			return here, nil
		}}
		outcome, err := m.send(context.Background(), message)
		<-done
		if outcome != test.want || (err != nil) != test.failed {
			t.Errorf("%s: %+v %v", name, outcome, err)
		}
		if name == "taken" {
			for _, want := range []string{"Subject: =?utf-8?q?H=C3=A9llo?=\r\n", "To: <ada@shop.example>\r\n", "List-Unsubscribe: " + message.Email.Headers["List-Unsubscribe"] + "\r\n", "Message-ID: <srq_1@shop.example>\r\n", "text/plain", "text/html"} {
				if !strings.Contains(got.String(), want) {
					t.Errorf("the email has no %q", want)
				}
			}
		}
	}
	m := mailer{dial: func(context.Context, string) (net.Conn, error) { return nil, errors.New("no such host") }}
	if outcome, err := m.send(context.Background(), message); outcome != retry || err != nil {
		t.Errorf("no connection: %+v %v", outcome, err)
	}
	message.Contact = "ada@shop.example\r\nBcc: everyone@shop.example"
	if outcome, _ := m.send(context.Background(), message); outcome.Status != clikgate.OutcomeStatusSkipped {
		t.Errorf("an address with a line break: %+v", outcome)
	}
}

func TestTheUnsubscribePage(t *testing.T) {
	l := links{site: "https://shop.example", secret: "s"}
	stopped := ""
	page := l.page(func(_ context.Context, customerID string) error {
		if customerID == "user_down" {
			return errors.New("down")
		}
		stopped = customerID
		return nil
	})
	ask := func(method, address string) int {
		w := httptest.NewRecorder()
		page.ServeHTTP(w, httptest.NewRequest(method, address, nil))
		return w.Code
	}
	if ask(http.MethodGet, l.stop("user_8841")) != 200 || stopped != "" {
		t.Error("opening the page stops the emails")
	}
	if ask(http.MethodPost, l.stop("user_1")+"0") != 404 || ask(http.MethodPost, l.site+"/stop?u=&s="+l.seal("")) != 404 || stopped != "" {
		t.Error("a wrong seal is taken")
	}
	if ask(http.MethodPost, l.stop("user_8841")) != 200 || stopped != "user_8841" {
		t.Error("the button does nothing")
	}
	if ask(http.MethodPost, l.stop("user_down")) != 503 {
		t.Error("an opt-out that failed isn't said")
	}
}
