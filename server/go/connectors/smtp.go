package connectors

// Email over SMTP: one connection for one email. Until the first byte of the email is written, nothing can have been
// sent. The conversation is written out here, and not left to net/smtp, so that each step's answer and each lost
// connection can be told apart.

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/secret"
)

// SMTPOptions are the options of SMTP.
type SMTPOptions struct {
	// Host is your mail server. Required.
	Host string
	// Port is 465 with Security "tls", 587 with "starttls" and 25 with "none" when it is 0.
	Port int
	// Security is "starttls" (the default), "tls" from the first byte, or "none" for a server on this machine or in your
	// own network.
	Security string
	// Username and Password sign in, when your server asks for it: both or neither. They are never sent unprotected,
	// except to this machine.
	Username string
	Password clikgate.Secret
	// FromEmail is the address your emails come from. Required.
	FromEmail string
	// FromName is the name next to it, unless your team wrote one in the message.
	FromName string
	// ReplyTo is where answers go.
	ReplyTo string
	// Timeout is the longest each step may take: 10 seconds, at most 15.
	Timeout time.Duration
}

// maxReply is the most of one answer, and maxReplyLine the longest line of it, in bytes.
const (
	maxReply     = 65_536
	maxReplyLine = 8_192
)

var (
	smtpHost  = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,253}$`)
	ownHost   = regexp.MustCompile(`^[A-Za-z0-9.-]+$`)
	smtpPorts = map[string]int{"tls": 465, "starttls": 587, "none": 25}
	replyLine = regexp.MustCompile(`^([2-5][0-9]{2})(?:([ -])(.*))?$`)
	authWays  = regexp.MustCompile(`^[Aa][Uu][Tt][Hh][ =]`)
	lineStart = strings.NewReplacer("\r\n.", "\r\n..")
)

// SMTP sends email through any mail server.
//
//	send, err := connectors.SMTP(connectors.SMTPOptions{Host: "mail.shop.example", Username: "hello", Password: clikgate.SecretText(password), FromEmail: "hello@shop.example"})
func SMTP(options SMTPOptions) (clikgate.SendFunc, error) { return newSMTP(options, time.Now, nil) }

// newSMTP makes the connector; trust is for a test's own server.
func newSMTP(options SMTPOptions, now func() time.Time, trust *tls.Config) (clikgate.SendFunc, error) {
	s := &settings{connector: "SMTP"}
	m := &mailServer{host: s.text("host", options.Host, smtpHost), security: s.oneOf("security", options.Security, "starttls", "tls", "none")}
	port := options.Port
	if port == 0 {
		port = smtpPorts[m.security]
	}
	if port < 1 || port > 65_535 {
		s.refuse("port", "port must be a whole number from 1 to 65535.")
	}
	m.port = strconv.Itoa(port)
	m.username = s.optional("username", options.Username, nil)
	m.password = s.optional("password", secret.Reveal(options.Password), nil)
	m.from = s.sender(options.FromEmail, options.FromName, options.ReplyTo)
	m.timeout = s.timeout(options.Timeout)
	switch {
	case m.username != "" && m.password == "":
		s.refuse("password", "password is missing.")
	case m.username == "" && m.password != "":
		s.refuse("username", "username is missing.")
	case m.username != "" && m.security == "none" && m.host != "localhost" && m.host != "127.0.0.1" && m.host != "::1":
		s.refuse("security", `a password never goes over the network unprotected: use security "starttls" or "tls".`)
	}
	if s.err != nil {
		return nil, s.err
	}
	m.tls = trust.Clone()
	if m.tls == nil {
		m.tls = &tls.Config{MinVersion: tls.VersionTLS12}
	}
	m.tls.ServerName = m.host
	m.me = "localhost"
	if name, err := os.Hostname(); err == nil && ownHost.MatchString(name) {
		m.me = name
	}
	_, domain, _ := strings.Cut(m.from.email, "@")
	return func(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
		l, stopped := letterOf(message, m.from)
		if stopped != nil {
			return stopped.tell(ctx, "smtp")
		}
		if l.template != "" {
			return noted(notConfigured, "template", nil).tell(ctx, "smtp")
		}
		return m.send(ctx, l.to, mimeText(l, m.from, notID.ReplaceAllLiteralString(l.id, "")+"@"+domain, now())).tell(ctx, "smtp")
	}, nil
}

type mailServer struct {
	host, port, security, username, password, me string
	from                                         sender
	timeout                                      time.Duration
	tls                                          *tls.Config
}

// reply is an answer of the mail server.
type reply struct {
	code  int
	lines []string
}

func (r reply) good() bool { return r.code >= 200 && r.code < 300 }

// conversation is one connection to a mail server. Each wait has the same time limit.
type conversation struct {
	ctx     context.Context
	conn    net.Conn
	reader  *bufio.Reader
	timeout time.Duration
	// stopped is why it can't go on: a result.
	stopped *result
	// written: from here on the server may have the email, whatever happens.
	written bool
}

// limit gives the next step its time.
func (c *conversation) limit() {
	until := time.Now().Add(c.timeout)
	if end, ok := c.ctx.Deadline(); ok && end.Before(until) {
		until = end
	}
	_ = c.conn.SetDeadline(until)
	if c.ctx.Err() != nil {
		// Also when it ended just before the line above, which then undid what the end had set
		_ = c.conn.SetDeadline(time.Unix(1, 0))
	}
}

// broken ends the conversation for a connection that was lost or is silent.
func (c *conversation) broken(err error) {
	if c.stopped != nil {
		return
	}
	why, outcome := lost, unavailable
	if errors.Is(err, os.ErrDeadlineExceeded) {
		why = timedOut
	}
	if c.written {
		outcome = internalError
	}
	c.stop(outcome, string(why), nil)
}

func (c *conversation) stop(outcome clikgate.SendOutcome, status string, code any) {
	if c.stopped == nil {
		r := noted(outcome, status, code)
		c.stopped = &r
	}
}

// hear reads the server's next answer.
func (c *conversation) hear() reply {
	var r reply
	for size := 0; ; {
		// A line that is longer than the reader is an error too
		line, err := c.reader.ReadSlice('\n')
		text := string(line)
		size += len(text)
		if err == nil && size > maxReply {
			err = io.ErrUnexpectedEOF
		}
		if err != nil {
			c.broken(err)
			return reply{}
		}
		match := replyLine.FindStringSubmatch(strings.TrimSuffix(strings.TrimSuffix(text, "\n"), "\r"))
		if match == nil {
			c.broken(io.ErrUnexpectedEOF)
			return reply{}
		}
		r.code, _ = strconv.Atoi(match[1])
		r.lines = append(r.lines, match[3])
		if match[2] != "-" {
			return r
		}
	}
}

// expect is one step: say the line ("" says nothing), and hear an answer that ok takes. false ends the conversation.
func (c *conversation) expect(step, line string, ok func(reply) bool) (reply, bool) {
	if c.stopped != nil {
		return reply{}, false
	}
	c.limit()
	if line != "" {
		// What came before it was asked for is an answer to nothing
		_, _ = c.reader.Discard(c.reader.Buffered())
		if _, err := io.WriteString(c.conn, line+"\r\n"); err != nil {
			c.broken(err)
			return reply{}, false
		}
	}
	r := c.hear()
	if c.stopped != nil {
		return reply{}, false
	}
	if ok(r) {
		return r, true
	}
	code := strconv.Itoa(r.code)
	switch {
	case r.code == 530 || r.code == 535 || step == "auth" && r.code >= 500:
		c.stop(notConfigured, code, step)
	case r.code >= 400 && r.code < 500:
		c.stop(unavailable, code, step)
	default:
		// An answer out of turn (a 250 where 354 was due) is no better than a refusal
		c.stop(rejected, code, step)
	}
	return r, false
}

func (m *mailServer) send(ctx context.Context, to, email string) result {
	dialing, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(dialing, "tcp", net.JoinHostPort(m.host, m.port))
	if err != nil {
		return noted(unavailable, string(notConnected), nil)
	}
	c := &conversation{ctx: ctx, conn: conn, timeout: m.timeout}
	// A context that ends stops the wait it finds
	defer context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Unix(1, 0)) })()
	if m.security == "tls" && !m.secure(c) {
		_ = conn.Close()
		return *c.stopped
	}
	if c.reader == nil {
		c.reader = bufio.NewReaderSize(conn, maxReplyLine)
	}
	m.deliver(c, to, email)
	// Said goodbye to, but not waited for: the message's outcome is known
	go func() {
		defer c.conn.Close()
		_ = c.conn.SetDeadline(time.Now().Add(time.Second))
		if _, err := io.WriteString(c.conn, "QUIT\r\n"); err == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(c.conn, maxReply))
		}
	}()
	return *c.stopped
}

// secure puts TLS on the connection, with the certificate checked. Nothing that was said before counts after it.
func (m *mailServer) secure(c *conversation) bool {
	ctx, cancel := context.WithTimeout(c.ctx, m.timeout)
	defer cancel()
	_ = c.conn.SetDeadline(time.Now().Add(m.timeout))
	protected := tls.Client(c.conn, m.tls)
	if protected.HandshakeContext(ctx) != nil {
		c.stop(unavailable, string(notConnected), nil)
		return false
	}
	c.conn, c.reader = protected, bufio.NewReaderSize(protected, maxReplyLine)
	return true
}

// deliver has the whole conversation; its end is in c.stopped.
func (m *mailServer) deliver(c *conversation, to, email string) {
	if _, ok := c.expect("greeting", "", reply.good); !ok {
		return
	}
	hello, ok := c.expect("ehlo", "EHLO "+m.me, reply.good)
	if !ok {
		return
	}
	if m.security == "starttls" {
		if !hello.offers("STARTTLS") {
			c.stop(notConfigured, "starttls_missing", nil)
			return
		}
		if _, ok := c.expect("starttls", "STARTTLS", reply.good); !ok || !m.secure(c) {
			return
		}
		if hello, ok = c.expect("ehlo", "EHLO "+m.me, reply.good); !ok {
			return
		}
	}
	if m.username != "" && !m.signIn(c, hello) {
		return
	}
	for _, step := range [][2]string{{"mail", "MAIL FROM:<" + m.from.email + ">"}, {"rcpt", "RCPT TO:<" + to + ">"}} {
		if _, ok := c.expect(step[0], step[1], reply.good); !ok {
			return
		}
	}
	if _, ok := c.expect("data", "DATA", func(r reply) bool { return r.code == 354 }); !ok {
		return
	}
	c.written = true
	// A line that begins with a dot gets another one: a dot alone ends the email
	if taken, ok := c.expect("body", strings.TrimPrefix(lineStart.Replace("\r\n"+email), "\r\n")+".", reply.good); ok {
		c.stop(accepted, strconv.Itoa(taken.code), nil)
	}
}

func (r reply) offers(what string) bool {
	for _, line := range r.lines {
		if strings.EqualFold(strings.TrimSpace(line), what) {
			return true
		}
	}
	return false
}

// signIn signs in with PLAIN, else LOGIN.
func (m *mailServer) signIn(c *conversation, hello reply) bool {
	ways := map[string]bool{}
	for _, line := range hello.lines {
		if authWays.MatchString(line) {
			for _, way := range strings.FieldsFunc(line[5:], func(r rune) bool { return r == ' ' || r == '=' }) {
				ways[strings.ToUpper(way)] = true
			}
		}
	}
	encoded := func(text string) string { return base64.StdEncoding.EncodeToString([]byte(text)) }
	more := func(r reply) bool { return r.code == 334 }
	switch {
	case ways["PLAIN"]:
		_, ok := c.expect("auth", "AUTH PLAIN "+encoded("\x00"+m.username+"\x00"+m.password), reply.good)
		return ok
	case ways["LOGIN"]:
		if _, ok := c.expect("auth", "AUTH LOGIN", more); !ok {
			return false
		}
		if _, ok := c.expect("auth", encoded(m.username), more); !ok {
			return false
		}
		_, ok := c.expect("auth", encoded(m.password), reply.good)
		return ok
	}
	c.stop(notConfigured, "auth_missing", nil)
	return false
}
