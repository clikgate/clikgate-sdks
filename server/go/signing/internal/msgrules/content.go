// Package msgrules looks at the content of a message the business's own server sends, before its variables are filled
// (server SPEC 40.9): with message signing on, a message that asks for a secret or leads to a web address that isn't
// the organisation's isn't sent, whoever wrote it. The rules and their settings are the signer's own.
package msgrules

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/clikgate/clikgate-go/internal/sendmsg"
	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// What Refused answers.
const (
	ContentRefused = "content_refused"
	LinkNotAllowed = "link_not_allowed"
)

// What stands for a variable while the content is read: a text variable's number between two of the first mark, or the
// second one for a link variable. Both are controls that the content itself is rid of first.
const (
	textMark = "\x01"
	linkMark = "\x02"
)

// Letters of either case are spelled out or lowered by hand: (?i) also takes letters that aren't ASCII.
var (
	dropMarks  = strings.NewReplacer(textMark, "", linkMark, "")
	markedText = regexp.MustCompile("\x01([0-9]+)\x01")
	address    = regexp.MustCompile(`^https://([a-z0-9.-]+)(?:[/?#][^\x00-\x20\x7f\\]*)?$`)
	// inAddress is a run without spaces after "://"
	inAddress = regexp.MustCompile(`://[^ \t\r\n\x{a0}\x{2028}\x{2029}]*`)
	afterHost = regexp.MustCompile(`(?s)^(?:[/?#].*|[.,;:!?)\]}'"»”’]*)$`)
	found     = regexp.MustCompile(`(?s)^(?:(.*?)://)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(.*)$`)
)

// everyAddress allows nothing: every web address of a text is found, and judged here.
var everyAddress = textrules.NewContactAllowances(nil, nil)

// Refused is content_refused, link_not_allowed, or "" when the rules have nothing against the content.
//
//	code := Refused(signer.Rules(), request.Content())
func Refused(rules *engine.Rules, content *sendmsg.Content) string {
	index := map[string]int{}
	for i, item := range content.Variables {
		index[item.Name] = i
	}
	marked := func(text string) string {
		return sendmsg.Replace(dropMarks.Replace(text), content.Style, func(name string) (string, bool) {
			i, known := index[name]
			if known && content.Variables[i].Kind == sendmsg.KindLink {
				return linkMark, true
			}
			return textMark + strconv.Itoa(i) + textMark, known
		})
	}

	var texts, hrefs []string
	for _, text := range content.Texts {
		if text != "" {
			texts = append(texts, marked(text))
		}
	}
	if content.HTML != "" {
		more, links := sendmsg.ReadHTML(marked(content.HTML))
		texts = append(texts, more...)
		hrefs = links
	}
	if start := sigcore.ASCIILower(content.DeepLink); strings.HasPrefix(start, "http:") || strings.HasPrefix(start, "https:") {
		hrefs = append(hrefs, marked(content.DeepLink))
	}

	badLink := false
	for _, href := range hrefs {
		badLink = badLink || !hrefAllowed(rules, href)
	}
	var readings []string
	seen := map[string]bool{}
	add := func(reading string) {
		if !seen[reading] {
			seen[reading] = true
			readings = append(readings, reading)
		}
	}
	for _, text := range texts {
		for _, run := range inAddress.FindAllString(text, -1) {
			badLink = badLink || strings.Contains(run, textMark) || strings.Contains(run, linkMark)
		}
		text = strings.ReplaceAll(text, linkMark, " ")
		add(markedText.ReplaceAllLiteralString(text, " "))
		if strings.Contains(text, textMark) {
			add(markedText.ReplaceAllStringFunc(text, func(mark string) string {
				i, _ := strconv.Atoi(strings.Trim(mark, textMark))
				if shown, ok := content.Variables[i].Shown(); ok {
					return shown
				}
				return " "
			}))
		}
	}
	for _, reading := range readings {
		text := textrules.PrepareText(reading)
		if text.Direction == textrules.DirectionRefused || len(textrules.SecretRequests(text, rules.Text.Requests, rules.Text.Words)) > 0 ||
			len(textrules.BlockedWords(text, rules.Text.Words)) > 0 {
			return ContentRefused
		}
		// An address changes nothing any more once one is bad; the other texts still can hold worse
		if !badLink {
			badLink = badHost(rules, text) || hasLookAlikeHost(reading)
		}
	}
	if badLink {
		return LinkNotAllowed
	}
	return ""
}

func hostAllowed(rules *engine.Rules, host string) bool {
	if textrules.DomainAllowed(host, rules.Web.Domains) || textrules.IsClikgateLinkHost(host) {
		return true
	}
	for _, item := range rules.Web.LinkDomains {
		if textrules.UnderDomain(host, item.Host) {
			return true
		}
	}
	return false
}

func hrefAllowed(rules *engine.Rules, href string) bool {
	href = strings.Trim(href, sendmsg.Blanks)
	if href == linkMark {
		return true
	}
	if strings.Contains(href, textMark) || strings.Contains(href, linkMark) {
		return false
	}
	lower := sigcore.ASCIILower(href)
	for _, start := range []string{"#", "mailto:", "tel:", "sms:"} {
		if strings.HasPrefix(lower, start) {
			return true
		}
	}
	match := address.FindStringSubmatch(lower)
	return match != nil && hostAllowed(rules, match[1])
}

// hostsIn are the hosts of the web addresses in a text; "" stands for one that can't be read as https on a plain host.
func hostsIn(text *textrules.PreparedText) []string {
	var out []string
	for _, item := range textrules.ContactDetails(text, everyAddress) {
		if item.Kind != textrules.ContactWebAddress {
			continue
		}
		host := ""
		match := found.FindStringSubmatch(item.Value)
		if match != nil && (match[1] == "https" || match[1] == "" && !strings.HasPrefix(item.Value, "://")) && afterHost.MatchString(match[3]) {
			host = match[2]
		}
		out = append(out, host)
	}
	return out
}

func badHost(rules *engine.Rules, text *textrules.PreparedText) bool {
	for _, host := range hostsIn(text) {
		if host == "" || !hostAllowed(rules, host) {
			return true
		}
	}
	return false
}

// hasLookAlikeHost reports a host that only reads as it does because look-alike letters were taken for Latin ones: it
// looks like the organisation's host and is another one.
func hasLookAlikeHost(text string) bool {
	for _, word := range strings.FieldsFunc(text, func(r rune) bool { return r == ' ' || r == '\t' || r == '\r' || r == '\n' }) {
		plain := strings.Map(func(r rune) rune {
			if r >= utf8.RuneSelf {
				return ' '
			}
			return r
		}, word)
		if plain == word || !strings.Contains(textrules.Fold(word), ".") {
			continue
		}
		written := map[string]bool{}
		for _, host := range hostsIn(textrules.PrepareText(plain)) {
			written[host] = true
		}
		for _, host := range hostsIn(textrules.PrepareText(word)) {
			if !written[host] {
				return true
			}
		}
	}
	return false
}
