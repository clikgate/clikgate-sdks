package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"time"

	"github.com/clikgate/clikgate-go"
)

// mailer is your mail server.
type mailer struct {
	host, user, password string
	from                 string // your own address: Clikgate sends a name for it at most
	// dial opens the connection (dialTLS; a test has its own).
	dial func(ctx context.Context, host string) (net.Conn, error)
}

// dialTLS connects to port 465, with TLS from the first byte.
func dialTLS(ctx context.Context, host string) (net.Conn, error) {
	dialer := &tls.Dialer{NetDialer: &net.Dialer{Timeout: 10 * time.Second}, Config: &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}}
	return dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, "465"))
}

// send is the send function of emails.
func (m mailer) send(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
	contact, _ := message.Contact.(string)
	to, err := mail.ParseAddress(contact)
	if err != nil {
		return clikgate.OutcomeSkipped(clikgate.OutcomeNoContact), nil
	}
	data, err := m.write(message, to.Address)
	if err != nil {
		return clikgate.SendOutcome{}, err
	}

	conn, err := m.dial(ctx, m.host)
	if err != nil {
		// Certain that nothing was sent: there is no connection
		return clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, 0), nil
	}
	defer conn.Close()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	client, err := smtp.NewClient(conn, m.host)
	if err != nil {
		// Nor without the server's greeting
		return clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, 0), nil
	}
	if err := client.Auth(smtp.PlainAuth("", m.user, m.password, m.host)); err != nil {
		var refused *textproto.Error
		if errors.As(err, &refused) && refused.Code < 500 {
			return clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, 0), nil
		}
		return clikgate.OutcomeFailed(clikgate.OutcomeNotConfigured), nil
	}
	if err := deliver(client, m.from, to.Address, data); err != nil {
		var refused *textproto.Error
		if !errors.As(err, &refused) {
			// The connection was lost: the email may have been taken. An error is "failed", and never sent twice
			return clikgate.SendOutcome{}, err
		}
		// The mail server's own answer says that it didn't take the email
		if refused.Code < 500 {
			return clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, 0), nil
		}
		return clikgate.OutcomeFailed(clikgate.OutcomeProviderRejected), nil
	}
	_ = client.Quit() // the email was taken: a goodbye that fails changes nothing
	return clikgate.OutcomeAccepted(), nil
}

// deliver hands the email over. nil means that the mail server said it took it.
func deliver(client *smtp.Client, from, to string, data []byte) error {
	if err := client.Mail(from); err != nil {
		return err
	}
	if err := client.Rcpt(to); err != nil {
		return err
	}
	body, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := body.Write(data); err != nil {
		return err
	}
	return body.Close()
}

// write makes the email's text: its headers, and the HTML and text parts.
func (m mailer) write(message *clikgate.Message, to string) ([]byte, error) {
	email := message.Email
	var out bytes.Buffer
	parts := multipart.NewWriter(&out)
	header := func(name, value string) { out.WriteString(name + ": " + value + "\r\n") }
	name := email.FromName
	if name == "" {
		name = "Shop"
	}
	header("From", (&mail.Address{Name: name, Address: m.from}).String())
	header("To", (&mail.Address{Address: to}).String())
	header("Subject", mime.QEncoding.Encode("utf-8", email.Subject)) // a subject is one line: no header can hide in it
	header("Date", time.Now().Format(time.RFC1123Z))
	header("Message-ID", "<"+message.ID+"@shop.example>")
	for name, value := range email.Headers { // List-Unsubscribe, on one line: mail programs can't read it folded
		header(name, value)
	}
	header("MIME-Version", "1.0")
	header("Content-Type", `multipart/alternative; boundary="`+parts.Boundary()+`"`)
	out.WriteString("\r\n")
	for _, part := range []struct{ kind, content string }{{"text/plain", email.Text}, {"text/html", email.HTML}} {
		if part.content == "" {
			continue
		}
		to, err := parts.CreatePart(textproto.MIMEHeader{"Content-Type": {part.kind + "; charset=utf-8"}, "Content-Transfer-Encoding": {"quoted-printable"}})
		if err != nil {
			return nil, err
		}
		encoded := quotedprintable.NewWriter(to)
		if _, err := encoded.Write([]byte(part.content)); err != nil {
			return nil, err
		}
		if err := encoded.Close(); err != nil {
			return nil, err
		}
	}
	if err := parts.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
