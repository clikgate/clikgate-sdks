// Port of signing/src/text.ts, "WORDS" and "LIST ENTRIES" (SPEC.md 11.3 "Words"): how a folded text is cut into
// words, the readings of one text, and how the entries of a word list are prepared and matched.

package textrules

import (
	"sort"
	"strings"
)

// isAsciiWord reports whether the character is `a` to `z` or `0` to `9`.
func isAsciiWord(char rune) bool {
	return (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')
}

// isDigit reports whether the character is `0` to `9`.
func isDigit(char rune) bool { return char >= '0' && char <= '9' }

// isLetter reports whether the character is `a` to `z`.
func isLetter(char rune) bool { return char >= 'a' && char <= 'z' }

// paragraph is the paragraph separator: a line break for the words of a text, and a sign between the groups of
// a number.
const paragraph rune = 0x2029

// What ends a sentence part between two words: directly after the word before (nothing but spaces and line
// breaks between), or after something else; and whether a question mark is among it.
const (
	endsDirect         = 1
	endsDirectQuestion = 2
	endsOther          = 4
	endsOtherQuestion  = 8
)

// isWordChar reports whether a character of a folded text is part of a word: an ASCII letter or digit, or a
// character from U+0080 that isn't a separator. A missing character (-1) is none.
func isWordChar(char rune) bool {
	if char < 0 {
		return false
	}
	if char < 0x80 {
		return isAsciiWord(char)
	}
	return !InRanges(char, Separators)
}

// token is one word of a reading of a text.
type token struct {
	// raw is the word as folded, marks included.
	raw string
	// bare is the word without its marks.
	bare string
	// key is bare with look-alike signs and digits read as letters.
	key string
	// single: one ASCII letter or digit.
	single bool
	// breakBefore: a sentence part ended between the word before and this one.
	breakBefore bool
	// ends is what stands between the word before and this one that ends a sentence part (the ends… flags).
	// Kept so that a reading that joins single letters into a word can ask again which ends hold.
	ends int
	// commaBefore: a comma stands between the word before and this one.
	commaBefore bool
	// question: the sentence part this word is in ends with a question mark.
	question bool
	// placeholder is the name of the placeholder this word is ("" for a word of the text).
	placeholder string
	// offset is how many word characters of the text stand before this word (a placeholder counts as one).
	offset int
	// size is how many word characters the word has (a placeholder: one).
	size int
	// pauseBefore: something that parts what is said, and is no comma and no sentence end, stands before it.
	pauseBefore bool
	// cut: the first reading of the same order has no word that starts here with as many characters.
	cut bool
}

// reading is the words of a text as one way of reading cuts it, with what ends a sentence part after the last
// word (TypeScript keeps that in the TAILS map).
type reading struct {
	tokens []token
	tail   int
}

// isOpenWord reports whether the word at i of stream is one that never ends a sentence.
func isOpenWord(stream []token, i int) bool {
	if i < 0 || i >= len(stream) {
		return false
	}
	item := &stream[i]
	return item.placeholder == "" && contains(OpenWords, item.bare)
}

// placeholderAt finds the placeholder that starts at `at` (`{`, one of the five names, `}`): one past its `}`
// and its name.
func placeholderAt(chars []rune, at int) (end int, name string, ok bool) {
	if charAt(chars, at) != '{' {
		return 0, "", false
	}
	for _, name := range Placeholders {
		size := len(name) // the names are ASCII: one byte is one code point
		if charAt(chars, at+size+1) != '}' {
			continue
		}
		same := true
		for i := 0; i < size && same; i++ {
			same = charAt(chars, at+1+i) == rune(name[i])
		}
		if same {
			return at + size + 2, name, true
		}
	}
	return 0, "", false
}

// isForeign reports whether a character is a word character from U+0080 that isn't a mark: a letter or a digit
// that folding left in its own script.
func isForeign(char rune) bool {
	return char >= 0x80 && !InRanges(char, Separators) && !isMark(char)
}

// tokens cuts a folded text into its words, with what stands between them.
//   - A word is a run of ASCII letters and digits and of characters from U+0080 that aren't in Separators.
//   - With keepSigns, a run of InnerSigns with an ASCII letter or digit on both sides is part of the word.
//   - A sentence part ends at a character of ClauseEnds that doesn't have a word character directly on both
//     sides, and at a blank line. One line break is a space.
//   - With latin (the Latin reading): a word also ends where an ASCII letter or digit meets a letter of another
//     script, and a word of one such letter is no word.
//   - A placeholder (`{campaign_name}`) is one word, which matches no entry.
//   - With digits: a word also ends where a letter and a digit meet (`enter0your` is three words).
//   - A character of Pauses ends a sentence part only as the first character of its line. And nothing ends a
//     sentence part directly after a word of OpenWords, with only spaces and line breaks between.
func tokens(folded string, keepSigns, latin, digits bool) reading {
	chars := []rune(folded)
	var out []token
	var current []rune
	foreign := false
	pendingBreak := false
	pendingComma := false
	pendingPause := false
	ends := 0
	clauseStart := 0
	lineBreaks := 0
	// Whether the last character of the word being read that is no mark was a digit (only when haveDigit)
	haveDigit := false
	lastDigit := false
	// True until the first character of a line that is no space
	lineStart := true
	// True while nothing but spaces has been met since the last word
	afterWord := false
	// The word characters met so far, and how many stood before the word being read
	seen := 0
	wordStart := 0
	flush := func() {
		if len(current) == 0 {
			return
		}
		raw := string(current)
		bare := withoutMarks(raw)
		length := codePointLength(bare)
		if bare != "" && !(latin && foreign && length == 1) {
			if pendingBreak {
				clauseStart = len(out)
			}
			first := len(out) == 0
			item := token{
				raw:         raw,
				bare:        bare,
				key:         skeleton(bare),
				single:      len(bare) == 1 && isAsciiWord(rune(bare[0])),
				breakBefore: pendingBreak && !first,
				commaBefore: pendingComma && !first,
				offset:      wordStart,
				size:        seen - wordStart,
				pauseBefore: pendingPause && !first,
			}
			if !first {
				item.ends = ends
			}
			out = append(out, item)
			pendingBreak = false
			pendingComma = false
			pendingPause = false
			ends = 0
			afterWord = true
		} else {
			// A word that is left out stands between its neighbours like a sign
			afterWord = false
			pendingPause = true
		}
		current = current[:0]
		haveDigit = false
	}
	for i := 0; i < len(chars); i++ {
		char := chars[i]
		if char == '{' {
			if end, name, ok := placeholderAt(chars, i); ok {
				flush()
				word := "{" + name + "}"
				if pendingBreak {
					clauseStart = len(out)
				}
				first := len(out) == 0
				item := token{
					raw:         word,
					bare:        word,
					key:         word,
					breakBefore: pendingBreak && !first,
					commaBefore: pendingComma && !first,
					placeholder: name,
					offset:      seen,
					size:        1,
					pauseBefore: pendingPause && !first,
				}
				if !first {
					item.ends = ends
				}
				out = append(out, item)
				seen++
				pendingBreak = false
				pendingComma = false
				pendingPause = false
				ends = 0
				lineBreaks = 0
				lineStart = false
				afterWord = false
				i = end - 1
				continue
			}
		}
		if isWordChar(char) {
			if latin && !isMark(char) {
				other := isForeign(char)
				if len(current) > 0 && other != foreign {
					flush()
				}
				foreign = other
			}
			if digits && !isMark(char) {
				// A letter after a digit, or a digit after a letter, starts a new word
				now := isDigit(char)
				if len(current) > 0 && haveDigit && lastDigit != now {
					flush()
				}
				haveDigit = true
				lastDigit = now
			}
			if len(current) == 0 {
				wordStart = seen
			}
			seen++
			current = append(current, char)
			lineBreaks = 0
			lineStart = false
			continue
		}
		if keepSigns && hasRune(InnerSigns, char) && isAsciiWord(charAt(chars, i-1)) {
			end := i
			for hasRune(InnerSigns, charAt(chars, end)) {
				end++
			}
			if isAsciiWord(charAt(chars, end)) {
				current = append(current, chars[i:end]...)
				i = end - 1
				continue
			}
		}
		flush()
		// The last word is one that never ends a sentence, and nothing but spaces and line breaks came after it
		direct := afterWord
		open := direct && isOpenWord(out, len(out)-1)
		endFlag := endsOther
		if direct {
			endFlag = endsDirect
		}
		if hasRune(LineBreaks, char) {
			// A carriage return and its line feed are one line break
			if !(char == '\n' && charAt(chars, i-1) == '\r') {
				lineBreaks++
			}
			if lineBreaks >= 2 {
				ends |= endFlag
			}
			if lineBreaks >= 2 && !open {
				pendingBreak = true
			}
			// One line break is a space for a request ("Enter your", new line, "PIN"), and parts what is said for
			// an excuse
			pendingPause = true
			lineStart = true
			continue
		}
		if hasRune(Spaces, char) {
			continue
		}
		lineBreaks = 0
		afterWord = false
		between := isWordChar(charAt(chars, i-1)) && isWordChar(charAt(chars, i+1))
		if hasRune(Pauses, char) {
			// A hyphen, a dash or a bullet starts an item of a list at the start of a line, and is a pause anywhere else
			if lineStart {
				ends |= endFlag
			}
			if lineStart && !open {
				pendingBreak = true
			}
			// Between two words that it does not join ("re-enter"), it parts what is said
			if !between {
				pendingPause = true
			}
			lineStart = false
			continue
		}
		lineStart = false
		ellipsis := char == '.' && (charAt(chars, i-1) == '.' || charAt(chars, i+1) == '.')
		// Directly between two word characters a mark ends nothing (`3.5`, `your.pin`)
		ending := hasRune(ClauseEnds, char) && !between && !ellipsis
		question := hasRune(QuestionMarks, char)
		if ending {
			ends |= endFlag
			if question {
				if direct {
					ends |= endsDirectQuestion
				} else {
					ends |= endsOtherQuestion
				}
			}
		}
		switch {
		case ending && !open:
			pendingBreak = true
			if question {
				for j := clauseStart; j < len(out); j++ {
					out[j].question = true
				}
			}
		case hasRune(Commas, char):
			pendingComma = true
		case !hasRune(Quotes, char) && !(between && hasRune(WordJoiners, char)):
			// Anything else that stands between two words parts what is said: a mark that ends nothing, a colon,
			// a bracket, a symbol. A request is read across it, an excuse is not. A quotation mark parts nothing,
			// and neither does a colon or a slash inside a word (`12:30`, `and/or`)
			pendingPause = true
		}
	}
	flush()
	return reading{tokens: out, tail: ends}
}

// settle says again where the sentence parts of a reading end, from what stands between its words: for a
// reading whose words are not the ones the text was cut into. `y.o.u.r.` joined of its letters is `your`, after
// which nothing ends a sentence part.
func settle(stream []token, tail int) {
	start := 0
	asked := func(from, to int) {
		for j := from; j < to; j++ {
			stream[j].question = true
		}
	}
	for i := range stream {
		item := &stream[i]
		item.question = false
		if i == 0 {
			item.breakBefore = false
			continue
		}
		open := isOpenWord(stream, i-1)
		// An end directly after a word that never ends a sentence ends nothing, and parts what is said
		if item.ends&endsDirect != 0 && open {
			item.pauseBefore = true
		}
		item.breakBefore = item.ends&endsOther != 0 || (item.ends&endsDirect != 0 && !open)
		if !item.breakBefore {
			continue
		}
		if item.ends&endsOtherQuestion != 0 || (item.ends&endsDirectQuestion != 0 && !open) {
			asked(start, i)
		}
		start = i
	}
	if tail&endsOtherQuestion != 0 || (tail&endsDirectQuestion != 0 && !isOpenWord(stream, len(stream)-1)) {
		asked(start, len(stream))
	}
}

// joinedSingles is the same words with every run of two or more single-character words joined into one
// (`p i n`, `o.t.p`); false when there is no such run.
func joinedSingles(plain reading) (reading, bool) {
	var out []token
	var run []token
	joined := false
	flush := func() {
		if len(run) >= 2 {
			first := run[0]
			last := run[len(run)-1]
			var raw, bare strings.Builder
			for _, item := range run {
				raw.WriteString(item.raw)
				bare.WriteString(item.bare)
			}
			item := first
			item.raw = raw.String()
			item.bare = bare.String()
			item.key = skeleton(item.bare)
			item.single = false
			item.size = last.offset + last.size - first.offset
			out = append(out, item)
			joined = true
		} else {
			out = append(out, run...)
		}
		run = nil
	}
	for _, item := range plain.tokens {
		if item.single {
			run = append(run, item)
		} else {
			flush()
			out = append(out, item)
		}
	}
	flush()
	if !joined {
		return reading{}, false
	}
	// The words of this reading are its own: which sentence ends hold is asked of them
	settle(out, plain.tail)
	return reading{tokens: out, tail: plain.tail}, true
}

// readingsOf adds the readings of one folded text: with the signs inside words kept and as separators, each with
// single characters joined.
func readingsOf(folded string, latin bool, into []reading) []reading {
	kept := tokens(folded, true, latin, false)
	base := []reading{kept}
	signs := false
	lettersAndDigits := false
	for _, item := range kept.tokens {
		if strings.ContainsAny(item.raw, InnerSigns) {
			signs = true
		}
		if item.placeholder == "" && hasDigitByte(item.bare) && hasNonDigit(item.bare) {
			lettersAndDigits = true
		}
	}
	if signs {
		base = append(base, tokens(folded, false, latin, false))
	}
	// A word of letters and digits is also read with a word ending wherever the two meet ("enter0your")
	if lettersAndDigits {
		base = append(base, tokens(folded, false, latin, true))
	}
	for _, stream := range base {
		into = append(into, stream)
		if joined, ok := joinedSingles(stream); ok {
			into = append(into, joined)
		}
	}
	return into
}

// hasDigitByte reports whether a text holds `0` to `9`.
func hasDigitByte(text string) bool {
	for _, char := range text {
		if isDigit(char) {
			return true
		}
	}
	return false
}

// hasNonDigit reports whether a text holds a character that is not `0` to `9`.
func hasNonDigit(text string) bool {
	for _, char := range text {
		if !isDigit(char) {
			return true
		}
	}
	return false
}

// hasForeign reports whether a folded text holds a letter or a digit of a script other than the Latin one.
func hasForeign(folded string) bool {
	for _, char := range folded {
		if char >= 0x80 && isForeign(char) {
			return true
		}
	}
	return false
}

// PreparedText is a text folded once, for the three rules that look at it. It keeps the readings it has made,
// so one PreparedText must not be used by two goroutines at the same time.
type PreparedText struct {
	// Value is the text as it was sent.
	Value string
	// Folded is the text folded (Fold).
	Folded string
	// Direction is what the text does with the order it is shown in.
	Direction TextDirection
	// FoldedLength is the number of code points of the folded text.
	FoldedLength int

	streams  []reading
	families []string
	firsts   map[string]int
	orders   *DisplayOrders
}

// PrepareText folds a text once for the rules that look at it.
//
// TypeScript: prepareText.
//
//	text := PrepareText("Enter your PIN")
//	found := SecretRequests(text, rules, NewWordList(nil, nil))
func PrepareText(value string) *PreparedText {
	folded := Fold(value)
	return &PreparedText{
		Value:        value,
		Folded:       folded,
		Direction:    TextDirectionOf(value),
		FoldedLength: codePointLength(folded),
		firsts:       map[string]int{},
	}
}

// streamsOf gives every way a text's words are read (SPEC.md, "Readings"):
//   - as the text was sent: with InnerSigns between letters as letters, and as separators when that differs;
//     each of those with runs of single characters joined, when there are any;
//   - the same in the Latin reading, for a text that holds a letter of another script;
//   - for a text with right-to-left characters, the same for every order a screen shows it in: the orders an eye
//     reads from the left in the Latin reading, the orders an eye reads from the right in full.
func streamsOf(text *PreparedText) []reading {
	if text.streams != nil {
		return text.streams
	}
	var streams []reading
	// Which order of the text each reading reads: the same words stand at the same place in every reading of
	// one order
	var families []string
	read := func(folded string, latin bool, family string) {
		streams = readingsOf(folded, latin, streams)
		for len(families) < len(streams) {
			families = append(families, family)
		}
	}
	mixed := text.Direction == DirectionMixed
	type form struct {
		folded string
		orders *DisplayOrders
	}
	forms := []form{{folded: text.Folded}}
	if mixed {
		forms[0].orders = ordersOf(text)
	}
	// The same text with its glued words set apart: at a capital, and where an invisible character stands
	apart := CapitalsApart(text.Value)
	foldedApart := FoldApart(apart)
	if foldedApart != text.Folded {
		item := form{folded: foldedApart}
		if mixed {
			orders := foldedOrders(apart, true)
			item.orders = &orders
		}
		forms = append(forms, item)
	}
	for _, item := range forms {
		read(item.folded, false, "sent")
		if item.orders != nil {
			for index, folded := range item.orders.FromLeft {
				read(folded, true, "left "+itoa(index))
			}
			for index, folded := range item.orders.FromRight {
				read(folded, false, "right "+itoa(index))
			}
		} else if hasForeign(item.folded) {
			read(item.folded, true, "sent")
		}
	}
	// The first reading of each order says which words a reader sees: a word of a later reading that it doesn't
	// cut the same way was made by that reading
	type place struct{ offset, size int }
	firsts := map[string]int{}
	cuts := map[string]map[place]bool{}
	for index := range streams {
		family := families[index]
		seen, ok := cuts[family]
		if !ok {
			seen = map[place]bool{}
			for _, item := range streams[index].tokens {
				seen[place{item.offset, item.size}] = true
			}
			cuts[family] = seen
			firsts[family] = index
			continue
		}
		for i := range streams[index].tokens {
			item := &streams[index].tokens[i]
			if !seen[place{item.offset, item.size}] {
				item.cut = true
			}
		}
	}
	if streams == nil {
		streams = []reading{}
	}
	text.streams = streams
	text.families = families
	text.firsts = firsts
	return streams
}

// itoa writes a small non-negative number in decimal.
func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	var digits []byte
	for value > 0 {
		digits = append([]byte{byte('0' + value%10)}, digits...)
		value /= 10
	}
	return string(digits)
}

// foldedOrders gives the orders a screen shows a text in, each folded.
func foldedOrders(value string, apart bool) DisplayOrders {
	orders := DisplayOrdersOf(value)
	out := DisplayOrders{FromLeft: make([]string, len(orders.FromLeft)), FromRight: make([]string, len(orders.FromRight))}
	for i, item := range orders.FromLeft {
		out.FromLeft[i] = foldText(item, apart)
	}
	for i, item := range orders.FromRight {
		out.FromRight[i] = foldText(item, apart)
	}
	return out
}

// ordersOf gives the orders a screen shows a text in, each folded; empty for a text without right-to-left
// characters.
func ordersOf(text *PreparedText) *DisplayOrders {
	if text.orders == nil {
		orders := DisplayOrders{}
		if text.Direction == DirectionMixed {
			orders = foldedOrders(text.Value, false)
		}
		text.orders = &orders
	}
	return text.orders
}

// LIST ENTRIES

// entryKind says how a list entry is matched.
type entryKind int

const (
	// kindLoose: matched whatever accents its word carries, with look-alikes read as letters.
	kindLoose entryKind = iota
	// kindExact: written with a leading `=`; matched only with exactly its own marks.
	kindExact
	// kindUnspaced: in a script written without spaces; looked for anywhere in a text.
	kindUnspaced
)

// entry is a prepared entry of a word list.
type entry struct {
	// written is the entry as it was written (reported in refusals), without a leading `=` and without the
	// spaces and tabs at its ends.
	written string
	kind    entryKind
	// raws are the entry's words as folded, marks included (what an exact entry is compared by).
	raws []string
	// bares are the same without marks (what an excuse word is compared by).
	bares []string
	// keys are the same with look-alikes read as letters (what a request, secret or blocked word is compared by).
	keys []string
	// run is, for an unspaced entry, the entry's words run together, without marks.
	run string
}

func (item *entry) listKind() entryKind { return item.kind }
func (item *entry) listRaws() []string  { return item.raws }
func (item *entry) listKeys() []string  { return item.keys }

// newEntry prepares a list entry: exact with a leading `=`; unspaced in a script written without spaces; loose
// otherwise. Nil when the entry has no word.
func newEntry(written string) *entry {
	exact := strings.HasPrefix(written, "=")
	shown := written
	if exact {
		shown = written[1:]
	}
	shown = trimSpaces(shown)
	folded := Fold(shown)
	words := tokens(folded, true, false, false).tokens
	if len(words) == 0 {
		return nil
	}
	item := &entry{written: shown, kind: kindLoose}
	for _, word := range words {
		item.raws = append(item.raws, word.raw)
		item.bares = append(item.bares, word.bare)
		item.keys = append(item.keys, word.key)
	}
	if exact {
		item.kind = kindExact
		return item
	}
	for _, char := range folded {
		if InRanges(char, UnspacedScripts) {
			item.kind = kindUnspaced
			item.run = strings.Join(item.bares, "")
			break
		}
	}
	return item
}

// entries prepares a list, each entry once.
func entries(items []string) []*entry {
	seen := map[string]bool{}
	var out []*entry
	for _, written := range items {
		item := newEntry(written)
		if item == nil {
			continue
		}
		words := item.keys
		if item.kind == kindExact {
			words = item.raws
		}
		key := itoa(int(item.kind)) + ":" + strings.Join(words, " ")
		if !seen[key] {
			seen[key] = true
			out = append(out, item)
		}
	}
	return out
}

// spacedEntries prepares a list without its unspaced entries (TypeScript: `several`).
func spacedEntries(items []string) []*entry {
	var out []*entry
	for _, item := range entries(items) {
		if item.kind != kindUnspaced {
			out = append(out, item)
		}
	}
	return out
}

// anyWords reports whether a word is a placeholder whose value may be any few words (a name), as opposed to an
// amount or the app's own count.
func anyWords(item *token) bool {
	return item.placeholder != "" && PlaceholderValues[item.placeholder].Words
}

// plural reports whether key is want with a final `s` or `es`.
func plural(key, want string) bool {
	if len(key) <= len(want) || !strings.HasPrefix(key, want) {
		return false
	}
	if len(key) == len(want)+1 {
		return strings.HasSuffix(key, "s")
	}
	return len(key) == len(want)+2 && strings.HasSuffix(key, "es")
}

// wordsEnd is one past the last word when the words of an entry stand at `at`, inside one sentence part; else
// -1. A loose word matches a text word with the same letters once marks are set aside and look-alikes are read
// as letters; it may also be two neighbouring text words run together (`pass word`), or three when the middle
// one is short (`pass wo rd`). With noun, a final `s` or `es` on the text word is allowed. An exact word
// matches only itself, marks included.
func wordsEnd(stream []token, at int, item *entry, noun bool, index int) int {
	if index == len(item.keys) {
		return at
	}
	if at < 0 || at >= len(stream) {
		return -1
	}
	current := &stream[at]
	if index > 0 && current.breakBefore {
		return -1
	}
	// A placeholder whose value may be any words stands for any one word of an entry of several words
	if current.placeholder != "" {
		if len(item.keys) >= 2 && anyWords(current) {
			return wordsEnd(stream, at+1, item, noun, index+1)
		}
		return -1
	}
	if item.kind == kindExact {
		if current.raw == item.raws[index] {
			return wordsEnd(stream, at+1, item, noun, index+1)
		}
		return -1
	}
	want := item.keys[index]
	if current.key == want || (noun && plural(current.key, want)) {
		if end := wordsEnd(stream, at+1, item, noun, index+1); end >= 0 {
			return end
		}
	}
	if at+1 < len(stream) {
		next := &stream[at+1]
		if !next.breakBefore && !next.commaBefore && next.placeholder == "" {
			key := current.key + next.key
			if key == want || (noun && plural(key, want)) {
				if end := wordsEnd(stream, at+2, item, noun, index+1); end >= 0 {
					return end
				}
			}
			// Three neighbouring words, when the middle one is short: "pass wo rd"
			if joinsThree(stream, at) {
				three := key + stream[at+2].key
				if three == want || (noun && plural(three, want)) {
					return wordsEnd(stream, at+3, item, noun, index+1)
				}
			}
		}
	}
	return -1
}

// joinsThree reports whether the words at `at`, `at + 1` and `at + 2` may be read as one: no sentence end,
// comma or placeholder between or among them, and a middle word of at most JoinedMiddle characters.
func joinsThree(stream []token, at int) bool {
	if at+2 >= len(stream) {
		return false
	}
	middle := &stream[at+1]
	last := &stream[at+2]
	if last.breakBefore || last.commaBefore || last.placeholder != "" {
		return false
	}
	return codePointLength(middle.bare) <= JoinedMiddle
}

// listItem is what an index holds: a list entry or a request pattern.
type listItem interface {
	comparable
	listKind() entryKind
	listRaws() []string
	listKeys() []string
}

// index holds a list's entries by their first word, so a text is walked once whatever the length of the list.
type index[T listItem] struct {
	loose map[string][]T
	exact map[string][]T
	order map[T]int
	// several are the entries of several words, in the order of the list: what a placeholder may be the first
	// word of.
	several []T
	size    int
}

func newIndex[T listItem](items []T) *index[T] {
	list := &index[T]{loose: map[string][]T{}, exact: map[string][]T{}, order: map[T]int{}, size: len(items)}
	for _, item := range items {
		list.order[item] = len(list.order)
		if len(item.listKeys()) >= 2 {
			list.several = append(list.several, item)
		}
		if item.listKind() == kindExact {
			first := item.listRaws()[0]
			list.exact[first] = append(list.exact[first], item)
		} else {
			first := item.listKeys()[0]
			list.loose[first] = append(list.loose[first], item)
		}
	}
	return list
}

// candidates are the entries that could start at `at`, in the order of the list.
func (list *index[T]) candidates(stream []token, at int, noun bool) []T {
	current := &stream[at]
	if current.placeholder != "" {
		if anyWords(current) {
			return list.several
		}
		return nil
	}
	var out []T
	added := map[T]bool{}
	add := func(items []T) {
		for _, item := range items {
			if !added[item] {
				added[item] = true
				out = append(out, item)
			}
		}
	}
	add(list.exact[current.raw])
	keys := []string{current.key}
	if at+1 < len(stream) {
		next := &stream[at+1]
		if !next.breakBefore && !next.commaBefore && next.placeholder == "" {
			keys = append(keys, current.key+next.key)
			if joinsThree(stream, at) {
				keys = append(keys, current.key+next.key+stream[at+2].key)
			}
		}
	}
	for _, key := range keys {
		add(list.loose[key])
		if noun && strings.HasSuffix(key, "s") {
			add(list.loose[key[:len(key)-1]])
			if strings.HasSuffix(key, "es") {
				add(list.loose[key[:len(key)-2]])
			}
		}
	}
	if len(out) >= 2 {
		sort.Slice(out, func(a, b int) bool { return list.order[out[a]] < list.order[out[b]] })
	}
	return out
}

// wordSet holds single words compared strictly: a plain entry by the word without its marks, an exact one marks
// and all. An entry of several words has no meaning in it and is left out.
type wordSet struct {
	bares map[string]bool
	raws  map[string]bool
}

func newWordSet(items []string) wordSet {
	set := wordSet{bares: map[string]bool{}, raws: map[string]bool{}}
	for _, item := range entries(items) {
		if item.kind == kindUnspaced || len(item.bares) != 1 {
			continue
		}
		if item.kind == kindExact {
			set.raws[item.raws[0]] = true
		} else {
			set.bares[item.bares[0]] = true
		}
	}
	return set
}

// has reports whether the word at i of stream is in the set. A word the reading made is in no set, and so is a
// word past either end of the stream.
func (set wordSet) has(stream []token, i int) bool {
	if i < 0 || i >= len(stream) {
		return false
	}
	item := &stream[i]
	return !item.cut && (set.bares[item.bare] || set.raws[item.raw])
}

// strictAt reports whether the words of a strictly compared entry stand at `at`, inside one sentence part. A
// word that the reading made is none of them.
func strictAt(stream []token, at int, item *entry) bool {
	if at < 0 || at+len(item.bares) > len(stream) {
		return false
	}
	for j := range item.bares {
		word := &stream[at+j]
		if word.cut || (j > 0 && word.breakBefore) {
			return false
		}
		if item.kind == kindExact {
			if word.raw != item.raws[j] {
				return false
			}
		} else if word.bare != item.bares[j] {
			return false
		}
	}
	return true
}
