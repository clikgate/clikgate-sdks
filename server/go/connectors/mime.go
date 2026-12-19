package connectors

// An email as it goes over SMTP: 7-bit, CRLF, and no header that a value brought with it.

import (
	"encoding/base64"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxWord   = 45 // bytes of UTF-8 in one encoded word
	lineWidth = 76
)

var (
	controls   = regexp.MustCompile(`[\x00-\x1f\x7f]+`)
	plainText  = regexp.MustCompile(`^[ -~]*$`)
	headerName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]{0,75}$`)
	notID      = regexp.MustCompile(`[^A-Za-z0-9_-]+`)
	notAlnum   = regexp.MustCompile(`[^A-Za-z0-9]`)
	quoteName  = strings.NewReplacer(`"`, `\"`, `\`, `\\`)
)

// oneLine is a header's value on one line.
func oneLine(value string) string {
	return strings.TrimSpace(controls.ReplaceAllLiteralString(value, " "))
}

// encodedWords is a text in the words of RFC 2047, at most 45 bytes of UTF-8 each, none of which ends inside a character.
func encodedWords(value string) []string {
	var words []string
	word := ""
	end := func() {
		words = append(words, "=?UTF-8?B?"+base64.StdEncoding.EncodeToString([]byte(word))+"?=")
		word = ""
	}
	for _, r := range strings.ToValidUTF8(value, "\ufffd") {
		if len(word)+utf8.RuneLen(r) > maxWord {
			end()
		}
		word += string(r)
	}
	end()
	return words
}

// mailbox is `"Shop" <hello@shop.example>`, or the address alone.
func mailbox(name, address string) string {
	switch shown := oneLine(name); {
	case shown == "":
		return address
	case plainText.MatchString(shown):
		return `"` + quoteName.Replace(shown) + `" <` + address + ">"
	default:
		return strings.Join(encodedWords(shown), " ") + " <" + address + ">"
	}
}

// header is a header's line. A long one is folded between its parts; a part stays whole.
func header(name string, parts []string) string {
	out, width := name+":", len(name)+1
	for _, part := range parts {
		if width+1+len(part) > lineWidth && width > len(name)+1 {
			out, width = out+"\r\n", 0
		}
		out, width = out+" "+part, width+1+len(part)
	}
	return out
}

func textHeader(name, value string) string {
	shown := oneLine(value)
	// What looks like an encoded word, or is too long for one line, is encoded as well
	if plainText.MatchString(shown) && !strings.Contains(shown, "=?") && len(shown) < 900 {
		return header(name, strings.Split(shown, " "))
	}
	return header(name, encodedWords(shown))
}

// mimePart is a text as a part of an email: its headers, an empty line and its base64.
func mimePart(kind, content string) []string {
	content = strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(content, "\r\n", "\n"), "\r", "\n"), "\n", "\r\n")
	lines := []string{"Content-Type: " + kind + "; charset=utf-8", "Content-Transfer-Encoding: base64", ""}
	encoded := base64.StdEncoding.EncodeToString([]byte(strings.ToValidUTF8(content, "\ufffd")))
	for len(encoded) > lineWidth {
		lines, encoded = append(lines, encoded[:lineWidth]), encoded[lineWidth:]
	}
	return append(lines, encoded)
}

// mimeText is the whole email, with CRLF line ends and one at its end.
func mimeText(l *letter, from sender, messageID string, now time.Time) string {
	lines := []string{header("From", []string{mailbox(l.fromName, from.email)}), "To: " + l.to}
	if from.replyTo != "" {
		lines = append(lines, "Reply-To: "+from.replyTo)
	}
	lines = append(lines, textHeader("Subject", l.subject), "Date: "+now.UTC().Format("Mon, 02 Jan 2006 15:04:05 +0000"), "Message-ID: <"+messageID+">", "MIME-Version: 1.0")
	names := make([]string, 0, len(l.headers))
	for name := range l.headers {
		if headerName.MatchString(name) {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	for _, name := range names {
		value := oneLine(l.headers[name])
		if plainText.MatchString(value) {
			// Whole, never folded or encoded: mail programs read the address in List-Unsubscribe as it stands
			lines = append(lines, name+": "+value)
		} else {
			lines = append(lines, header(name, encodedWords(value)))
		}
	}
	var parts [][]string
	if l.text != "" {
		parts = append(parts, mimePart("text/plain", l.text))
	}
	if l.html != "" {
		parts = append(parts, mimePart("text/html", l.html))
	}
	if len(parts) == 1 {
		return strings.Join(append(lines, parts[0]...), "\r\n") + "\r\n"
	}
	mark := notAlnum.ReplaceAllLiteralString(messageID, "")
	boundary := "=_clikgate_" + mark[:min(len(mark), 40)]
	lines = append(lines, `Content-Type: multipart/alternative; boundary="`+boundary+`"`, "")
	for _, part := range parts {
		lines = append(append(lines, "--"+boundary), part...)
	}
	return strings.Join(append(lines, "--"+boundary+"--"), "\r\n") + "\r\n"
}
