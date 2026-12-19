// Port of signing/src/text.ts, "CONTACT DETAILS" (SPEC.md 11.6): phone and account numbers, dial codes, email
// addresses, web addresses and social media names written in a text.

package textrules

import (
	"regexp"
	"strings"
)

// ContactKind is what kind of contact detail was found.
type ContactKind string

// The kinds of contact details.
const (
	ContactPhoneOrAccountNumber ContactKind = "phone_or_account_number"
	ContactUSSDCode             ContactKind = "ussd_code"
	ContactEmailAddress         ContactKind = "email_address"
	ContactWebAddress           ContactKind = "web_address"
	ContactSocialHandle         ContactKind = "social_handle"
)

// ContactFinding is one contact detail found in a text.
type ContactFinding struct {
	Kind ContactKind `json:"kind"`
	// Value is the part of the folded text (without its marks) that was found.
	Value string `json:"value"`
}

// ContactAllowances is what the organisation allows in text: contact details as written in the rules, and its
// web domains.
type ContactAllowances struct {
	// Entries are `text.contact_details`, folded, without marks, without the spaces and tabs at their ends.
	Entries []string
	// Domains are hosts allowed as written (`payease.com`) or with every subdomain (`*.payease.com`).
	Domains []string
}

// NewContactAllowances prepares what the rules allow in text. An entry is compared as a text is: folded,
// without marks, and without the spaces and tabs at its ends. domains are `web.domains` as the settings reader
// accepts them, which is in lowercase.
//
// TypeScript: contactAllowances.
//
//	allow := NewContactAllowances([]string{"*737#"}, []string{"payease.com", "*.payease.com"})
func NewContactAllowances(contactDetails, domains []string) *ContactAllowances {
	allow := &ContactAllowances{Entries: make([]string, len(contactDetails)), Domains: append([]string{}, domains...)}
	for i, item := range contactDetails {
		allow.Entries[i] = trimSpaces(withoutMarks(Fold(item)))
	}
	return allow
}

// digitsOf is the ASCII digits of a text, in order.
func digitsOf(value string) string {
	var out []byte
	for i := 0; i < len(value); i++ {
		if value[i] >= '0' && value[i] <= '9' {
			out = append(out, value[i])
		}
	}
	return string(out)
}

// hostPattern is an entry of contact details that is a host name: ASCII labels joined by dots.
var hostPattern = regexp.MustCompile(`^[a-z0-9-]+(\.[a-z0-9-]+)+$`)

func hostAllowed(host string, allow *ContactAllowances) bool {
	for _, item := range allow.Domains {
		if strings.HasPrefix(item, "*.") {
			if strings.HasSuffix(host, item[1:]) {
				return true
			}
		} else if host == item {
			return true
		}
	}
	for _, item := range allow.Entries {
		if hostPattern.MatchString(item) && (host == item || strings.HasSuffix(host, "."+item)) {
			return true
		}
	}
	return false
}

// tlds holds every top-level domain; those of other scripts as a text would hold them once folded. Made by
// buildDerivedTables.
var tlds map[string]bool

// inRange reports whether a run of ASCII digits, read as a number, is from low to high. An empty run is 0, as
// JavaScript's Number(”) is.
func inRange(value string, low, high int) bool {
	trimmed := strings.TrimLeft(value, "0")
	if len(trimmed) > 9 {
		return false
	}
	number := 0
	for i := 0; i < len(trimmed); i++ {
		number = number*10 + int(trimmed[i]-'0')
	}
	return number >= low && number <= high
}

// isDate reports whether groups are a date or a year range: `25-12-2026`, `12.25.2026`, `2026-12-25`,
// `2026-2027`. Then they are not a phone number.
func isDate(groups []string) bool {
	year := func(value string) bool { return len(value) == 4 && inRange(value, 1900, 2100) }
	short := func(value string) bool { return len(value) <= 2 }
	if len(groups) == 2 {
		return year(groups[0]) && year(groups[1])
	}
	if len(groups) != 3 {
		return false
	}
	a, b, c := groups[0], groups[1], groups[2]
	if short(a) && short(b) && year(c) {
		return (inRange(a, 1, 31) && inRange(b, 1, 12)) || (inRange(a, 1, 12) && inRange(b, 1, 31))
	}
	return year(a) && short(b) && short(c) && inRange(b, 1, 12) && inRange(c, 1, 31)
}

// isTime reports whether groups are a time: `8:00`, `08:00`, `23:59:59`; an hour of one or two digits, then
// minutes, then perhaps seconds, joined by colons and nothing else.
func isTime(groups, separators []string) bool {
	if len(groups) != 2 && len(groups) != 3 {
		return false
	}
	hour := groups[0]
	if len(hour) > 2 || !inRange(hour, 0, 23) {
		return false
	}
	for _, group := range groups[1:] {
		if len(group) != 2 || !inRange(group, 0, 59) {
			return false
		}
	}
	for _, separator := range separators {
		if separator != ":" {
			return false
		}
	}
	return true
}

// isDatesAndTimes reports whether groups are a date, a time, or two of them side by side: `2026-12-31 23:59`,
// `08:00-17:00`. The groups are parted into one piece of two or three groups, or into two such pieces; each
// piece is a date or a time, and what stands between the two pieces may be anything a number allows.
func isDatesAndTimes(groups, separators []string) bool {
	piece := func(from, to int) bool {
		return isDate(groups[from:to]) || isTime(groups[from:to], separators[from:to-1])
	}
	sizes := []int{2, 3}
	for _, first := range sizes {
		if first > len(groups) || !piece(0, first) {
			continue
		}
		if first == len(groups) {
			return true
		}
		rest := len(groups) - first
		if (rest == 2 || rest == 3) && piece(first, len(groups)) {
			return true
		}
	}
	return false
}

// wholePart is the groups without a decimal part: `1,500.50` is `1`, `500`; `1500,5` is `1500`.
func wholePart(groups, separators []string) ([]string, []string) {
	if len(groups) >= 2 && len(separators) > 0 {
		last := separators[len(separators)-1]
		tail := groups[len(groups)-1]
		if (last == "." || last == ",") && len(tail) <= 2 && (len(groups) == 2 || last != separators[0]) {
			return groups[:len(groups)-1], separators[:len(separators)-1]
		}
	}
	return groups, separators
}

// grouped reports whether thousands are written in threes after a first group of one to three digits, all with
// the same separator, one of by.
func grouped(groups, separators []string, by []string) bool {
	if len(groups) < 2 {
		return false
	}
	first := groups[0]
	if len(first) > 3 || strings.HasPrefix(first, "0") {
		return false
	}
	if !contains(by, separators[0]) {
		return false
	}
	for _, item := range separators {
		if item != separators[0] {
			return false
		}
	}
	for _, group := range groups[1:] {
		if len(group) != 3 {
			return false
		}
	}
	return true
}

// maxAmountDigits is the most digits a count or an amount holds before its decimal part: a longer number is
// taken for a phone or account number.
const maxAmountDigits = 9

// commaGrouped reports whether a number is a count written with commas, of at most nine digits: `5,000,000`.
func commaGrouped(groups, separators []string) bool {
	wholeGroups, wholeSeparators := wholePart(groups, separators)
	return len(strings.Join(wholeGroups, "")) <= maxAmountDigits && grouped(wholeGroups, wholeSeparators, []string{","})
}

// looksLikeAmount reports whether a number has no leading zero and at most nine digits: in one group, or with
// its thousands in threes.
func looksLikeAmount(groups, separators []string) bool {
	wholeGroups, wholeSeparators := wholePart(groups, separators)
	first := wholeGroups[0]
	if len(strings.Join(wholeGroups, "")) > maxAmountDigits {
		return false
	}
	if len(wholeGroups) == 1 {
		return first == "0" || !strings.HasPrefix(first, "0")
	}
	return grouped(wholeGroups, wholeSeparators, []string{",", ".", " "})
}

// ContactDetails gives the contact details in a text (SPEC.md, "Contact details"), in the order found, each kind
// and value once. The text is folded first and its marks are set aside, so digits of any script, full-width
// forms and letters with accents count. The text is read as it was sent, then as a screen shows it to an eye
// that reads from the left.
//
// TypeScript: contactDetails.
//
//	found := ContactDetails(PrepareText("Call 0803 123 4567 now"), NewContactAllowances(nil, nil))
//	// [{phone_or_account_number "0803 123 4567"}]
func ContactDetails(text *PreparedText, allow *ContactAllowances) []ContactFinding {
	found := []ContactFinding{}
	seen := map[ContactFinding]bool{}
	add := func(kind ContactKind, item string) {
		key := ContactFinding{Kind: kind, Value: item}
		if !seen[key] {
			seen[key] = true
			found = append(found, key)
		}
	}
	contactsIn(text.Folded, allow, add)
	for _, folded := range ordersOf(text).FromLeft {
		contactsIn(folded, allow, add)
	}
	return found
}

// HasWebAddress reports whether a text that a customer wrote holds a web address, with nothing allowed (server SPEC
// 40.4). Only the text as it stands is read, not the orders a screen shows a right-to-left text in. It is read once
// more with a space for every character that isn't ASCII, as many programs end a link where another script begins, and
// that reading may not have an IPv4 address either.
//
//	HasWebAddress("bad。com")   // true
//	HasWebAddress("中bad.com") // true
//	HasWebAddress("192.0.2.7") // true
func HasWebAddress(value string) bool {
	ascii, dot := true, false
	for i := 0; i < len(value); i++ {
		ascii = ascii && value[i] < 0x80
		dot = dot || value[i] == '.'
	}
	if ascii && !dot {
		return false
	}
	found := false
	read := func(folded string) bool {
		contactsIn(folded, nothingAllowed, func(kind ContactKind, _ string) { found = found || kind == ContactWebAddress })
		return found
	}
	folded := withoutMarks(Fold(value))
	parted := strings.Map(func(r rune) rune {
		if r >= 0x80 {
			return ' '
		}
		return r
	}, folded)
	return read(folded) || (parted != folded && read(parted)) || hasIPv4(parted)
}

func isWordByte(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

// hasIPv4 reports whether an ASCII text has an IPv4 address: not a part of a longer number or word, such as a version.
func hasIPv4(text string) bool {
	for at := 0; at < len(text); at++ {
		if at > 0 && (isWordByte(text[at-1]) || text[at-1] == '.' && at > 1 && isWordByte(text[at-2])) {
			continue
		}
		end, groups := at, 0
		for groups < 4 {
			next := pastByte(text, end)
			if next == end {
				break
			}
			groups, end = groups+1, next
			if groups < 4 {
				if end >= len(text) || text[end] != '.' {
					break
				}
				end++
			}
		}
		if groups < 4 || end < len(text) && isWordByte(text[end]) {
			continue
		}
		if end+1 < len(text) && text[end] == '.' && text[end+1] >= '0' && text[end+1] <= '9' {
			continue
		}
		return true
	}
	return false
}

// pastByte is the place after a number from 0 to 255 without a leading zero that starts at at, or at itself.
func pastByte(text string, at int) int {
	end, value := at, 0
	for end < len(text) && end-at < 4 && text[end] >= '0' && text[end] <= '9' {
		value = value*10 + int(text[end]-'0')
		end++
	}
	if value > 255 || end-at > 1 && text[at] == '0' {
		return at
	}
	return end
}

var nothingAllowed = NewContactAllowances(nil, nil)

// placeholderDigits is a placeholder in a number: one past its end, and the digits its value can bring.
type placeholderDigits struct {
	end    int
	digits int
}

// contactsIn finds the contact details of one folded text.
func contactsIn(folded string, allow *ContactAllowances, add func(kind ContactKind, item string)) {
	chars := []rune(withoutMarks(folded))
	length := len(chars)
	get := func(i int) rune { return charAt(chars, i) }
	slice := func(from, to int) string {
		if from < 0 {
			from = 0
		}
		if to > length {
			to = length
		}
		if from >= to {
			return ""
		}
		return string(chars[from:to])
	}
	allowedText := func(item string) bool { return contains(allow.Entries, item) }
	// Positions already explained as part of an email, a web address or a dial code
	taken := make([]bool, length)
	take := func(from, to int) {
		for j := from; j < to && j < length; j++ {
			if j >= 0 {
				taken[j] = true
			}
		}
	}
	isLocal := func(char rune) bool { return isAsciiWord(char) || hasRune("._%+-", char) }
	// A label of a host: ASCII letters, digits and hyphens, or letters of another script
	isLabel := func(char rune) bool { return isAsciiWord(char) || char == '-' || (char >= 0x80 && isWordChar(char)) }
	// A host starting at `from`: labels joined by dots
	host := func(from int) (int, []string) {
		var labels []string
		at := from
		for {
			start := at
			for isLabel(get(at)) {
				at++
			}
			if at == start {
				break
			}
			labels = append(labels, slice(start, at))
			if get(at) == '.' && isLabel(get(at+1)) {
				at++
			} else {
				break
			}
		}
		return at, labels
	}
	isSpace := func(char rune) bool { return hasRune(Spaces, char) || hasRune(LineBreaks, char) }
	untilSpace := func(from int) int {
		at := from
		for at < length && at-from < 200 && !isSpace(chars[at]) {
			at++
		}
		return at
	}

	// Email addresses
	for i := 0; i < length; i++ {
		if chars[i] != '@' {
			continue
		}
		start := i
		for isLocal(get(start - 1)) {
			start--
		}
		end, labels := host(i + 1)
		if start == i || len(labels) < 2 {
			continue
		}
		last := labels[len(labels)-1]
		if !(isLetters(last, 2) || tlds[last]) {
			continue
		}
		item := slice(start, end)
		take(start, end)
		if !allowedText(item) {
			add(ContactEmailAddress, item)
		}
	}

	// Web addresses: a scheme, "www.", or a host that ends in a top-level domain
	for i := 0; i < length; i++ {
		if taken[i] {
			continue
		}
		before := get(i - 1)
		if chars[i] == ':' && get(i+1) == '/' && get(i+2) == '/' && isLetter(before) {
			start := i
			for {
				char := get(start - 1)
				if !(isAsciiWord(char) || char == '+' || char == '.' || char == '-') {
					break
				}
				start--
			}
			end := untilSpace(i + 3)
			_, labels := host(i + 3)
			take(start, end)
			if !(slice(start, i) == "https" && len(labels) >= 2 && hostAllowed(strings.Join(labels, "."), allow)) {
				add(ContactWebAddress, slice(start, end))
			}
			i = end
			continue
		}
		// A dot before it hides nothing: ".evil.com" is looked at like "evil.com"
		if !isLabel(chars[i]) || isLabel(before) || before == '@' {
			continue
		}
		targetEnd, labels := host(i)
		last := labels[len(labels)-1]
		path := get(targetEnd) == '/'
		// "5.am" and "10.pm" are times of day, and the only numbers before a top-level domain that are no address
		hour := len(labels) == 2 && isDigits(labels[0], 1, 2) && (last == "am" || last == "pm")
		isAddress := len(labels) >= 2 && !hour && !isLabel(get(targetEnd)) && (labels[0] == "www" || tlds[last])
		if isAddress {
			end := targetEnd
			if path {
				end = untilSpace(targetEnd)
			}
			take(i, end)
			if !hostAllowed(strings.Join(labels, "."), allow) {
				add(ContactWebAddress, slice(i, end))
			}
		}
		i = max(i, targetEnd-1)
	}

	// Handles: "@name" that isn't the middle of an email address
	for i := 0; i < length; i++ {
		if chars[i] != '@' || taken[i] || isAsciiWord(get(i-1)) {
			continue
		}
		end := i + 1
		for isAsciiWord(get(end)) || get(end) == '_' || get(end) == '.' {
			end++
		}
		for end > i+1 && get(end-1) == '.' {
			end--
		}
		if end-i-1 < 3 {
			continue
		}
		item := slice(i, end)
		if !allowedText(item) {
			add(ContactSocialHandle, item)
		}
	}

	// Letters written for digits inside a run of digits: "O8O3 l23 4567"
	digits := append([]rune(nil), chars...)
	isDigitLetter := func(char rune) bool {
		_, ok := DigitLetters[char]
		return ok
	}
	for i := 0; i < length; {
		if !isDigit(chars[i]) && !isDigitLetter(chars[i]) {
			i++
			continue
		}
		end := i
		real := 0
		for end < length && (isDigit(chars[end]) || isDigitLetter(chars[end])) {
			if isDigit(chars[end]) {
				real++
			}
			end++
		}
		if end-i >= 3 && real >= 1 && real < end-i && !isAsciiWord(get(i-1)) && !isAsciiWord(get(end)) {
			for j := i; j < end; j++ {
				if read, ok := DigitLetters[chars[j]]; ok {
					digits[j] = read
				}
			}
		}
		i = end
	}
	digitAt := func(i int) rune { return charAt(digits, i) }

	// Dial codes: *123#, *123*4*5#, #123#, with spaces or without ("* 901 #"), and with letters read as digits
	pastSpaces := func(from int) int {
		at := from
		for get(at) >= 0 && hasRune(Spaces, get(at)) {
			at++
		}
		return at
	}
	for i := 0; i < length; i++ {
		if (chars[i] != '*' && chars[i] != '#') || taken[i] {
			continue
		}
		at := i
		spaced := false
		for {
			from := pastSpaces(at + 1)
			to := from
			for isDigit(digitAt(to)) {
				to++
			}
			sign := pastSpaces(to)
			if to == from || (get(sign) != '*' && get(sign) != '#') {
				break
			}
			if from != at+1 || sign != to {
				spaced = true
			}
			at = sign
		}
		// A code ends with "#". Written with spaces, it is one only when no letter or digit follows it
		if at == i || get(at) != '#' || (spaced && isAsciiWord(get(at+1))) {
			continue
		}
		item := slice(i, at+1)
		take(i, at+1)
		if !allowedText(item) {
			add(ContactUSSDCode, item)
		}
		i = at
	}

	// Where a placeholder starts, with its end and the digits its value can bring
	filled := map[int]placeholderDigits{}
	for i := 0; i < length; i++ {
		if chars[i] != '{' {
			continue
		}
		end, name, ok := placeholderAt(chars, i)
		if !ok {
			continue
		}
		if brings := PlaceholderValues[name].Digits; brings > 0 {
			filled[i] = placeholderDigits{end: end, digits: brings}
		}
		i = end - 1
	}
	isFilled := func(i int) bool {
		_, ok := filled[i]
		return ok
	}

	// Phone and account numbers: 7 or more digits, alone or in groups. Between two groups of a number a
	// paragraph separator is a sign like any other, not a line break: a screen that draws nothing for it shows
	// the groups together
	isLineBreak := func(char rune) bool { return char >= 0 && char != paragraph && hasRune(LineBreaks, char) }
	report := func(from, end int, groups, separators []string, plus, brackets bool, brought []int) {
		all := strings.Join(groups, "")
		values := 0
		for _, item := range brought {
			values += item
		}
		if len(all)+values < 7 {
			return
		}
		for j := from; j < end; j++ {
			if j >= 0 && j < length && taken[j] {
				return
			}
		}
		if values > 0 {
			// A number that a value is part of: the value may be any digits, so no shape excuses it. A
			// placeholder by itself is no number. Nor are two groups that are each a name or a year
			// ("{campaign_name} 2026"): a name brings two digits or a year of its own, and two years are a date
			pair := len(groups) == 2
			for index, group := range groups {
				if !pair {
					break
				}
				if brought[index] > 0 {
					pair = brought[index] <= 4
				} else {
					pair = len(group) == 4 && inRange(group, 1900, 2100)
				}
			}
			if len(groups) >= 2 && !pair {
				add(ContactPhoneOrAccountNumber, slice(from, end))
			}
			return
		}
		if !plus && !brackets {
			if commaGrouped(groups, separators) || isDatesAndTimes(groups, separators) {
				return
			}
			if looksLikeAmount(groups, separators) && isAmount(chars, from, end) {
				return
			}
		}
		for _, item := range allow.Entries {
			if number := digitsOf(item); len(number) >= 7 && number == all {
				return
			}
		}
		add(ContactPhoneOrAccountNumber, slice(from, end))
	}
	for i := 0; i < length; i++ {
		if !isFilled(i) && (!isDigit(digitAt(i)) || isDigit(digitAt(i-1))) {
			continue
		}
		plus := get(i-1) == '+'
		var groups, separators []string
		var starts, ends, valuesOf []int
		var lineBreakAfter, bracketAfter []bool
		// The digits that the values of the placeholders in this number can bring, in all
		values := 0
		at := i
		for {
			start := at
			value, hasValue := filled[at]
			if hasValue {
				at = value.end
				groups = append(groups, "")
				valuesOf = append(valuesOf, value.digits)
				values += value.digits
			} else {
				for isDigit(digitAt(at)) {
					at++
				}
				groups = append(groups, string(digits[start:at]))
				valuesOf = append(valuesOf, 0)
			}
			starts = append(starts, start)
			ends = append(ends, at)
			// What may stand between two groups: any run of spaces, at most one line break, and at most
			// NumberSigns other characters that are no letters, no digits and no currency signs. A letter that is
			// drawn as a dash or a dot is a sign here
			next := at
			others := 0
			breaks := 0
			for ; next < length; next++ {
				char := chars[next]
				if hasRune(Spaces, char) {
					continue
				}
				if isLineBreak(char) {
					if !(char == '\n' && get(next-1) == '\r') {
						breaks++
					}
					if breaks > 1 {
						break
					}
					continue
				}
				if (isWordChar(char) && !hasRune(NumberDashes, char)) || hasRune(CurrencySigns, char) || isFilled(next) || others == NumberSigns {
					break
				}
				others++
			}
			// A placeholder stands for digits: it joins the group next to it with or without anything between them
			touching := hasValue || isFilled(next)
			if (next == at && !touching) || breaks > 1 || !(isDigit(digitAt(next)) || isFilled(next)) {
				break
			}
			between := chars[at:next]
			bracketAfter = append(bracketAfter, runeIn(between, '(') || runeIn(between, ')'))
			// One separator character is itself; a run of spaces and line breaks is a space; anything else is
			// kept whole
			separator := string(between)
			if !(len(between) == 1 && !isLineBreak(between[0])) {
				blank := true
				for _, item := range between {
					if !hasRune(Spaces, item) && !isLineBreak(item) {
						blank = false
					}
				}
				if blank {
					separator = " "
				}
			}
			separators = append(separators, separator)
			lineBreakAfter = append(lineBreakAfter, breaks > 0)
			at = next
		}
		from := i
		if plus {
			from = i - 1
		}
		end := ends[len(ends)-1]
		i = end - 1
		total := len(strings.Join(groups, "")) + values
		anyBreak := false
		for _, item := range lineBreakAfter {
			anyBreak = anyBreak || item
		}
		anyBracket := func(items []bool) bool {
			for _, item := range items {
				if item {
					return true
				}
			}
			return false
		}
		if total >= 10 || !anyBreak {
			report(from, end, groups, separators, plus, anyBracket(bracketAfter), valuesOf)
			continue
		}
		// A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by
		// itself, with the brackets that stand between its own groups
		first := 0
		for j := 0; j <= len(separators); j++ {
			if j < len(separators) && !lineBreakAfter[j] {
				continue
			}
			// A "+" directly before a line's first group belongs to that line's part, as it does to a number
			partStart := starts[first]
			partPlus := plus
			if first != 0 {
				partPlus = get(partStart-1) == '+'
			}
			partFrom := partStart
			if partPlus {
				partFrom = partStart - 1
			}
			report(partFrom, ends[j], groups[first:j+1], separators[first:j], partPlus, anyBracket(bracketAfter[first:j]), valuesOf[first:j+1])
			first = j + 1
		}
	}
}

// isLetters reports whether a text is at least `least` characters, all `a` to `z`.
func isLetters(text string, least int) bool {
	if len(text) < least {
		return false
	}
	for i := 0; i < len(text); i++ {
		if text[i] < 'a' || text[i] > 'z' {
			return false
		}
	}
	return true
}

// isDigits reports whether a text is from `least` to `most` characters, all `0` to `9`.
func isDigits(text string, least, most int) bool {
	if len(text) < least || len(text) > most {
		return false
	}
	for i := 0; i < len(text); i++ {
		if text[i] < '0' || text[i] > '9' {
			return false
		}
	}
	return true
}

// isAmount reports whether the number from `from` to `to` stands right after or right before a currency sign or
// word, with at most one space between. A word of CurrencyPrefixes counts only straight before the digits.
func isAmount(chars []rune, from, to int) bool {
	before := from - 1
	spaced := charAt(chars, before) == ' '
	if spaced {
		before--
	}
	sign := charAt(chars, before)
	if hasRune(CurrencySigns, sign) {
		return true
	}
	if isLetter(sign) {
		start := before
		for isLetter(charAt(chars, start-1)) {
			start--
		}
		if !isDigit(charAt(chars, start-1)) {
			word := string(chars[start : before+1])
			if contains(CurrencyWords, word) || (!spaced && contains(CurrencyPrefixes, word)) {
				return true
			}
		}
	}
	after := to
	if charAt(chars, after) == ' ' {
		after++
	}
	next := charAt(chars, after)
	if hasRune(CurrencySigns, next) {
		return true
	}
	if isLetter(next) {
		end := after
		for isLetter(charAt(chars, end)) {
			end++
		}
		if !isDigit(charAt(chars, end)) && contains(CurrencyWords, string(chars[after:end])) {
			return true
		}
	}
	return false
}
