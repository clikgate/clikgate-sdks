// Port of signing/src/bytes.ts (the parts the text and address rules use): ASCII lowercasing, trimming spaces and
// tabs, and counting code points. Each one is spelt out so that it never depends on Go's own idea of Unicode.

package textrules

import "unicode/utf8"

// asciiLower turns `A` to `Z` into `a` to `z` and leaves every other character as it is. Go's strings.ToLower
// knows letters of other scripts, which the rules must not touch.
func asciiLower(text string) string {
	out := []byte(text)
	for i, b := range out {
		if b >= 'A' && b <= 'Z' {
			out[i] = b + 0x20
		}
	}
	return string(out)
}

// trimSpaces removes the spaces (U+0020) and tabs (U+0009) at both ends of a text, and nothing else.
func trimSpaces(text string) string {
	start, end := 0, len(text)
	for start < end && (text[start] == ' ' || text[start] == '\t') {
		start++
	}
	for end > start && (text[end-1] == ' ' || text[end-1] == '\t') {
		end--
	}
	return text[start:end]
}

// codePointLength is the number of code points in a text: how every length in characters is counted.
func codePointLength(text string) int {
	return utf8.RuneCountInString(text)
}

// hasRune reports whether the code point is one of the characters of set. A missing character (-1, what
// charAt returns past either end of a text) is in no set.
func hasRune(set string, r rune) bool {
	if r < 0 {
		return false
	}
	for _, item := range set {
		if item == r {
			return true
		}
	}
	return false
}

// contains reports whether value is an item of list.
func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// charAt is the code point at index i of chars, or -1 when i is outside it (where TypeScript reads `undefined`).
func charAt(chars []rune, i int) rune {
	if i < 0 || i >= len(chars) {
		return -1
	}
	return chars[i]
}
