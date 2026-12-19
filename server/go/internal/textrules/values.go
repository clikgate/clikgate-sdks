// Port of signing/src/verify.ts, "VALUES FILLED IN ON THE PHONE" (SPEC.md 6.5): whether an app may put a value it
// got from Clikgate at delivery into a signed text. It lives here, next to the tables and the folding it uses, so
// that the signer and the vectors read values the same way an app does.

package textrules

import (
	"regexp"
	"strings"
)

// scriptOf is the index in ValueScripts of the script a value's letter belongs to, or -1 when the code point
// isn't a letter a value may hold.
func scriptOf(codePoint rune) int {
	for i := range ValueScripts {
		if InRanges(codePoint, ValueScripts[i].Ranges) {
			return i
		}
	}
	return -1
}

// ValueLetterBase is what a letter of a value is read as when the value is searched for secret words: its Latin
// letter or letters (`É` is `e`, Cyrillic `Р` is `p`, `ß` is `ss`), or `.` for a letter with no Latin reading.
// A phone takes this from the `value_letters` table of data.json, which is made with this function.
//
// TypeScript: valueLetterBase.
//
//	ValueLetterBase('É') // "e"
func ValueLetterBase(codePoint rune) string {
	var letters []byte
	for _, char := range Fold(string(codePoint)) {
		if char >= 'a' && char <= 'z' {
			letters = append(letters, byte(char))
		}
	}
	if len(letters) == 0 {
		return "."
	}
	return string(letters)
}

// The word lists a value is compared with, made by buildDerivedTables: the secret words (each a list of words),
// and what a name of several words may not hold (the request words of one word and the contact words).
var (
	valueSecrets     [][]string
	valuePhraseWords [][]string
)

// valueSpaces are the spaces an amount may hold: U+0020, U+00A0 and U+202F.
var valueSpaces = []rune{0x20, 0xa0, 0x202f}

func isASCIIDigitPoint(codePoint rune) bool { return codePoint >= '0' && codePoint <= '9' }

func sameOrPlural(unit, word string) bool {
	return unit == word || unit == word+"s" || unit == word+"es"
}

// holdsWord reports whether the words of a value, as a phone reads them, hold one of words (each a list of one
// or more words).
func holdsWord(units []string, words [][]string) bool {
	for i, unit := range units {
		pair := ""
		hasPair := i+1 < len(units)
		if hasPair {
			pair = unit + units[i+1]
		}
		// A run of single characters reads as one word: "P I N", "O.T.P"
		run := ""
		if len(unit) == 1 && (i == 0 || len(units[i-1]) != 1) {
			for j := i; j < len(units) && len(units[j]) == 1; j++ {
				run += units[j]
			}
		}
		for _, secret := range words {
			if len(secret) == 1 {
				word := secret[0]
				if sameOrPlural(unit, word) || (hasPair && sameOrPlural(pair, word)) || (len(run) >= 2 && sameOrPlural(run, word)) {
					return true
				}
				continue
			}
			if i+len(secret) <= len(units) {
				all := true
				for index, word := range secret {
					if !sameOrPlural(units[i+index], word) {
						all = false
						break
					}
				}
				if all {
					return true
				}
			}
		}
	}
	return false
}

// The ways a web address is written, looked for in a name's plain form: a "." with two letters straight after
// it; or a "." between a letter and two characters that read as letters ("help.c0m", "help.1o").
var (
	dotTwoLetters = regexp.MustCompile(`\.[a-z]{2}`)
	letterDotTwo  = regexp.MustCompile(`[a-z]\.[a-z013457]{2}`)
)

// What the character before stood for, while a name is read.
type valuePrevious int

const (
	previousStart valuePrevious = iota
	previousLetter
	previousMark
	previousDigit
	previousSpace
	previousPunctuation
)

// acceptName reports whether a value is a name: letters of one script with their marks, spaces between words,
// and the punctuation its kind allows.
func acceptName(value string, shape ValueShape) bool {
	points := []rune(value)
	if len(points) < 1 || len(points) > shape.MaxCharacters {
		return false
	}
	script := -1
	letters := 0
	words := 1
	marks := 0
	// The runs of digits, for the limit on digits and the one year
	var runs []string
	previous := previousStart
	// For the address shapes: one character per code point, marks left out
	var plain strings.Builder
	// For the secret words: the value's words as a phone reads them. A word also ends where its case changes
	var units []string
	unit := ""
	// How many capital letters the unit ends with, and the case of its last letter (ASCII letters only)
	capitals := 0
	lastCase := 0 // 0 none, 1 upper, 2 lower
	// The letters since the last character that wasn't a letter or a mark: how many, and what they are read as
	run := 0
	runBase := ""
	endUnit := func() {
		if unit != "" {
			units = append(units, unit)
		}
		unit = ""
		capitals = 0
		lastCase = 0
	}
	isLetterOrDigit := func(i int) bool {
		if i >= len(points) {
			return false
		}
		return isASCIIDigitPoint(points[i]) || scriptOf(points[i]) >= 0
	}
	for i := 0; i < len(points); i++ {
		point := points[i]
		char := string(point)
		switch {
		case point == 0x20:
			if previous == previousStart || previous == previousSpace {
				return false
			}
			words++
			plain.WriteByte(' ')
			endUnit()
			previous = previousSpace
		case isASCIIDigitPoint(point):
			if previous == previousDigit {
				runs[len(runs)-1] += char
			} else {
				runs = append(runs, char)
			}
			plain.WriteString(char)
			if read, ok := Skeleton[point]; ok {
				unit += read
			} else {
				unit += char
			}
			capitals = 0
			lastCase = 0
			previous = previousDigit
		case hasRune(shape.Punctuation, point):
			// A sign between two letters or digits is read as the letter it is drawn as: "P!N", "passw()rd"
			end := i
			for end < len(points) && hasRune(InnerSigns, points[end]) && hasRune(shape.Punctuation, points[end]) {
				end++
			}
			if end > i && (previous == previousLetter || previous == previousMark || previous == previousDigit) && isLetterOrDigit(end) {
				for j := i; j < end; j++ {
					unit += Skeleton[points[j]]
					plain.WriteRune(points[j])
				}
				capitals = 0
				lastCase = 0
				previous = previousPunctuation
				i = end - 1
				continue
			}
			// A full stop ends an abbreviation or stands inside a number: after one letter ("J."), after a listed
			// abbreviation ("Ltd."), or between two digits ("2.5")
			if point == '.' {
				decimal := previous == previousDigit && i+1 < len(points) && isASCIIDigitPoint(points[i+1])
				short := (previous == previousLetter || previous == previousMark) && (run == 1 || contains(ValueAbbreviations, runBase))
				if !decimal && !short {
					return false
				}
			}
			plain.WriteString(char)
			endUnit()
			previous = previousPunctuation
		case InRanges(point, ValueMarks) || (script >= 0 && InRanges(point, ValueScripts[script].Marks)):
			// A mark stands on a letter, and a letter carries only a few
			if previous != previousLetter && previous != previousMark {
				return false
			}
			marks++
			if marks > ValueMaxMarks {
				return false
			}
			previous = previousMark
		default:
			own := scriptOf(point)
			// Every letter of a value is of one script: a look-alike from another script has no place in it
			if own < 0 || (script >= 0 && own != script) {
				return false
			}
			script = own
			letters++
			marks = 0
			base := ValueLetterBase(point)
			letterCase := 0
			if point >= 'A' && point <= 'Z' {
				letterCase = 1
			} else if point >= 'a' && point <= 'z' {
				letterCase = 2
			}
			if lastCase == 2 && letterCase == 1 {
				// A capital after a small letter starts a word: "EnterPIN" is "Enter", "PIN"
				endUnit()
			} else if letterCase == 2 && capitals >= 2 && unit != "" {
				// After a run of capitals, the last capital may end that word or start the next, so it stands
				// alone: "PINcode" is "PI", "N", "code". Neighbours are also read together
				last := unit[len(unit)-1:]
				unit = unit[:len(unit)-1]
				endUnit()
				units = append(units, last)
			}
			for _, item := range base {
				if read, ok := Skeleton[item]; ok {
					unit += read
				} else {
					unit += string(item)
				}
			}
			if letterCase == 1 {
				capitals++
			} else {
				capitals = 0
			}
			lastCase = letterCase
			if base == "." {
				plain.WriteByte('x')
			} else {
				plain.WriteByte(base[0])
			}
			if previous != previousLetter && previous != previousMark {
				run = 0
				runBase = ""
			}
			run++
			runBase += base
			previous = previousLetter
		}
	}
	endUnit()
	if previous == previousSpace || letters < 1 || words > shape.MaxWords {
		return false
	}
	// Digits: a few, or one year and nothing else
	digits := len(strings.Join(runs, ""))
	year := shape.Year && len(runs) == 1 && digits == 4 && inRange(runs[0], ValueYears[0], ValueYears[1])
	if digits > shape.MaxDigits && !year {
		return false
	}
	// How a web address is written: "www." in any case; a "." with two letters straight after it; or a "."
	// between a letter and two characters that read as letters
	written := plain.String()
	if strings.Contains(written, "www.") || dotTwoLetters.MatchString(written) || letterDotTwo.MatchString(written) {
		return false
	}
	if holdsWord(units, valueSecrets) {
		return false
	}
	// A name of several words may not tell the reader to do something, or how to reach somebody
	return !(shape.Phrase && holdsWord(units, valuePhraseWords))
}

// longNumberDigits is the number of digits from which a number could be a phone or account number (the same
// count the text rules use).
const longNumberDigits = 7

// acceptAmount reports whether a value is an amount: a number, with a currency before it, after it or both
// (SPEC.md 6.5, "An amount").
func acceptAmount(value string) bool {
	points := []rune(value)
	if len(points) < 1 || len(points) > 24 {
		return false
	}
	at := 0
	get := func(i int) rune { return charAt(points, i) }
	isLetterPoint := func(point rune) bool { return (point >= 'A' && point <= 'Z') || (point >= 'a' && point <= 'z') }
	currencyWord := func(word string) bool { return contains(CurrencyWords, asciiLower(word)) }
	sign := func() bool {
		if hasRune(CurrencySigns, get(at)) {
			at++
			return true
		}
		return false
	}
	word := func() string {
		end := at
		for isLetterPoint(get(end)) {
			end++
		}
		text := string(points[at:end])
		at = end
		return text
	}
	space := func() bool {
		if get(at) >= 0 && runeIn(valueSpaces, get(at)) {
			at++
			return true
		}
		return false
	}
	// Before the number: a sign, a currency word, or a prefix letter straight before the digits ("N5,000")
	currency := false
	if sign() {
		space()
		currency = true
	} else if isLetterPoint(get(at)) {
		text := word()
		spaced := space()
		if !(currencyWord(text) || (!spaced && contains(CurrencyPrefixes, asciiLower(text)))) {
			return false
		}
		currency = true
	}
	// The number
	digitsFrom := at
	for isASCIIDigitPoint(get(at)) {
		at++
	}
	whole := at - digitsFrom
	if whole < 1 {
		return false
	}
	first := whole
	if points[digitsFrom] == '0' && first > 1 {
		return false
	}
	three := func(from int) bool {
		return isASCIIDigitPoint(get(from)) && isASCIIDigitPoint(get(from+1)) && isASCIIDigitPoint(get(from+2)) && !isASCIIDigitPoint(get(from+3))
	}
	separator := get(at)
	groupSeparators := []rune{',', '.', 0x20, 0xa0, 0x202f}
	grouped := false
	if first <= 3 && points[digitsFrom] != '0' && separator >= 0 && runeIn(groupSeparators, separator) {
		for get(at) == separator && three(at+1) {
			at += 4
			whole += 3
			grouped = true
		}
	}
	if whole > 9 {
		return false
	}
	// The decimal part: a mark that isn't the grouping separator, then one or two digits
	mark := get(at)
	if (mark == '.' || mark == ',') && !(grouped && mark == separator) && isASCIIDigitPoint(get(at+1)) {
		decimals := 1
		if isASCIIDigitPoint(get(at + 2)) {
			decimals = 2
		}
		if isASCIIDigitPoint(get(at + 1 + decimals)) {
			return false
		}
		at += 1 + decimals
	}
	// After the number: nothing, or a currency with at most one space before it
	spaced := space()
	if sign() {
		currency = true
	} else if isLetterPoint(get(at)) {
		if !currencyWord(word()) {
			return false
		}
		currency = true
	} else if spaced {
		return false
	}
	if at != len(points) {
		return false
	}
	// A long number is an amount only when something says so: a currency next to it, or commas between its
	// thousands
	return whole < longNumberDigits || currency || (grouped && separator == ',')
}

// AcceptPlaceholderValue reports whether an app may put a value it got from Clikgate at delivery into a signed
// text (SPEC.md, "Values filled in on the phone"). Such values aren't signed, so only narrow shapes are let
// through; for anything else the app uses the signed fallback text. `goal_progress` is made by the app itself
// and is never accepted from outside.
//
// TypeScript: acceptPlaceholderValue (in verify.ts).
//
//	AcceptPlaceholderValue("reward_amount", "₦5,000") // true
//	AcceptPlaceholderValue("campaign_name", "Send your PIN") // false
func AcceptPlaceholderValue(name, value string) bool {
	switch name {
	case "reward_amount":
		return acceptAmount(value)
	case "first_name_of_referrer", "campaign_name", "partner_display_name":
		shape, ok := ValueShapes[name]
		return ok && acceptName(value, shape)
	}
	return false
}
