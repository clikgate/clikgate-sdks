package sendmsg

// Filling a message's variables: a pure function with one job that must not go wrong. A customer's text stays text
// wherever it is put.

import (
	"encoding/json"
	"math/big"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/clikgate/clikgate-go/internal/textrules"
)

// The kinds and sources of a variable.
const (
	KindText       = "text"
	KindLink       = "link"
	SourceServer   = "server"
	SourceClikgate = "clikgate"
)

// The formats a content is filled in.
const (
	FormatHTML = "html"
	FormatText = "text"
	FormatLine = "line"
)

// DefaultStyle is how variables are written when nobody says otherwise.
const DefaultStyle = "{{ }}"

const (
	namePattern = `[A-Za-z][A-Za-z0-9_]{0,39}`
	maxText     = 1000 // code points of a text value
	maxLink     = 2048
	// maxNumberBits is more than any number of maxText digits has: a longer one is never written out
	maxNumberBits = 3400
	// maxPasses is how often a content is read for links that values make. One that needs more is written to need them
	maxPasses = 20
	// mark stands around a variable's name while a content is judged; the content is rid of it first
	mark = "\x01"
	// ends are what is trimmed from the ends of a value
	ends = " \t\r\n"
)

// styles are the ways a variable is written, as patterns with the name as their one group.
var styles = map[string]*regexp.Regexp{
	"{{ }}": regexp.MustCompile(`\{\{[ \t]*(` + namePattern + `)[ \t]*\}\}`),
	"{ }":   regexp.MustCompile(`\{[ \t]*(` + namePattern + `)[ \t]*\}`),
	"*| |*": regexp.MustCompile(`\*\|[ \t]*(` + namePattern + `)[ \t]*\|\*`),
	"% %":   regexp.MustCompile(`%(` + namePattern + `)%`),
}

var (
	wholeName = regexp.MustCompile(`^` + namePattern + `$`)
	wholeLink = regexp.MustCompile(`^https://[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:[/?#][!-~]*)?$`)
	wholeJSON = regexp.MustCompile(`^-?(?:0|[1-9][0-9]*)$`)
	escapes   = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;")
)

// IsStyle reports whether a style is one of the four.
//
//	IsStyle("{{ }}") // true
func IsStyle(style string) bool { return styles[style] != nil }

// IsFormat reports whether a format is one of the three.
//
//	IsFormat("html") // true
func IsFormat(format string) bool {
	return format == FormatHTML || format == FormatText || format == FormatLine
}

// IsName reports whether a text is a variable's name.
//
//	IsName("first_name") // true
func IsName(name string) bool { return wholeName.MatchString(name) }

// Variable is a variable of a content.
type Variable struct {
	Name string
	// Source is SourceServer or SourceClikgate.
	Source string
	// Kind is KindText or KindLink.
	Kind string
	// Fallback stands in for a missing value; nil: the content can't be filled without one.
	Fallback *string
	// Value is the value of a variable Clikgate fills.
	Value any
}

// Replace finds the variables of a style in a content, left to right and once, and puts what put returns in their
// place. put says false to leave one as it is written. Nothing put in is read again, and no character of it means
// anything.
//
//	Replace("Hi {{a}}", "{{ }}", func(name string) (string, bool) { return "$1", true }) // "Hi $1"
func Replace(content, style string, put func(name string) (string, bool)) string {
	found := styles[style].FindAllStringSubmatchIndex(content, -1)
	if found == nil {
		return content
	}
	var out strings.Builder
	at := 0
	for _, match := range found {
		text, ok := put(content[match[2]:match[3]])
		if !ok {
			continue
		}
		out.WriteString(content[at:match[0]])
		out.WriteString(text)
		at = match[1]
	}
	out.WriteString(content[at:])
	return out.String()
}

// isDirection reports the characters that change the order a text is shown in.
func isDirection(r rune) bool { return r >= 0x202a && r <= 0x202e || r >= 0x2066 && r <= 0x2069 }

func isControl(r rune) bool {
	return r <= 0x1f || r >= 0x7f && r <= 0x9f || r == 0x2028 || r == 0x2029
}

// without is a text without the characters drop picks.
func without(value string, drop func(rune) bool) string {
	return strings.Map(func(r rune) rune {
		if drop(r) {
			return -1
		}
		return r
	}, value)
}

// Written is a value or fallback as it stands in a format.
//
//	Written("Tom & Jerry", FormatHTML) // "Tom &amp; Jerry"
func Written(value, format string) string {
	value = without(value, isDirection)
	if format != FormatLine {
		value = strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n")
	}
	var out strings.Builder
	out.Grow(len(value))
	inRun := false
	for _, r := range value {
		switch {
		case !isControl(r):
			out.WriteRune(r)
		case format == FormatLine:
			if !inRun {
				out.WriteByte(' ')
			}
			inRun = true
			continue
		case r == '\t' || r == '\n':
			out.WriteRune(r)
		}
		inRun = false
	}
	switch format {
	case FormatLine:
		return strings.Trim(out.String(), ends)
	case FormatHTML:
		return escapes.Replace(out.String())
	}
	return out.String()
}

// hasLinkText reports whether "://", or "www." in any case, stands in a text. Written out, not a pattern: a filled
// content can be long.
func hasLinkText(text string) bool {
	if strings.Contains(text, "://") {
		return true
	}
	for rest := text; ; {
		dot := strings.IndexByte(rest, '.')
		if dot < 0 {
			return false
		}
		if dot >= 3 && rest[dot-1]|0x20 == 'w' && rest[dot-2]|0x20 == 'w' && rest[dot-3]|0x20 == 'w' {
			return true
		}
		rest = rest[dot+1:]
	}
}

// holdsLink reports whether a text brings a web address with it: as it is, or once what Written takes out of it is gone
// ("www", a direction mark, "."). A mail or phone program also makes a link of a bare "bad.com".
func holdsLink(value string) bool {
	if hasLinkText(value) || textrules.HasWebAddress(value) {
		return true
	}
	bare := without(value, func(r rune) bool { return isDirection(r) || isControl(r) })
	if len(bare) == len(value) {
		return false
	}
	return hasLinkText(bare) || textrules.HasWebAddress(Written(value, FormatText))
}

// plain is the text of a value: a text as it is, or a whole number in digits. A text of a type of its own
// (template.HTML, for example) is taken as the plain text it holds, so that nothing it calls itself changes how it
// is escaped. A pointer stands for what it points to. false for anything else: a decimal, true, a list, an object.
func plain(value any) (string, bool) {
	switch v := value.(type) {
	case nil:
		return "", false
	case string:
		return v, true
	case json.Number:
		// Before the texts: its type is one
		if !wholeJSON.MatchString(string(v)) {
			return "", false
		}
		if v == "-0" {
			return "0", true
		}
		return string(v), true
	case *big.Int:
		if v == nil || v.BitLen() > maxNumberBits {
			return "", false
		}
		return v.String(), true
	case big.Int:
		return plain(&v)
	}
	v := reflect.ValueOf(value)
	switch v.Kind() {
	case reflect.Pointer:
		if v.IsNil() {
			return "", false
		}
		if v.Elem().Kind() == reflect.Pointer || !v.Elem().CanInterface() {
			return "", false
		}
		return plain(v.Elem().Interface())
	case reflect.String:
		return v.String(), true
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return strconv.FormatInt(v.Int(), 10), true
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return strconv.FormatUint(v.Uint(), 10), true
	}
	return "", false
}

// usable is a value that can be put in, trimmed; false when it counts as missing.
func usable(value any, kind string) (string, bool) {
	text, ok := plain(value)
	// Bytes that aren't UTF-8 are no text: what a mail program makes of them is anyone's guess
	if !ok || !utf8.ValidString(text) {
		return "", false
	}
	text = strings.Trim(text, ends)
	if text == "" {
		return "", false
	}
	if kind == KindLink {
		return text, len(text) <= maxLink && wholeLink.MatchString(text) && !strings.ContainsAny(text, "\"'<>\\`{}|^")
	}
	if utf8.RuneCountInString(text) > maxText || holdsLink(text) || Written(text, FormatLine) == "" {
		return "", false
	}
	return text, true
}

// resolved is what stands for a variable: its value (given), else its fallback, else nil.
type resolved struct {
	text  *string
	given bool
}

// writtenAs is a variable in a format, with its fallback in place of a refused value.
type writtenAs struct {
	name, format string
	refused      bool
}

// Filler is one set of variables and values, for one or several contents. Each value is read and judged once.
type Filler struct {
	style     string
	variables map[string]Variable
	order     []string
	values    map[string]any
	resolved  map[string]resolved
	written   map[writtenAs]string // a name can stand in a content many times
	missing   []string
	noted     map[string]bool
}

// NewFiller makes a filler. The style is one of IsStyle.
//
//	filler := NewFiller(variables, map[string]any{"first_name": "Ada"}, DefaultStyle)
func NewFiller(variables []Variable, values map[string]any, style string) *Filler {
	f := &Filler{style: style, variables: map[string]Variable{}, values: values, resolved: map[string]resolved{}, written: map[writtenAs]string{}, noted: map[string]bool{}}
	for _, item := range variables {
		if _, known := f.variables[item.Name]; !known {
			f.order = append(f.order, item.Name)
		}
		f.variables[item.Name] = item
	}
	return f
}

// fallback is the fallback of a variable. A link has none.
func (f *Filler) fallback(name string) *string {
	if variable := f.variables[name]; variable.Kind != KindLink {
		return variable.Fallback
	}
	return nil
}

// value is the value of a variable, else its fallback.
func (f *Filler) value(name string) resolved {
	if known, ok := f.resolved[name]; ok {
		return known
	}
	variable := f.variables[name]
	given := variable.Value
	if variable.Source == SourceServer {
		given = f.values[name]
	}
	out := resolved{text: f.fallback(name)}
	if text, ok := usable(given, variable.Kind); ok {
		out = resolved{text: &text, given: true}
	}
	f.resolved[name] = out
	return out
}

// text is what stands for a variable in a format; false when it has neither a value nor a fallback.
func (f *Filler) text(as writtenAs) (string, bool) {
	if text, known := f.written[as]; known {
		return text, true
	}
	value := f.value(as.name).text
	if as.refused {
		value = f.fallback(as.name)
	}
	if value == nil {
		return "", false
	}
	text := Written(*value, as.format)
	f.written[as] = text
	return text, true
}

// put is one variable as it stands in a format. What is missing is noted, and left empty.
func (f *Filler) put(as writtenAs) string {
	text, ok := f.text(as)
	if !ok && !f.noted[as.name] {
		f.noted[as.name] = true
		f.missing = append(f.missing, as.name)
	}
	return text
}

// One is one variable as it stands in a format. What is missing is noted, and left empty.
//
//	filler.One("first_name", FormatLine) // "Ada"
func (f *Filler) One(name, format string) string { return f.put(writtenAs{name: name, format: format}) }

// Fill is a content with its variables filled. A name that isn't one of the variables stays as it is written.
//
//	filler.Fill("Hi {{first_name}}", FormatText) // "Hi Ada"
func (f *Filler) Fill(content, format string) string {
	if format == FormatHTML {
		content = f.unbegun(content)
	}
	refused := f.madeLinks(content, format)
	return Replace(content, f.style, func(name string) (string, bool) {
		if _, known := f.variables[name]; !known {
			return "", false
		}
		return f.put(writtenAs{name, format, refused[name]}), true
	})
}

// unbegun is an HTML content in which no value can finish what the content began right before it: the "<" of a tag
// and the "&" of a character reference there are written as text. "&{{b}}" with "#46;" would be a full stop.
func (f *Filler) unbegun(content string) string {
	var out strings.Builder
	at, from := 0, 0
	for _, match := range styles[f.style].FindAllStringSubmatchIndex(content, -1) {
		if _, known := f.variables[content[match[2]:match[3]]]; !known {
			continue
		}
		before := content[from:match[0]]
		from = match[1]
		begun := len(strings.TrimRight(before, "#0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ")) - 1
		written := "&amp;"
		if begun < 0 || before[begun] != '&' {
			written, begun = "&lt;", len(strings.TrimSuffix(before, "/"))-1
			if begun < 0 || before[begun] != '<' {
				continue
			}
		}
		begun += match[0] - len(before)
		out.WriteString(content[at:begun])
		out.WriteString(written)
		at = begun + 1
	}
	if at == 0 {
		return content
	}
	out.WriteString(content[at:])
	return out.String()
}

// places counts how often each marked variable stands in some part of an HTML content.
type places map[string]int

func (m places) count(marked string, by int) {
	parts := strings.Split(marked, mark)
	for i := 1; i < len(parts); i += 2 {
		m[parts[i]] += by
	}
}

// endsComment reports whether a value could end the HTML comment it stands in, alone or with what is next to it: "-->",
// "--!>", "<!-->" and "<!--->" end one. A ">" of the value's own is always "&gt;".
func endsComment(value string) bool {
	value = Written(value, FormatText)
	return strings.Contains(value, "--") || strings.HasPrefix(value, "-") || strings.HasPrefix(value, "!") || strings.HasSuffix(value, "-")
}

// piece is what a reader sees between two spaces: texts and names by turns, the names at the odd places.
type piece struct {
	parts []string
	// due: it is read, or read again because a value in it changed
	due bool
}

// madeLinks are the names whose values make a link in this content, together or with the text next to them: "bad" and
// ".com" in {{a}}{{b}}; and, in HTML, the texts that stand where only the team may write, or could end a comment they
// stand in. Their fallbacks take their place in all of it.
func (f *Filler) madeLinks(content, format string) map[string]bool {
	refused := map[string]bool{}
	isGiven := func(name string) bool {
		return !refused[name] && f.variables[name].Kind == KindText && f.value(name).given
	}
	given := []string{}
	marked := Replace(strings.ReplaceAll(content, mark, ""), f.style, func(name string) (string, bool) {
		if _, known := f.variables[name]; !known {
			return "", false
		}
		if isGiven(name) {
			given = append(given, name)
		}
		return mark + name + mark, true
	})
	if len(given) == 0 {
		return refused
	}
	if format == FormatHTML {
		// The text between the tags. alt and title hold one value each or words of the team: each value was judged by itself
		// elsewhere is every place, less those where a customer's text may stand
		elsewhere := places{}
		elsewhere.count(marked, 1)
		commented := places{}
		texts, _ := readHTML(marked, func(stretch string, comment bool) {
			elsewhere.count(stretch, -1)
			if comment {
				commented.count(stretch, 1)
			}
		})
		for _, name := range given {
			if refused[name] {
				continue // it stands in the content more than once
			}
			if elsewhere[name] > 0 || commented[name] > 0 && endsComment(*f.value(name).text) {
				refused[name] = true
			}
		}
		marked = texts[len(texts)-1]
	}
	// The rules read text only; what isn't UTF-8 is judged as the character that stands for it
	pieces, holding := piecesOf(strings.ToValidUTF8(marked, "\ufffd"))
	// In order, then again from the first one, until nothing changes
	for pass, changed := 1, true; changed; pass++ {
		if pass > maxPasses {
			for _, name := range given {
				refused[name] = true
			}
			break
		}
		changed = false
		for _, p := range pieces {
			if !p.due {
				continue
			}
			p.due = false
			values := p.names(isGiven)
			if len(values) == 0 || !holdsLink(f.shown(p, refused)) {
				continue
			}
			for _, name := range values {
				refused[name] = true
				for _, place := range holding[name] {
					place.due = true
				}
			}
			changed = true
		}
	}
	return refused
}

// piecesOf cuts a marked content at its spaces: the pieces with a variable, each once, and those that hold each name.
func piecesOf(marked string) ([]*piece, map[string][]*piece) {
	var pieces []*piece
	holding := map[string][]*piece{}
	seen := map[string]bool{}
	for _, text := range strings.FieldsFunc(marked, func(r rune) bool { return strings.ContainsRune(" \t\r\n\u00a0\u2028\u2029", r) }) {
		if seen[text] || !strings.Contains(text, mark) {
			continue
		}
		seen[text] = true
		p := &piece{parts: strings.Split(text, mark), due: true}
		pieces = append(pieces, p)
		for _, name := range p.names(func(string) bool { return true }) {
			holding[name] = append(holding[name], p)
		}
	}
	return pieces, holding
}

// names are the piece's names that pick takes, each once.
func (p *piece) names(pick func(string) bool) []string {
	var out []string
	seen := map[string]bool{}
	for i := 1; i < len(p.parts); i += 2 {
		if name := p.parts[i]; !seen[name] && pick(name) {
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

// shown is a piece as a reader sees it once it is filled.
func (f *Filler) shown(p *piece, refused map[string]bool) string {
	var out strings.Builder
	for i, part := range p.parts {
		if i%2 == 0 {
			out.WriteString(part)
			continue
		}
		if f.variables[part].Kind == KindLink {
			out.WriteString("https://")
			continue
		}
		text, _ := f.text(writtenAs{part, FormatText, refused[part]})
		out.WriteString(text)
	}
	// A fallback can hold bytes that aren't UTF-8
	return strings.ToValidUTF8(out.String(), "\ufffd")
}

// All is every variable by name, each as one line.
//
//	filler.All() // map[first_name:Ada]
func (f *Filler) All() map[string]string {
	out := make(map[string]string, len(f.order))
	for _, name := range f.order {
		out[name] = f.One(name, FormatLine)
	}
	return out
}

// Missing are the names that have no value, in order of first use.
//
//	if names := filler.Missing(); len(names) > 0 { … }
func (f *Filler) Missing() []string { return f.missing }
