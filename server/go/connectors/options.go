package connectors

// Reading a connector's options: everything that can be wrong is said when the connector is made, by the option's name
// and never with its value.

import (
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/secret"
)

const (
	defaultTimeout = 10 * time.Second
	maxTimeout     = 15 * time.Second
)

// settings reads the options of one connector. The first thing that is wrong stays in err.
type settings struct {
	connector string
	err       error
}

// refuse says what is wrong with an option.
func (s *settings) refuse(param, message string) {
	if s.err == nil {
		s.err = &clikgate.Error{Kind: clikgate.KindConfiguration, Code: "invalid_option", Param: param, Message: "connectors." + s.connector + ": " + message}
	}
}

// optional is a text that can be left out. A nil pattern takes every text without control characters.
func (s *settings) optional(param, value string, pattern *regexp.Regexp) string {
	switch {
	case value == "":
	case strings.TrimSpace(value) == "" || strings.ContainsFunc(value, func(r rune) bool { return r < 0x20 || r == 0x7f }):
		s.refuse(param, param+" must be a text that isn't empty.")
	case pattern != nil && !pattern.MatchString(value):
		s.refuse(param, param+" doesn't look right.")
	}
	return value
}

// text is a text that must be there.
func (s *settings) text(param, value string, pattern *regexp.Regexp) string {
	if value == "" {
		s.refuse(param, param+" is missing.")
	}
	return s.optional(param, value, pattern)
}

// secret is a credential that must be there.
func (s *settings) secret(param string, value clikgate.Secret) string {
	return s.text(param, secret.Reveal(value), nil)
}

// oneOf is one of the values; the first one when it is left out.
func (s *settings) oneOf(param, value string, values ...string) string {
	if value == "" {
		return values[0]
	}
	for _, item := range values {
		if value == item {
			return value
		}
	}
	s.refuse(param, param+` must be "`+strings.Join(values, `" or "`)+`".`)
	return values[0]
}

func (s *settings) timeout(value time.Duration) time.Duration {
	if value == 0 {
		return defaultTimeout
	}
	if value < 0 || value > maxTimeout {
		s.refuse("timeout", "timeout must be more than 0 and at most 15 seconds.")
	}
	return value
}

var hasScheme = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9+.-]*://`)

// baseURL is the address of an account's own API: https, a host, and nothing else. Plain http is for this machine only.
func (s *settings) baseURL(param, value string) string {
	value = s.text(param, value, nil)
	if s.err != nil {
		return ""
	}
	if !hasScheme.MatchString(value) {
		value = "https://" + value
	}
	address, err := url.Parse(value)
	if err == nil {
		scheme, host := strings.ToLower(address.Scheme), strings.ToLower(address.Host)
		local := address.Hostname() == "localhost" || address.Hostname() == "127.0.0.1" || address.Hostname() == "::1"
		if address.Hostname() != "" && (scheme == "https" || scheme == "http" && local) && address.User == nil && (address.Path == "" || address.Path == "/") && address.RawQuery == "" && !address.ForceQuery && !strings.Contains(value, "#") {
			return scheme + "://" + host
		}
	}
	s.refuse(param, param+" must be an https address with a host and nothing after it.")
	return ""
}

// sender is who an email comes from.
type sender struct{ email, name, replyTo string }

func (s *settings) sender(fromEmail, fromName, replyTo string) sender {
	address := func(param, value string) string {
		if value == "" {
			return ""
		}
		found, ok := emailAddress(value)
		if !ok {
			s.refuse(param, param+" must be one email address, without a name.")
		}
		return found
	}
	return sender{email: address("from_email", s.text("from_email", fromEmail, nil)), name: s.optional("from_name", fromName, nil), replyTo: address("reply_to", s.optional("reply_to", replyTo, nil))}
}
