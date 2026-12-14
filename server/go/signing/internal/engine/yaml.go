package engine

// Port of signing/src/rules-file.ts, "THE YAML SUBSET": the strict reader of the settings file (SPEC 9). A policy
// file has to mean the same thing to every SDK and to the standalone service, and YAML libraries disagree with each
// other (`no`, `on`, `010`, anchors, tags), so nothing here is left to a library and nothing is guessed: a
// construct outside the subset stops the load, with the line.
//
// How it stops: the reader panics with a *RulesError (through fail), and parseYAML recovers it and returns it as
// an error. That keeps every check one line long, the way the reference's `throw` does; no panic ever leaves this
// package.

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
	"github.com/clikgate/clikgate-go/signing/internal/textrules"
)

// nodeKind says what a node of the settings tree is.
type nodeKind int

const (
	scalarNode nodeKind = iota
	listNode
	mapNode
)

// node is one value of the settings tree: a plain value, a list or a group of settings. line is where it stands
// in the file (0 for settings given in code).
type node struct {
	kind  nodeKind
	value string
	items []*node
	// entries and keys: the settings of a group, keys in the order they were written.
	entries map[string]*node
	keys    []string
	line    int
}

func newMapNode(line int) *node {
	return &node{kind: mapNode, entries: map[string]*node{}, line: line}
}

func (n *node) set(key string, child *node) {
	if _, ok := n.entries[key]; !ok {
		n.keys = append(n.keys, key)
	}
	n.entries[key] = child
}

// yamlLine is one line of the file that holds something: its indentation, its text without the indentation and
// without a comment, and its number (from 1).
type yamlLine struct {
	indent int
	text   string
	number int
}

// fail stops the reader with a problem on a line (0: no line).
func fail(message string, line int) {
	panic(newRulesError(message, line))
}

// trimTrailing drops the spaces and tabs at the end of a text.
func trimTrailing(text string) string {
	return strings.TrimRight(text, " \t")
}

// withoutComment cuts a comment off a line: `#` at the start, or after a space, outside quotes. All the
// characters it looks at are ASCII, and a byte of a multi-byte UTF-8 character is never ASCII, so it goes byte by
// byte.
func withoutComment(text string, number int) string {
	quote := byte(0)
	for i := 0; i < len(text); i++ {
		char := text[i]
		switch {
		case quote == '"':
			if char == '\\' {
				i++
			} else if char == '"' {
				quote = 0
			}
		case quote == '\'':
			if char == '\'' {
				if i+1 < len(text) && text[i+1] == '\'' {
					i++
				} else {
					quote = 0
				}
			}
		case char == '"' || char == '\'':
			// A quote opens a quoted value only where a value can start
			before := trimTrailing(text[:i])
			if before == "" || strings.ContainsAny(before[len(before)-1:], ":,[-") {
				quote = char
			}
		case char == '#' && (i == 0 || text[i-1] == ' '):
			return text[:i]
		}
	}
	if quote != 0 {
		fail("a quoted value has no closing quote", number)
	}
	return text
}

// yamlLines splits the file into the lines that hold something.
func yamlLines(source string) []yamlLine {
	out := []yamlLine{}
	// A byte order mark at the very start is passed over
	source = strings.TrimPrefix(source, "\uFEFF")
	for i, raw := range strings.Split(source, "\n") {
		number := i + 1
		whole := strings.TrimSuffix(raw, "\r")
		indent := 0
		for indent < len(whole) && whole[indent] == ' ' {
			indent++
		}
		text := trimTrailing(withoutComment(whole[indent:], number))
		if text == "" {
			continue
		}
		// Only U+0020 indents. A tab, or any other kind of space, at the start of a line stops the load
		first, _ := utf8.DecodeRuneInString(text)
		if first == '\t' || textrules.InRanges(first, textrules.OtherSpaces) {
			fail("indent with spaces, not tabs or other kinds of space", number)
		}
		if text == "---" {
			if len(out) > 0 {
				fail("only one document per file", number)
			}
			continue
		}
		if text == "..." {
			fail("only one document per file", number)
		}
		out = append(out, yamlLine{indent: indent, text: text, number: number})
	}
	return out
}

var hex4 = regexp.MustCompile(`^[0-9A-Fa-f]{4}$`)

// quoted reads a value in single or double quotes.
func quoted(text string, number int) string {
	if strings.HasPrefix(text, "'") {
		end := len(text) - 1
		// Inside single quotes a quote is written twice; a single one would end the value early
		if end == 0 || text[end] != '\'' || strings.Contains(strings.ReplaceAll(text[1:end], "''", ""), "'") {
			fail("a quoted value must end with its quote and nothing after it", number)
		}
		return strings.ReplaceAll(text[1:end], "''", "'")
	}
	var out strings.Builder
	// A \uXXXX escape is a UTF-16 code unit, as in the reference: two of them may form a pair. pending is a high
	// surrogate waiting for its low half; halfPair notes that a half was left alone (reported after the rest).
	pending := rune(-1)
	halfPair := false
	flush := func() {
		if pending >= 0 {
			halfPair = true
			pending = -1
		}
	}
	i := 1
	for ; i < len(text); i++ {
		char := text[i]
		if char == '"' {
			break
		}
		if char != '\\' {
			flush()
			out.WriteByte(char)
			continue
		}
		next := byte(0)
		if i+1 < len(text) {
			next = text[i+1]
		}
		switch {
		case next == '"' || next == '\\' || next == '/':
			flush()
			out.WriteByte(next)
		case next == 'n':
			flush()
			out.WriteByte('\n')
		case next == 't':
			flush()
			out.WriteByte('\t')
		case next == 'u' && i+6 <= len(text) && hex4.MatchString(text[i+2:i+6]):
			unit, _ := strconv.ParseUint(text[i+2:i+6], 16, 32)
			code := rune(unit)
			switch {
			case code >= 0xD800 && code <= 0xDBFF:
				flush()
				pending = code
			case code >= 0xDC00 && code <= 0xDFFF:
				if pending >= 0 {
					out.WriteRune(utf16.DecodeRune(pending, code))
					pending = -1
				} else {
					halfPair = true
				}
			default:
				flush()
				out.WriteRune(code)
			}
			i += 4
		default:
			fail(`in double quotes use only \" \\ \/ \n \t and \uXXXX`, number)
		}
		i++
	}
	flush()
	if i != len(text)-1 {
		fail("a quoted value must end with its quote and nothing after it", number)
	}
	if halfPair {
		fail(`a \uXXXX escape for half of a pair needs its other half`, number)
	}
	return out.String()
}

var (
	// `- `, `? ` or `: ` (or the sign alone) at the start of a plain value.
	indicatorStart = regexp.MustCompile(`^[-?:]( |$)`)
	colonSpace     = regexp.MustCompile(`: |:$`)
	flowCharacter  = regexp.MustCompile(`[\[\]{},]`)
	// A setting: `name:` and, after a space, its value. The value is written out as JavaScript's `.` reads it:
	// anything but a line terminator.
	keyLine = regexp.MustCompile("^([A-Za-z_][A-Za-z0-9_]*):(?: ([^\r\n\u2028\u2029]*))?$")
)

// scalar reads a plain or quoted value.
func scalar(text string, number int, inFlow bool) *node {
	first := text[0]
	if first == '"' || first == '\'' {
		return &node{kind: scalarNode, value: quoted(text, number), line: number}
	}
	if first == '&' || first == '*' || first == '!' {
		fail("anchors, aliases and tags aren't supported; put quotes around a value that starts with "+string(first), number)
	}
	if first == '|' || first == '>' {
		fail("text over several lines isn't supported; write the value on one line", number)
	}
	if first == '{' {
		fail("mappings in braces aren't supported; use indented lines (or quotes, for a value that starts with {)", number)
	}
	if strings.IndexByte("[]},#%@`", first) >= 0 || indicatorStart.MatchString(text) {
		// first is ASCII here, so it is one whole character
		fail("put quotes around a value that starts with "+string(first), number)
	}
	if colonSpace.MatchString(text) {
		fail("put quotes around a value that has a colon followed by a space", number)
	}
	if inFlow && flowCharacter.MatchString(text) {
		fail("put quotes around a list value that has a comma or a bracket in it", number)
	}
	return &node{kind: scalarNode, value: text, line: number}
}

// byteAt gives the byte at i, or 0 past the end (where the reference reads undefined).
func byteAt(text string, i int) byte {
	if i >= 0 && i < len(text) {
		return text[i]
	}
	return 0
}

// sliceFrom gives text[from:], or "" past the end.
func sliceFrom(text string, from int) string {
	if from >= len(text) {
		return ""
	}
	return text[from:]
}

// flowList reads `[a, "b", 'c']` on one line.
func flowList(text string, number int) *node {
	if !strings.HasSuffix(text, "]") {
		fail("a list in brackets must close on the same line", number)
	}
	inner := sigcore.TrimSpaces(text[1 : len(text)-1])
	list := &node{kind: listNode, items: []*node{}, line: number}
	if inner == "" {
		return list
	}
	at := 0
	for at <= len(inner) {
		for byteAt(inner, at) == ' ' {
			at++
		}
		end := at
		first := byteAt(inner, at)
		if first == '"' || first == '\'' {
			end++
			for ; end < len(inner); end++ {
				if first == '"' && inner[end] == '\\' {
					end++
				} else if inner[end] == first {
					if first == '\'' && byteAt(inner, end+1) == '\'' {
						end++
					} else {
						break
					}
				}
			}
			end++
			rest := sliceFrom(inner, end)
			after := strings.IndexFunc(rest, func(r rune) bool { return r != ' ' })
			if after >= 0 && inner[end+after] != ',' {
				fail("a quoted value must end with its quote and nothing after it", number)
			}
			stop := end
			if stop > len(inner) {
				stop = len(inner)
			}
			list.items = append(list.items, scalar(inner[at:stop], number, true))
			if after < 0 {
				end = len(inner)
			} else {
				end += after
			}
		} else {
			end = strings.IndexByte(sliceFrom(inner, at), ',')
			if end < 0 {
				end = len(inner)
			} else {
				end += at
			}
			item := sigcore.TrimSpaces(inner[at:end])
			if item == "" {
				fail("a list has an empty value", number)
			}
			list.items = append(list.items, scalar(item, number, true))
		}
		if end >= len(inner) {
			break
		}
		at = end + 1
		if sigcore.TrimSpaces(sliceFrom(inner, at)) == "" {
			fail("a list has an empty value", number)
		}
	}
	return list
}

func isListLine(text string) bool {
	return text == "-" || strings.HasPrefix(text, "- ")
}

// yamlParser reads the lines into a tree, by indentation.
type yamlParser struct {
	all []yamlLine
	at  int
}

func (p *yamlParser) document() *node {
	if len(p.all) == 0 {
		return newMapNode(0)
	}
	first := p.all[0]
	if first.indent != 0 {
		fail("the first setting can't be indented", first.number)
	}
	root := p.block(0)
	if p.at < len(p.all) {
		fail("this line is indented less than the lines above it allow", p.all[p.at].number)
	}
	return root
}

func (p *yamlParser) block(indent int) *node {
	if isListLine(p.all[p.at].text) {
		return p.list(indent)
	}
	return p.group(indent)
}

func (p *yamlParser) list(indent int) *node {
	list := &node{kind: listNode, items: []*node{}, line: p.all[p.at].number}
	for p.at < len(p.all) {
		line := p.all[p.at]
		if line.indent < indent {
			break
		}
		if line.indent > indent {
			fail("this line is indented more than the list it is in", line.number)
		}
		if !isListLine(line.text) {
			break
		}
		value := sigcore.TrimSpaces(line.text[1:])
		if value == "" {
			fail("a list has an empty value", line.number)
		}
		if keyLine.MatchString(value) || strings.HasPrefix(value, "- ") || strings.HasPrefix(value, "[") {
			fail("lists hold plain values, one per line", line.number)
		}
		list.items = append(list.items, scalar(value, line.number, false))
		p.at++
	}
	return list
}

func (p *yamlParser) group(indent int) *node {
	group := newMapNode(p.all[p.at].number)
	for p.at < len(p.all) {
		line := p.all[p.at]
		if line.indent < indent {
			break
		}
		if line.indent > indent {
			fail("this line is indented more than the lines above it", line.number)
		}
		match := keyLine.FindStringSubmatch(line.text)
		if match == nil {
			if isListLine(line.text) {
				fail("a list item where a setting was expected", line.number)
			}
			fail(`expected "name: value"`, line.number)
		}
		key := match[1]
		if _, ok := group.entries[key]; ok {
			fail(`"`+key+`" is set twice`, line.number)
		}
		value := sigcore.TrimSpaces(match[2])
		p.at++
		if value != "" {
			if strings.HasPrefix(value, "[") {
				group.set(key, flowList(value, line.number))
			} else {
				group.set(key, scalar(value, line.number, false))
			}
			continue
		}
		switch {
		case p.at < len(p.all) && p.all[p.at].indent > indent:
			group.set(key, p.block(p.all[p.at].indent))
		case p.at < len(p.all) && p.all[p.at].indent == indent && isListLine(p.all[p.at].text):
			group.set(key, p.list(indent))
		default:
			fail(`"`+key+`" has no value`, line.number)
		}
	}
	return group
}

// catchRules turns a panic of fail back into an error; any other panic goes on.
func catchRules(err *error) {
	if recovered := recover(); recovered != nil {
		if problem, ok := recovered.(*RulesError); ok {
			*err = problem
			return
		}
		panic(recovered)
	}
}

// parseYAML reads the text of a settings file into a tree.
func parseYAML(text string) (root *node, err error) {
	defer catchRules(&err)
	parser := &yamlParser{all: yamlLines(text)}
	return parser.document(), nil
}
