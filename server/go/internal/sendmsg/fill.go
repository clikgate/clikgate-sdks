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
	// linkText is what may not stand in a text value. Its letters are spelled out: (?i) would also take letters that
	// aren't ASCII for some of them
	linkText  = regexp.MustCompile(`://|[wW][wW][wW]\.`)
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

// holdsLink reports whether a text value brings a web address with it: as it is, or once what Written takes out of it
// is gone ("www", a direction mark, ".").
func holdsLink(value string) bool {
	if linkText.MatchString(value) {
		return true
	}
	bare := without(value, func(r rune) bool { return isDirection(r) || isControl(r) })
	return len(bare) != len(value) && linkText.MatchString(bare)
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

// Filler is one set of variables and values, for one or several contents. Each value is read and judged once.
type Filler struct {
	style     string
	variables map[string]Variable
	order     []string
	values    map[string]any
	resolved  map[string]*string
	written   map[[2]string]string // by name and format: a name can stand in a content many times
	missing   []string
	noted     map[string]bool
}

// NewFiller makes a filler. The style is one of IsStyle.
//
//	filler := NewFiller(variables, map[string]any{"first_name": "Ada"}, DefaultStyle)
func NewFiller(variables []Variable, values map[string]any, style string) *Filler {
	f := &Filler{style: style, variables: map[string]Variable{}, values: values, resolved: map[string]*string{}, written: map[[2]string]string{}, noted: map[string]bool{}}
	for _, item := range variables {
		if _, known := f.variables[item.Name]; !known {
			f.order = append(f.order, item.Name)
		}
		f.variables[item.Name] = item
	}
	return f
}

// value is the value or fallback of a variable, nil when there is neither.
func (f *Filler) value(name string) *string {
	if known, ok := f.resolved[name]; ok {
		return known
	}
	variable := f.variables[name]
	given := variable.Value
	if variable.Source == SourceServer {
		given = f.values[name]
	}
	var value *string
	if text, ok := usable(given, variable.Kind); ok {
		value = &text
	} else if variable.Kind != KindLink {
		value = variable.Fallback
	}
	f.resolved[name] = value
	return value
}

// One is one variable as it stands in a format. What is missing is noted, and left empty.
//
//	filler.One("first_name", FormatLine) // "Ada"
func (f *Filler) One(name, format string) string {
	value := f.value(name)
	if value == nil {
		if !f.noted[name] {
			f.noted[name] = true
			f.missing = append(f.missing, name)
		}
		return ""
	}
	key := [2]string{name, format}
	text, known := f.written[key]
	if !known {
		text = Written(*value, format)
		f.written[key] = text
	}
	return text
}

// Fill is a content with its variables filled. A name that isn't one of the variables stays as it is written.
//
//	filler.Fill("Hi {{first_name}}", FormatText) // "Hi Ada"
func (f *Filler) Fill(content, format string) string {
	return Replace(content, f.style, func(name string) (string, bool) {
		if _, known := f.variables[name]; !known {
			return "", false
		}
		return f.One(name, format), true
	})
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
