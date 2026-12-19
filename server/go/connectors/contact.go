package connectors

// Who gets the message. A contact that can't be used is never put right by guessing, and never shown.

import (
	"reflect"
	"regexp"
	"strings"
)

// maxTokens is how many devices of one person get a message.
const maxTokens = 20

var (
	localPart   = regexp.MustCompile(`^[!#-'*+\-./0-9=?A-Z^-~]{1,64}$`)
	domainPart  = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$`)
	phonePart   = regexp.MustCompile(`^[1-9][0-9]{7,14}$`)
	inAPhone    = strings.NewReplacer(" ", "", "-", "", ".", "", "(", "", ")", "")
	appleToken  = regexp.MustCompile(`^(?:[0-9A-Fa-f]{2}){1,100}$`)
	googleToken = regexp.MustCompile(`^[!-~]+$`)
)

// textOf is a contact as a text: a string, a type made from one, or a pointer to one. false for anything else.
func textOf(contact any) (string, bool) {
	value := reflect.ValueOf(contact)
	if value.Kind() == reflect.Pointer || value.Kind() == reflect.Interface {
		value = value.Elem()
	}
	if value.Kind() != reflect.String {
		return "", false
	}
	return value.String(), true
}

// emailAddress is one plain address: nothing in it can end a header or an SMTP command. false when it isn't one.
func emailAddress(value string) (string, bool) {
	address := strings.TrimSpace(value)
	local, domain, _ := strings.Cut(address, "@")
	return address, len(address) <= 254 && localPart.MatchString(local) && domainPart.MatchString(domain)
}

// phoneDigits are the digits of a number with its country code. false when it isn't one.
func phoneDigits(value string) (string, bool) {
	digits := inAPhone.Replace(value)
	if bare, ok := strings.CutPrefix(digits, "+"); ok {
		digits = bare
	} else {
		digits = strings.TrimPrefix(digits, "00")
	}
	return digits, phonePart.MatchString(digits)
}

// deviceTokens are the tokens that can be used, each once. false when the contact isn't a token or a list of up to 20.
func deviceTokens(contact any, usable func(token string) bool) ([]string, bool) {
	given := []any{contact}
	if _, isText := textOf(contact); !isText {
		list := reflect.ValueOf(contact)
		if list.Kind() == reflect.Pointer {
			list = list.Elem()
		}
		if list.Kind() != reflect.Slice && list.Kind() != reflect.Array || list.Len() > maxTokens {
			return nil, false
		}
		given = nil
		for i := 0; i < list.Len(); i++ {
			given = append(given, list.Index(i).Interface())
		}
	}
	var tokens []string
	seen := map[string]bool{}
	for _, item := range given {
		if token, ok := textOf(item); ok && usable(token) && !seen[token] {
			seen[token] = true
			tokens = append(tokens, token)
		}
	}
	return tokens, true
}
