// Port of signing/src/text.ts, the folding part (SPEC.md 11.1 "Folding" and the start of 11.2): folding a text
// for matching, setting glued words apart at their capitals, and what a text does with the order it is shown in.

package textrules

import "sort"

// isMark reports whether the code point is an accent, a tone mark or an enclosing mark (the `marks` table).
func isMark(codePoint rune) bool {
	return codePoint >= 0x300 && InRanges(codePoint, Marks)
}

// Fold folds a text for matching, one code point at a time, with the folding table and nothing else:
//  1. a code point of FoldRemove, or U+007F, is dropped (invisible characters, direction marks, variation
//     selectors, and the controls a screen draws nothing for);
//  2. a Hangul syllable comes apart into its letters, by arithmetic;
//  3. any other code point is replaced by what FoldMap gives for it, or kept when it isn't there. The table
//     takes composed letters apart, reads look-alikes as the Latin letter or digit they stand for, lowercases,
//     and turns the digits of every script into `0` to `9`;
//  4. in every run of marks, the marks are put in ascending order, so the order they were typed in doesn't matter.
//
// TypeScript: fold(value).
//
//	Fold("Entér your PÍN") // "entér your pín"
func Fold(value string) string {
	return foldText(value, false)
}

// FoldApart folds a text like Fold, except that a dropped code point that follows a word character leaves a
// space: the reading in which two words that an invisible character holds together are two words.
//
// TypeScript: fold(value, true).
//
//	FoldApart("pass​word") // "pass word"
func FoldApart(value string) string {
	return foldText(value, true)
}

func foldText(value string, apart bool) string {
	out := make([]rune, 0, len(value))
	for _, codePoint := range value {
		switch {
		case codePoint < 0x7f:
			if codePoint >= 'A' && codePoint <= 'Z' {
				codePoint += 0x20
			}
			out = append(out, codePoint)
		case codePoint == 0x7f || InRanges(codePoint, FoldRemove):
			if apart && len(out) > 0 && isWordPoint(out[len(out)-1]) {
				out = append(out, ' ')
			}
		case codePoint >= 0xac00 && codePoint <= 0xd7a3:
			index := codePoint - 0xac00
			out = append(out, 0x1100+index/588, 0x1161+(index%588)/28)
			if index%28 != 0 {
				out = append(out, 0x11a7+index%28)
			}
		default:
			if mapped, ok := FoldMap[codePoint]; ok {
				out = append(out, mapped...)
			} else {
				out = append(out, codePoint)
			}
		}
	}
	// Every run of marks in ascending order
	for i := 0; i < len(out); {
		if !isMark(out[i]) {
			i++
			continue
		}
		end := i
		for end < len(out) && isMark(out[end]) {
			end++
		}
		if end-i > 1 {
			run := out[i:end]
			sort.Slice(run, func(a, b int) bool { return run[a] < run[b] })
		}
		i = end
	}
	return string(out)
}

// isWordPoint reports whether a code point is part of a word in a folded text: `a` to `z`, a digit, or anything
// from U+0080 that isn't a separator.
func isWordPoint(codePoint rune) bool {
	if codePoint < 0x80 {
		return (codePoint >= 'a' && codePoint <= 'z') || (codePoint >= '0' && codePoint <= '9')
	}
	return !InRanges(codePoint, Separators)
}

// CapitalsApart sets the glued words of a text apart, before it is folded: a space where a small letter is
// followed by a capital ("EnterYourPIN"), and on both sides of the last capital of a run of capitals that a
// small letter follows ("PINcode", "PINCode": the capital may end the first word or start the second). A
// capital and a small letter are what the tables Capitals and SmallLetters say, in every script.
//
// TypeScript: capitalsApart.
//
//	CapitalsApart("EnterYourPIN") // "Enter Your PIN"
func CapitalsApart(value string) string {
	chars := []rune(value)
	upper := func(i int) bool {
		codePoint := charAt(chars, i)
		if codePoint < 0 {
			return false
		}
		if codePoint < 0x80 {
			return codePoint >= 'A' && codePoint <= 'Z'
		}
		return InRanges(codePoint, Capitals)
	}
	lower := func(i int) bool {
		codePoint := charAt(chars, i)
		if codePoint < 0 {
			return false
		}
		if codePoint < 0x80 {
			return codePoint >= 'a' && codePoint <= 'z'
		}
		return InRanges(codePoint, SmallLetters)
	}
	out := make([]rune, 0, len(chars)+4)
	for i, char := range chars {
		last := upper(i) && upper(i-1) && lower(i+1)
		if upper(i) && (lower(i-1) || last) {
			out = append(out, ' ')
		}
		out = append(out, char)
		if last {
			out = append(out, ' ')
		}
	}
	return string(out)
}

// withoutMarks is a folded text without its marks.
func withoutMarks(folded string) string {
	out := make([]rune, 0, len(folded))
	for _, char := range folded {
		if !isMark(char) {
			out = append(out, char)
		}
	}
	return string(out)
}

// skeleton reads the look-alike signs and digits of a word as letters (`p1n`, `pln`, `p!n` are all `pin`).
func skeleton(bare string) string {
	out := make([]byte, 0, len(bare))
	for _, char := range bare {
		if read, ok := Skeleton[char]; ok {
			out = append(out, read...)
		} else {
			out = append(out, string(char)...)
		}
	}
	return string(out)
}

// TextDirection is what a text does with the order it is shown in.
type TextDirection string

// The three directions of a text.
const (
	// DirectionPlain: no right-to-left character, no direction mark.
	DirectionPlain TextDirection = "plain"
	// DirectionMixed: a right-to-left character; the text is also read in the orders a screen shows it in.
	DirectionMixed TextDirection = "mixed"
	// DirectionRefused: an embedding, an override or an isolate, a direction mark with no right-to-left
	// character, or a line control next to right-to-left characters.
	DirectionRefused TextDirection = "refused"
)

// TextDirectionOf says what a text does with the order it is shown in (SPEC.md, "The order a screen shows"):
// refused when it holds an embedding, an override or an isolate, or a direction mark and no right-to-left
// character; mixed when it holds a right-to-left character (refused instead when it also holds a line control);
// plain otherwise.
//
// TypeScript: textDirection.
//
//	TextDirectionOf("Enter your PIN") // DirectionPlain
func TextDirectionOf(value string) TextDirection {
	marks := false
	rightToLeft := false
	controls := false
	points := []rune(value)
	for i, codePoint := range points {
		// A carriage return is a line end only with its line feed: by itself screens differ on it
		if codePoint == 0x0d {
			if charAt(points, i+1) != 0x0a {
				controls = true
			}
		} else if runeIn(LineControls, codePoint) {
			controls = true
		}
		if codePoint < 0x590 {
			continue
		}
		if runeIn(DirectionOverrides, codePoint) {
			return DirectionRefused
		}
		if runeIn(DirectionMarks, codePoint) {
			marks = true
		} else if InRanges(codePoint, RightToLeft) {
			rightToLeft = true
		}
	}
	if rightToLeft {
		if controls {
			return DirectionRefused
		}
		return DirectionMixed
	}
	if marks {
		return DirectionRefused
	}
	return DirectionPlain
}

// runeIn reports whether the code point is one of list.
func runeIn(list []rune, codePoint rune) bool {
	for _, item := range list {
		if item == codePoint {
			return true
		}
	}
	return false
}
