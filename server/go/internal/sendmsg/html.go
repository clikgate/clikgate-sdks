package sendmsg

// Reading an HTML document the way a browser splits it into tags and text: its texts, and where its links lead. It
// is not a sanitiser. Markup that is never closed is read once, not again from every place it starts at.

import (
	"regexp"
	"strconv"
	"strings"
)

// Blanks are the characters that separate the parts of a tag.
const Blanks = " \t\n\f\r"

var (
	reference = regexp.MustCompile(`&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)`)
	named     = map[string]string{"amp": "&", "lt": "<", "gt": ">", "quot": `"`, "apos": "'", "nbsp": "\u00a0", "shy": "\u00ad", "zwnj": "\u200c", "zwj": "\u200d"}
	// commentEnd: "--!>" ends a comment too
	commentEnd = regexp.MustCompile(`--!?>`)
	// rawEnd are the elements whose content is no text, and where each ends
	rawEnd = map[string]*regexp.Regexp{
		"style":  regexp.MustCompile(`</[sS][tT][yY][lL][eE][ \t\n\f\r/>]`),
		"script": regexp.MustCompile(`</[sS][cC][rR][iI][pP][tT][ \t\n\f\r/>]`),
	}
	// inline are the tags that join what is around them; every other one is a line break
	inline = map[string]bool{"a": true, "abbr": true, "b": true, "bdi": true, "bdo": true, "big": true, "code": true, "em": true, "font": true,
		"i": true, "mark": true, "s": true, "small": true, "span": true, "strong": true, "sub": true, "sup": true, "tt": true, "u": true, "wbr": true}
)

// readReferences is a text with its character references read.
func readReferences(text string) string {
	if !strings.Contains(text, "&") {
		return text
	}
	var out strings.Builder
	at := 0
	for _, m := range reference.FindAllStringSubmatchIndex(text, -1) {
		out.WriteString(text[at:m[0]])
		at = m[1]
		if m[6] >= 0 {
			out.WriteString(named[text[m[6]:m[7]]])
			continue
		}
		digits, base := "", 10
		if m[2] >= 0 {
			digits = text[m[2]:m[3]]
		} else {
			digits, base = text[m[4]:m[5]], 16
		}
		point, _ := strconv.ParseInt(digits, base, 32)
		if point < 0x20 && point != 9 && point != 10 && point != 13 {
			point = 0xfffd
		}
		// A number that is no character is written as U+FFFD
		out.WriteRune(rune(point))
	}
	out.WriteString(text[at:])
	return out.String()
}

// ASCIILower is a text with A to Z in lower case, and every other character as it is.
//
//	ASCIILower("HREF") // "href"
func ASCIILower(text string) string {
	out := []byte(text)
	for i, c := range out {
		if c >= 'A' && c <= 'Z' {
			out[i] = c + ('a' - 'A')
		}
	}
	return string(out)
}

func isLetterAt(text string, at int) bool {
	return at < len(text) && (text[at] >= 'a' && text[at] <= 'z' || text[at] >= 'A' && text[at] <= 'Z')
}

// until is the first place from at where a character of stop stands, else the end.
func until(text string, at int, stop string) int {
	if at >= len(text) {
		return len(text)
	}
	if i := strings.IndexAny(text[at:], stop); i >= 0 {
		return at + i
	}
	return len(text)
}

// past is the first place from at where no character of skip stands, else the end.
func past(text string, at int, skip string) int {
	for at < len(text) && strings.IndexByte(skip, text[at]) >= 0 {
		at++
	}
	return at
}

// readAttributes reads the attributes of a tag whose name ends at at, and gives the place where the tag ends. Only the
// first of two attributes with one name counts; place gets the value of each that is written in quotes.
func readAttributes(html string, at int, place func(name, quoted string), each func(name, value string)) int {
	seen := map[string]bool{}
	for {
		at = past(html, at, Blanks+"/")
		if at >= len(html) || html[at] == '>' {
			return at
		}
		from := at
		at = until(html, at+1, Blanks+"/>=") // a "=" in the first place belongs to the name
		name := ASCIILower(html[from:at])
		at = past(html, at, Blanks)
		value := ""
		if at < len(html) && html[at] == '=' {
			at = past(html, at+1, Blanks)
			if at < len(html) && (html[at] == '"' || html[at] == '\'') {
				end := until(html, at+1, html[at:at+1])
				value = html[at+1 : end]
				place(name, value)
				at = end + 1
			} else {
				end := until(html, at, Blanks+">")
				value = html[at:end]
				at = end
			}
		}
		if !seen[name] {
			seen[name] = true
			each(name, value)
		}
	}
}

// ReadHTML gives the texts and the hrefs of a document: each alt and title, then the text between the tags as the last
// one, which is always there.
//
//	texts, hrefs := ReadHTML(`<a href="https://shop.example">Shop</a>`) // [Shop] [https://shop.example]
func ReadHTML(html string) (texts, hrefs []string) { return readHTML(html, func(string, bool) {}) }

// readHTML is ReadHTML that also gives every stretch of the document, as it is written, where a customer's text may
// stand: the text between the tags, the comments (comment is true), and each alt and title in quotes of an opening tag.
func readHTML(html string, open func(stretch string, comment bool)) (texts, hrefs []string) {
	var body strings.Builder
	for at := 0; at < len(html); {
		tag := until(html, at, "<")
		open(html[at:tag], false)
		body.WriteString(readReferences(html[at:tag]))
		if tag >= len(html) {
			break
		}
		rest := html[tag:]
		if strings.HasPrefix(rest, "<!--") {
			// "<!-->" and "<!--->" are whole comments
			if strings.HasPrefix(rest, "<!-->") {
				at = tag + 5
			} else if strings.HasPrefix(rest, "<!--->") {
				at = tag + 6
			} else if end := commentEnd.FindStringIndex(rest[4:]); end != nil {
				at = tag + 4 + end[1]
			} else {
				at = len(html)
			}
			open(html[tag:at], true)
			continue
		}
		closing := strings.HasPrefix(rest, "</")
		nameAt := tag + 1
		if closing {
			nameAt++
		}
		if !isLetterAt(html, nameAt) {
			if closing || strings.HasPrefix(rest, "<!") || strings.HasPrefix(rest, "<?") {
				at = until(html, tag+1, ">") + 1
			} else {
				body.WriteByte('<')
				at = tag + 1
			}
			continue
		}
		nameEnd := until(html, nameAt, Blanks+"/>")
		name := ASCIILower(html[nameAt:nameEnd])
		place := func(attribute, quoted string) {
			if !closing && (attribute == "alt" || attribute == "title") {
				open(quoted, false)
			}
		}
		at = 1 + readAttributes(html, nameEnd, place, func(attribute, value string) {
			switch {
			case closing:
			case attribute == "href":
				hrefs = append(hrefs, readReferences(value))
			case attribute == "alt" || attribute == "title":
				texts = append(texts, readReferences(value))
			}
		})
		if !inline[name] {
			body.WriteByte('\n')
		}
		if end := rawEnd[name]; end != nil && !closing && at < len(html) {
			if found := end.FindStringIndex(html[at:]); found != nil {
				at += found[0]
			} else {
				at = len(html)
			}
		}
	}
	return append(texts, body.String()), hrefs
}
