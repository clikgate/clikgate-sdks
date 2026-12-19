// Port of signing/src/text.ts, "BLOCKED WORDS AND ALLOWED PHRASES" (SPEC.md 11.5): the organisation's blocked
// words, and the allowed phrases that excuse a word inside them.

package textrules

import "strings"

// WordList is a prepared word list: built once from the rules, used for every text.
type WordList struct {
	blocked      *index[*entry]
	blockedOrder []*entry
	// allowed phrases are compared strictly: with or without accents, never through look-alikes.
	allowed []*entry
}

// NewWordList prepares the blocked words and allowed phrases of the rules (`text.blocked_words`,
// `text.allowed_phrases`).
//
// TypeScript: wordList.
//
//	list := NewWordList([]string{"jackpot"}, []string{"transaction PIN"})
//	found := BlockedWords(PrepareText("Win the JACKPOT"), list) // ["jackpot"]
func NewWordList(blocked, allowedPhrases []string) *WordList {
	list := entries(blocked)
	var spaced []*entry
	for _, item := range list {
		if item.kind != kindUnspaced {
			spaced = append(spaced, item)
		}
	}
	return &WordList{blocked: newIndex(spaced), blockedOrder: list, allowed: entries(allowedPhrases)}
}

// span is a piece of a reading: the words from `from` up to `to`, or (in allowed places) the word characters.
type span [2]int

// allowedPlaces says where the allowed phrases stand in the first reading of an order: for each match, the place
// of its first character and the place after its last. Allowed phrases are looked for in that reading and in no
// other: it is the one that cuts the text where a reader sees it cut.
func allowedPlaces(stream []token, list *WordList) []span {
	var covered []span
	for _, phrase := range list.allowed {
		if phrase.kind == kindUnspaced {
			continue
		}
		for i := 0; i+len(phrase.bares) <= len(stream); i++ {
			if !strictAt(stream, i, phrase) {
				continue
			}
			last := &stream[i+len(phrase.bares)-1]
			covered = append(covered, span{stream[i].offset, last.offset + last.size})
		}
	}
	return covered
}

// placesOf gives the allowed places of each order of a text, made when first asked for.
func placesOf(text *PreparedText, streams []reading, list *WordList) func(family string) []span {
	made := map[string][]span{}
	return func(family string) []span {
		places, ok := made[family]
		if !ok {
			places = allowedPlaces(streams[text.firsts[family]].tokens, list)
			made[family] = places
		}
		return places
	}
}

// inside reports whether the words from `from` up to `to` of a reading stand inside one match of an allowed
// phrase.
func inside(stream []token, from, to int, covered []span) bool {
	if len(covered) == 0 || to <= from {
		return false
	}
	last := &stream[to-1]
	low := stream[from].offset
	high := last.offset + last.size
	for _, place := range covered {
		if low >= place[0] && high <= place[1] {
			return true
		}
	}
	return false
}

// BlockedWords gives the blocked words in a text, as they are written in the list, in the list's order. An
// occurrence that lies inside an allowed phrase doesn't count; any other occurrence of the same word still does.
//
// TypeScript: blockedWords.
//
//	found := BlockedWords(PrepareText("Free spins today"), NewWordList([]string{"free spin"}, nil)) // ["free spin"]
func BlockedWords(text *PreparedText, list *WordList) []string {
	if len(list.blockedOrder) == 0 {
		return []string{}
	}
	streams := streamsOf(text)
	// An occurrence counts unless its words stand inside an allowed phrase of the first reading of its order
	places := placesOf(text, streams, list)
	hit := map[*entry]bool{}
	for index, stream := range streams {
		covered := places(text.families[index])
		words := stream.tokens
		for at := range words {
			for _, item := range list.blocked.candidates(words, at, true) {
				if hit[item] {
					continue
				}
				end := wordsEnd(words, at, item, true, 0)
				if end >= 0 && !inside(words, at, end, covered) {
					hit[item] = true
				}
			}
		}
	}
	// For scripts written without spaces: the text's words run together, with allowed phrases cut out of it
	var unspaced []*entry
	for _, item := range list.blockedOrder {
		if item.kind == kindUnspaced {
			unspaced = append(unspaced, item)
		}
	}
	if len(unspaced) > 0 {
		var run strings.Builder
		for _, item := range streams[0].tokens {
			run.WriteString(item.bare)
		}
		joined := run.String()
		for _, phrase := range list.allowed {
			if phrase.kind == kindUnspaced && phrase.run != "" {
				joined = strings.ReplaceAll(joined, phrase.run, " ")
			}
		}
		for _, item := range unspaced {
			if strings.Contains(joined, item.run) {
				hit[item] = true
			}
		}
	}
	out := []string{}
	for _, item := range list.blockedOrder {
		if hit[item] {
			out = append(out, item.written)
		}
	}
	return out
}
