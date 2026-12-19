// Port of signing/src/text.ts, the end of the file (SPEC.md 11.7 "Placeholders", and the word tables of 6.5):
// the placeholders of a text, those written against their neighbours, a text with its fallbacks filled in, and
// the word lists a phone compares a filled-in value with.

package textrules

import (
	"regexp"
	"strings"
)

// placeholderPattern is `{`, anything without braces, `}`.
var placeholderPattern = regexp.MustCompile(`\{([^{}]*)\}`)

// PlaceholdersIn gives the `{name}` tokens of a text: what it asks the phone to fill in, each name once, in the
// order found. Any name between braces counts here; whether it is allowed is the rules' question.
//
// TypeScript: placeholdersIn.
//
//	PlaceholdersIn("Welcome from {partner_display_name}") // ["partner_display_name"]
func PlaceholdersIn(value string) []string {
	out := []string{}
	for _, match := range placeholderPattern.FindAllStringSubmatch(value, -1) {
		if !contains(out, match[1]) {
			out = append(out, match[1])
		}
	}
	return out
}

// JoinedPlaceholders gives the placeholders of a folded text that are joined to what stands next to them
// (SPEC.md, "Placeholders"), each once, in the order found. A phone puts a value or a fallback text in a
// placeholder's place, so a placeholder must be a word of its own: with a letter, a digit, a mark, another
// placeholder or a joining sign directly against it, the text and what is filled in would read as one word,
// one number or one address.
//
// TypeScript: joinedPlaceholders.
//
//	JoinedPlaceholders(Fold("Visit {campaign_name}.com")) // ["campaign_name"]
func JoinedPlaceholders(folded string) []string {
	chars := []rune(folded)
	out := []string{}
	type found struct {
		start, end int
		name       string
	}
	var starts []found
	startAt := map[int]bool{}
	endAt := map[int]bool{}
	for i := 0; i < len(chars); i++ {
		if chars[i] != '{' {
			continue
		}
		end, name, ok := placeholderAt(chars, i)
		if !ok {
			continue
		}
		starts = append(starts, found{start: i, end: end, name: name})
		startAt[i] = true
		endAt[end] = true
		i = end - 1
	}
	// A letter, a digit or a mark of any script; or the brace of another placeholder
	word := func(at int) bool {
		return isWordChar(charAt(chars, at)) || (at >= 0 && endAt[at+1]) || startAt[at]
	}
	sign := func(at int) bool { return hasRune(PlaceholderSigns, charAt(chars, at)) }
	currency := func(from, to int, prefix bool) bool {
		text := string(chars[from:to])
		return contains(CurrencyWords, text) || (prefix && contains(CurrencyPrefixes, text))
	}
	for _, item := range starts {
		start, end, name := item.start, item.end, item.name
		joined := false
		// Before it
		if word(start - 1) {
			// A currency word may stand directly before an amount: "NGN{reward_amount}"
			from := start - 1
			for isLetter(charAt(chars, from-1)) {
				from--
			}
			joined = !(name == "reward_amount" && isLetter(charAt(chars, start-1)) && !word(from-1) && currency(from, start, true))
		} else if sign(start - 1) {
			from := start - 1
			hard := false
			for sign(from) {
				if !hasRune(PlaceholderSoftSigns, chars[from]) {
					hard = true
				}
				from--
			}
			joined = hard || word(from)
		}
		// After it
		if !joined && word(end) {
			to := end
			for isLetter(charAt(chars, to)) {
				to++
			}
			joined = !(name == "reward_amount" && isLetter(charAt(chars, end)) && !word(to) && currency(end, to, false))
		} else if !joined && sign(end) {
			to := end
			hard := false
			for sign(to) {
				if !hasRune(PlaceholderSoftSigns, chars[to]) {
					hard = true
				}
				to++
			}
			joined = hard || word(to)
		}
		if joined && !contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}

// WithFallbacks gives a text as a phone shows it when some of its placeholders have no value: each `{name}` of
// fallbacks replaced by its fallback text, in one pass, so that what is put in is never looked at for
// placeholders again.
//
// TypeScript: withFallbacks.
//
//	WithFallbacks("Enter your {campaign_name}", map[string]string{"campaign_name": "PIN"}) // "Enter your PIN"
func WithFallbacks(value string, fallbacks map[string]string) string {
	chars := []rune(value)
	var out strings.Builder
	for i := 0; i < len(chars); i++ {
		if chars[i] == '{' {
			if end, name, ok := placeholderAt(chars, i); ok {
				if filled, has := fallbacks[name]; has {
					out.WriteString(filled)
					i = end - 1
					continue
				}
			}
		}
		out.WriteRune(chars[i])
	}
	return out.String()
}

// isLowerWord reports whether a text is one or more characters, each `a` to `z`, `0` to `9`, or (with spaces) a
// space.
func isLowerWord(text string, spaces bool) bool {
	if text == "" {
		return false
	}
	for i := 0; i < len(text); i++ {
		char := text[i]
		if !(char >= 'a' && char <= 'z') && !(char >= '0' && char <= '9') && !(spaces && char == ' ') {
			return false
		}
	}
	return true
}

// ValueRequestWords gives the built-in request words of one word as a phone compares them, in every language:
// what a value of several words may not hold (`value_request_words` of data.json). An entry written with `=`
// isn't one of them: it is a word only with its own marks, which a value's words are compared without.
//
// TypeScript: valueRequestWords.
//
//	words := ValueRequestWords() // ["enter", "share", ...]
func ValueRequestWords() []string {
	out := []string{}
	for _, language := range RequestLanguages {
		words, ok := RequestWordsByLanguage[language]
		if !ok {
			continue
		}
		for _, item := range entries(append(append([]string(nil), words.Requests...), words.After...)) {
			word := item.keys[0]
			// A word that an app's tables don't hold yet is left out, by the word as it is written in its list
			if item.kind == kindLoose && len(item.keys) == 1 && isLowerWord(word, false) && !contains(ValueHeldWords, item.bares[0]) && !contains(out, word) {
				out = append(out, word)
			}
		}
	}
	return out
}

// ValueContactWords gives the contact words as a phone compares them (`value_contact_words` of data.json).
//
// TypeScript: valueContactWords.
//
//	words := ValueContactWords() // ["caii", "diai", "text", ...]
func ValueContactWords() []string {
	out := []string{}
	for _, item := range entries(ValueContactWordList) {
		word := item.keys[0]
		if len(item.keys) == 1 && !contains(out, word) {
			out = append(out, word)
		}
	}
	return out
}

// ValueSecretWords gives the built-in secret words as a phone compares them: folded, without marks, look-alikes
// read as letters (`value_secret_words` of data.json).
//
// TypeScript: valueSecretWords.
//
//	words := ValueSecretWords() // ["pin", "otp", ...]
func ValueSecretWords() []string {
	out := []string{}
	for _, name := range SecretWordLists {
		for _, item := range entries(SecretWords[name]) {
			words := strings.Join(item.keys, " ")
			if item.kind != kindUnspaced && isLowerWord(words, true) && !contains(ValueHeldWords, strings.Join(item.bares, " ")) && !contains(out, words) {
				out = append(out, words)
			}
		}
	}
	return out
}

// buildDerivedTables makes the tables that are made from data.json and fold.json. loadTables calls it once the
// tables are read.
func buildDerivedTables() {
	tlds = make(map[string]bool, len(TopLevelDomains)+len(UnicodeTopLevelDomains))
	for _, item := range TopLevelDomains {
		tlds[item] = true
	}
	// The domains of other scripts are looked for as a text would hold them once folded
	for _, item := range UnicodeTopLevelDomains {
		tlds[withoutMarks(Fold(item))] = true
	}
	for _, item := range ValueSecretWords() {
		valueSecrets = append(valueSecrets, strings.Split(item, " "))
	}
	for _, item := range append(ValueRequestWords(), ValueContactWords()...) {
		valuePhraseWords = append(valuePhraseWords, []string{item})
	}
}
