// Port of signing/src/text.ts, "REQUESTS FOR SECRETS" (SPEC.md 11.4): a request word followed by a secret word,
// unless the request is negated, is someone else's reported in a warning, says what the reader needs, or stands
// inside an allowed phrase.

package textrules

import "strings"

// pattern is a request entry: one or more runs of words; `...` between runs stands for up to RequestGap other
// words.
type pattern struct {
	written string
	kind    entryKind
	raws    []string
	keys    []string
	parts   []*entry
	// words is the number of words, for choosing the longest entry that starts at a word.
	words int
}

func (item *pattern) listKind() entryKind { return item.kind }
func (item *pattern) listRaws() []string  { return item.raws }
func (item *pattern) listKeys() []string  { return item.keys }

// newPattern prepares a request entry; nil when a piece of it has no word or is in a script written without
// spaces.
func newPattern(written string) *pattern {
	exact := strings.HasPrefix(written, "=")
	body := written
	prefix := ""
	if exact {
		body = written[1:]
		prefix = "="
	}
	var parts []*entry
	for _, piece := range strings.Split(body, "...") {
		part := newEntry(prefix + trimSpaces(piece))
		if part == nil || part.kind == kindUnspaced {
			return nil
		}
		parts = append(parts, part)
	}
	words := 0
	for _, part := range parts {
		words += len(part.keys)
	}
	first := parts[0]
	return &pattern{written: trimSpaces(body), kind: first.kind, raws: first.raws, keys: first.keys, parts: parts, words: words}
}

// patternEnd is one past the last word of item when it stands at `at`, else -1. pieces is given where each piece
// of the entry stands: the words between two pieces are no words of the entry.
func patternEnd(stream []token, item *pattern, at int, pieces *[]span) int {
	end := at
	for index, part := range item.parts {
		found := -1
		reach := 0
		if index > 0 {
			reach = RequestGap
		}
		for gap := 0; gap <= reach; gap++ {
			start := end + gap
			if index > 0 && (start >= len(stream) || stream[start].breakBefore) {
				break
			}
			partEnd := wordsEnd(stream, start, part, false, 0)
			if partEnd >= 0 {
				found = partEnd
				*pieces = append(*pieces, span{start, partEnd})
				break
			}
		}
		if found < 0 {
			return -1
		}
		end = found
	}
	return end
}

// requestGroup is the prepared word lists of one language.
type requestGroup struct {
	requests         *index[*pattern]
	after            *index[*entry]
	own              wordSet
	secondPerson     wordSet
	subordinators    wordSet
	openers          wordSet
	negations        []*entry
	subjectNegations []*entry
	prepositions     wordSet
	determiners      wordSet
	pronouns         wordSet
	auxiliaries      wordSet
	linked           wordSet
	particles        wordSet
	conjunctions     wordSet
	softeners        wordSet
	emphasis         wordSet
	voidBefore       wordSet
	conditions       []*entry
	ask              wordSet
	objects          wordSet
	to               wordSet
	askingForms      wordSet
	announcing       wordSet
	hostile          wordSet
	neutral          wordSet
	warnings         []*entry
	cautions         wordSet
	reaching         wordSet
	posing           []*entry
	thirdPerson      wordSet
	demonstratives   wordSet
	relatives        wordSet
	verdicts         wordSet
	being            wordSet
	articles         wordSet
	refusals         wordSet
	firstPerson      wordSet
	// ownMarked holds this language's own words that are written with a mark and would otherwise read as a
	// secret word without it (Yoruba `pín`, "share"): after one of this language's request words such a word is
	// itself, not the secret.
	ownMarked map[string]bool
}

// SecretRequestRules is the prepared rule against requests for secrets: built once from the settings, used for
// every text.
type SecretRequestRules struct {
	groups  []*requestGroup
	secrets *index[*entry]
}

// NewSecretRequestRules prepares the rule. languages choose the built-in lists; extraSecrets and extraRequests
// are the organisation's own additions (request words are added to every chosen language). No language: the
// rule is off. A language without built-in lists is passed over.
//
// TypeScript: secretRequestRules.
//
//	rules := NewSecretRequestRules([]string{"en", "fr"}, []string{"wallet key"}, nil)
func NewSecretRequestRules(languages, extraSecrets, extraRequests []string) *SecretRequestRules {
	var groups []*requestGroup
	secretWords := append([]string(nil), SecretWords["all"]...)
	for _, language := range languages {
		words, ok := RequestWordsByLanguage[language]
		if !ok {
			continue
		}
		secretWords = append(secretWords, SecretWords[language]...)
		var requests []*pattern
		for _, written := range append(append([]string(nil), words.Requests...), extraRequests...) {
			if item := newPattern(written); item != nil {
				requests = append(requests, item)
			}
		}
		ownMarked := map[string]bool{}
		for _, list := range [][]string{words.Requests, words.After, words.Negations, words.Auxiliaries, words.Linked, words.Conjunctions, words.Softeners, words.Conditions} {
			for _, item := range entries(list) {
				if item.kind == kindExact && len(item.raws) == 1 && item.raws[0] != item.bares[0] {
					ownMarked[item.raws[0]] = true
				}
			}
		}
		groups = append(groups, &requestGroup{
			requests:         newIndex(requests),
			after:            newIndex(spacedEntries(words.After)),
			own:              newWordSet(words.Own),
			secondPerson:     newWordSet(words.SecondPerson),
			subordinators:    newWordSet(words.Subordinators),
			openers:          newWordSet(words.Openers),
			negations:        spacedEntries(words.Negations),
			subjectNegations: spacedEntries(words.SubjectNegations),
			prepositions:     newWordSet(words.Prepositions),
			determiners:      newWordSet(words.Determiners),
			pronouns:         newWordSet(words.Pronouns),
			auxiliaries:      newWordSet(words.Auxiliaries),
			linked:           newWordSet(words.Linked),
			particles:        newWordSet(words.Particles),
			conjunctions:     newWordSet(words.Conjunctions),
			softeners:        newWordSet(words.Softeners),
			emphasis:         newWordSet(words.Emphasis),
			voidBefore:       newWordSet(words.VoidBefore),
			conditions:       spacedEntries(words.Conditions),
			ask:              newWordSet(words.Ask),
			objects:          newWordSet(words.Objects),
			to:               newWordSet(words.To),
			askingForms:      newWordSet(words.AskingForms),
			announcing:       newWordSet(words.Announcing),
			hostile:          newWordSet(words.Hostile),
			neutral:          newWordSet(words.Neutral),
			warnings:         spacedEntries(words.Warnings),
			cautions:         newWordSet(words.Cautions),
			reaching:         newWordSet(words.Reaching),
			posing:           spacedEntries(words.Posing),
			thirdPerson:      newWordSet(words.ThirdPerson),
			demonstratives:   newWordSet(words.Demonstratives),
			relatives:        newWordSet(words.Relatives),
			verdicts:         newWordSet(words.Verdicts),
			being:            newWordSet(words.Being),
			articles:         newWordSet(words.Articles),
			refusals:         newWordSet(words.Refusals),
			firstPerson:      newWordSet(words.FirstPerson),
			ownMarked:        ownMarked,
		})
	}
	var secrets []*entry
	if len(groups) > 0 {
		secrets = spacedEntries(append(secretWords, extraSecrets...))
	}
	return &SecretRequestRules{groups: groups, secrets: newIndex(secrets)}
}

// requestsFound holds the request entries of one group as they stand in one reading: for each word, one past
// the last word of the longest request entry that starts there (0: none), and for each word that such an entry
// ends on, where the entry starts (-1: none; the longest entry when several end there).
type requestsFound struct {
	ends    []int
	startOf []int
	entries []*pattern
	// pieces says, for each word that an entry starts at, where the pieces of that entry stand.
	pieces [][]span
}

// endAt is ends[i], or 0 past the end of the reading.
func (found *requestsFound) endAt(i int) int {
	if i < 0 || i >= len(found.ends) {
		return 0
	}
	return found.ends[i]
}

func requestsOf(group *requestGroup, stream []token) *requestsFound {
	found := &requestsFound{
		ends:    make([]int, len(stream)),
		startOf: make([]int, len(stream)),
		entries: make([]*pattern, len(stream)),
		pieces:  make([][]span, len(stream)),
	}
	for i := range found.startOf {
		found.startOf[i] = -1
	}
	for at := range stream {
		var best *pattern
		bestEnd := -1
		var bestPieces []span
		for _, request := range group.requests.candidates(stream, at, false) {
			var stands []span
			end := patternEnd(stream, request, at, &stands)
			if end >= 0 && (best == nil || request.words > best.words) {
				best = request
				bestEnd = end
				bestPieces = stands
			}
		}
		if best == nil {
			continue
		}
		found.ends[at] = bestEnd
		found.entries[at] = best
		found.pieces[at] = bestPieces
		if found.startOf[bestEnd-1] == -1 {
			found.startOf[bestEnd-1] = at
		}
	}
	return found
}

// negationEnding is where a negation that ends on the word at `end` starts, or -1. A negation right after a word
// of voidBefore is none ("why not").
func negationEnding(group *requestGroup, stream []token, end int) int {
	for _, negation := range group.negations {
		start := end - len(negation.bares) + 1
		if !strictAt(stream, start, negation) {
			continue
		}
		voided := start > 0 && !stream[start].breakBefore && group.voidBefore.has(stream, start-1)
		if !voided {
			return start
		}
	}
	return -1
}

// listed reports whether the request entry that starts at `start` is not the last of a list: a comma and another
// request entry follow it, or a word of conjunctions and another request entry.
func listed(group *requestGroup, stream []token, start int, requests *requestsFound) bool {
	end := requests.endAt(start)
	if end <= 0 || end >= len(stream) || stream[end].breakBefore {
		return false
	}
	if group.conjunctions.has(stream, end) {
		return end+1 < len(stream) && !stream[end+1].breakBefore && requests.endAt(end+1) > 0
	}
	return stream[end].commaBefore && requests.endAt(end) > 0
}

// negationBefore is where a negation that reaches the word at `at` starts, or -1 (SPEC.md, "It is negated").
// Going left from the word, inside its sentence part, a negation must be reached through the words of one verb
// group: auxiliaries; linked words followed by a word of `to` or of conjunctions; a conjunction directly before
// a request entry or an asking word; a softener directly after a negation, an auxiliary or a `to` word; a whole
// request entry followed by a comma or a conjunction ("never share, send or give"). A negation that is the one
// who acts (`no`, `nobody`) may be parted from the verb group by its noun.
func negationBefore(group *requestGroup, stream []token, at int, requests *requestsFound) int {
	i := at - 1
	for steps := 0; i >= 0 && steps < NegationReach; steps++ {
		next := &stream[i+1]
		current := &stream[i]
		if next.breakBefore {
			return -1
		}
		start := negationEnding(group, stream, i)
		entryStart := requests.startOf[i]
		// A comma after a request entry is crossed only into a list: the entry after the comma is itself followed
		// by a comma or a conjunction and one more entry ("never share, send or give")
		coordinated := false
		if entryStart >= 0 {
			if next.commaBefore {
				coordinated = listed(group, stream, i+1, requests)
			} else {
				coordinated = group.conjunctions.has(stream, i+1)
			}
		}
		// Two verbs of reaching somebody are one list too: "never call, text or email you to ask"
		reaching := group.linked.has(stream, i) && group.linked.has(stream, i+1)
		if next.commaBefore && !coordinated && !reaching && !(start >= 0 && group.emphasis.has(stream, i+1)) {
			return -1
		}
		if start >= 0 {
			return start
		}
		if coordinated {
			i = entryStart - 1
			continue
		}
		if group.auxiliaries.has(stream, i) {
			i--
			continue
		}
		if group.linked.has(stream, i) {
			// What follows it, up to and with the request's first word ("never ask you to request …")
			j := i + 1
			for j < at && !stream[j].breakBefore && (group.linked.has(stream, j) || group.particles.has(stream, j)) {
				j++
			}
			if !stream[j].breakBefore && (group.to.has(stream, j) || group.conjunctions.has(stream, j)) {
				i--
				continue
			}
		}
		if group.conjunctions.has(stream, i) && (requests.endAt(i+1) > 0 || group.ask.has(stream, i+1) || group.linked.has(stream, i+1)) {
			i--
			continue
		}
		if group.softeners.has(stream, i) && i > 0 && !current.breakBefore &&
			(negationEnding(group, stream, i-1) >= 0 || group.auxiliaries.has(stream, i-1) || group.to.has(stream, i-1)) {
			i--
			continue
		}
		// The noun of a negation that is the one who acts, directly before the first auxiliary of the verb group:
		// "no agent will ask", "no one from our team will ask"
		if !group.auxiliaries.has(stream, i+1) || current.commaBefore {
			return -1
		}
		return subjectNegation(group, stream, i)
	}
	return -1
}

// subjectNegation is where the negation starts whose noun is the word at `noun`, or -1: see negationBefore.
func subjectNegation(group *requestGroup, stream []token, noun int) int {
	// A pronoun is no noun: "no we will ask you" is "no", and then a sentence of its own
	if group.pronouns.has(stream, noun) || group.firstPerson.has(stream, noun) {
		return -1
	}
	ending := func(end int) int {
		if end < 0 || stream[end+1].breakBefore || stream[end+1].commaBefore {
			return -1
		}
		for _, negation := range group.subjectNegations {
			start := end - len(negation.bares) + 1
			if strictAt(stream, start, negation) {
				return start
			}
		}
		return -1
	}
	// "no agent will"
	if direct := ending(noun - 1); direct >= 0 {
		return direct
	}
	// "no one from PayEase will", "nobody at the bank will"
	before := noun - 1
	if before >= 1 && !stream[noun].breakBefore && !stream[noun].commaBefore && group.determiners.has(stream, before) {
		before--
	}
	if before >= 1 && !stream[before+1].breakBefore && !stream[before+1].commaBefore && group.prepositions.has(stream, before) {
		return ending(before - 1)
	}
	return -1
}

// conditionBefore reports whether a condition word (`if`, `unless`) stands left of the word at `before`, in its
// sentence part, with no comma between.
func conditionBefore(group *requestGroup, stream []token, before int) bool {
	for i, steps := before-1, 0; i >= 0 && steps < ConditionReach; i, steps = i-1, steps+1 {
		next := &stream[i+1]
		if next.breakBefore || next.commaBefore {
			return false
		}
		for _, condition := range group.conditions {
			if strictAt(stream, i-len(condition.bares)+1, condition) {
				return true
			}
		}
	}
	return false
}

// negated reports whether the word at `at` is negated: a negation reaches it, and no condition word stands left
// of that negation with no comma between ("if you don't verify your BVN, …" is a threat).
func negated(group *requestGroup, stream []token, at int, requests *requestsFound) bool {
	start := negationBefore(group, stream, at, requests)
	return start >= 0 && !conditionBefore(group, stream, start)
}

// entryAt is one past the last word of the entry of list that stands at `at`, inside one sentence part and with
// no comma in it; else -1.
func entryAt(stream []token, at int, list []*entry) int {
	for _, item := range list {
		if !strictAt(stream, at, item) {
			continue
		}
		comma := false
		for j := 1; j < len(item.bares); j++ {
			if stream[at+j].commaBefore {
				comma = true
			}
		}
		if !comma {
			return at + len(item.bares)
		}
	}
	return -1
}

// entryEnding is where the entry of list that ends on the word at `end` starts, with no comma in it; else -1.
func entryEnding(stream []token, end int, list []*entry) int {
	for _, item := range list {
		start := end - len(item.bares) + 1
		if start >= 0 && entryAt(stream, start, []*entry{item}) == end+1 {
			return start
		}
	}
	return -1
}

// together reports whether the words `from` and `to` stand in one sentence part with no comma between them
// (`from` before `to`).
func together(stream []token, from, to int) bool {
	if from < 0 || to >= len(stream) {
		return false
	}
	for j := from + 1; j <= to; j++ {
		if stream[j].breakBefore || stream[j].commaBefore {
			return false
		}
	}
	return true
}

// negationJustBefore reports whether a negation ends directly before the word at `at`, with at most two words of
// auxiliaries or softeners between.
func negationJustBefore(group *requestGroup, stream []token, at int) bool {
	i := at - 1
	for passed := 0; passed <= 2 && i >= 0 && together(stream, i, at); passed++ {
		if negationEnding(group, stream, i) >= 0 {
			return true
		}
		if !group.auxiliaries.has(stream, i) && !group.softeners.has(stream, i) {
			return false
		}
		i--
	}
	return false
}

// tellingEnding is where a telling-off that ends on the word at `end` starts, or -1: an entry of warnings
// ("report", "hang up") with no negation before it, or a negation followed by a word of refusals ("do not
// reply").
func tellingEnding(group *requestGroup, stream []token, end int) int {
	if start := entryEnding(stream, end, group.warnings); start >= 0 {
		if negationJustBefore(group, stream, start) {
			return -1
		}
		return start
	}
	if group.refusals.has(stream, end) && negationJustBefore(group, stream, end) {
		return end
	}
	return -1
}

// verdictAt is one past a verdict that starts at `at`: a word of being, perhaps an article, a word of verdicts
// ("is a scam"); or a word of being, "not" and the sender ("is not us"). Else -1.
func verdictAt(group *requestGroup, stream []token, at int) int {
	if !group.being.has(stream, at) {
		return -1
	}
	next := at + 1
	if !together(stream, at, next) {
		return -1
	}
	if negationEnding(group, stream, next) == next {
		if together(stream, next, next+1) && group.firstPerson.has(stream, next+1) {
			return next + 2
		}
		return -1
	}
	if group.articles.has(stream, next) {
		next++
	}
	if together(stream, at, next) && group.verdicts.has(stream, next) {
		return next + 1
	}
	return -1
}

// warnedBefore reports whether a warning stands before the one who asks, at `subject`, and is about it (SPEC.md,
// "A warning"): a telling-off or a caution, then at most two determiners, articles and prepositions; or, before
// a condition that stands directly before the subject, a verdict or a telling-off with at most one pronoun or
// object after it. No comma and no sentence end stands anywhere between.
func warnedBefore(group *requestGroup, stream []token, subject int) bool {
	i := subject - 1
	article := i >= 0 && (group.articles.has(stream, i) || group.determiners.has(stream, i))
	// "… if a caller asks", "… when someone asks"
	conditionEnd := i
	if article {
		conditionEnd = i - 1
	}
	condition := entryEnding(stream, conditionEnd, group.conditions)
	if condition >= 0 && together(stream, condition, subject) {
		before := condition - 1
		if before < 0 || !together(stream, before, condition) {
			return false
		}
		// "it is a scam if", "that's fraud when"
		for from := before - 2; from <= before; from++ {
			if from >= 0 && verdictAt(group, stream, from) == before+1 {
				return true
			}
		}
		if group.pronouns.has(stream, before) || group.objects.has(stream, before) {
			before--
		}
		return before >= 0 && together(stream, before, condition) && tellingEnding(group, stream, before) >= 0
	}
	for passed := 0; passed < 2 && i >= 0 && (group.determiners.has(stream, i) || group.articles.has(stream, i) || group.prepositions.has(stream, i)); passed++ {
		i--
	}
	if i < 0 || !together(stream, i, subject) {
		return false
	}
	return tellingEnding(group, stream, i) >= 0 || (group.cautions.has(stream, i) && !negationJustBefore(group, stream, i))
}

// warnedAfter reports whether a warning follows the request whose secret ends before `secretEnd` (SPEC.md, "A
// warning"): a verdict directly after the secret ("… is a scam"), or the clause after the next comma or
// sentence end, when it is a verdict ("it's a scam"), a telling-off at its start ("report it", "hang up"), a
// caution that ends its sentence part ("be careful."), or a short refusal ("do not share it"). Softeners at the
// start of the clause are passed over.
func warnedAfter(group *requestGroup, stream []token, secretEnd int) bool {
	if secretEnd < len(stream) && together(stream, secretEnd-1, secretEnd) && verdictAt(group, stream, secretEnd) >= 0 {
		return true
	}
	at := secretEnd
	for at < len(stream) && at < secretEnd+WarningReach && !stream[at].commaBefore && !stream[at].breakBefore {
		at++
	}
	if at >= len(stream) || at >= secretEnd+WarningReach {
		return false
	}
	inClause := func(index int) bool { return index < len(stream) && together(stream, at, index) }
	for inClause(at+1) && group.softeners.has(stream, at) {
		at++
	}
	// "it's a scam", "is fraud"
	if verdictAt(group, stream, at) >= 0 || (group.pronouns.has(stream, at) && inClause(at+1) && verdictAt(group, stream, at+1) >= 0) {
		return true
	}
	// "be careful.", "beware."
	caution := at
	if group.being.has(stream, at) && inClause(at+1) {
		caution = at + 1
	}
	if group.cautions.has(stream, caution) {
		return caution+1 == len(stream) || stream[caution+1].breakBefore
	}
	// "report it", "do not respond", "hang up on them"
	end := entryAt(stream, at, group.warnings)
	if end < 0 {
		start := at
		if inClause(start+1) && group.secondPerson.has(stream, start) {
			start++
		}
		for passed := 0; passed < 2 && inClause(start+1) && group.auxiliaries.has(stream, start); passed++ {
			start++
		}
		negation := entryAt(stream, start, group.negations)
		if negation < 0 {
			return false
		}
		next := negation
		for passed := 0; passed < 2 && inClause(next) && !group.refusals.has(stream, next) && (group.auxiliaries.has(stream, next) || group.softeners.has(stream, next)); passed++ {
			next++
		}
		if !inClause(next) || !group.refusals.has(stream, next) {
			return false
		}
		// What follows the refusal in its clause is short: "it", "it with anyone", "to such calls"
		return !inClause(next + 4)
	}
	if !inClause(end) {
		return true
	}
	if group.prepositions.has(stream, end) && inClause(end+1) {
		end++
	}
	if group.pronouns.has(stream, end) || group.objects.has(stream, end) || group.conjunctions.has(stream, end) || group.neutral.has(stream, end) || group.firstPerson.has(stream, end) {
		return true
	}
	// "ignore the call"; in French the pronoun is written like the article, and ends the clause ("signalez-le")
	return (group.determiners.has(stream, end) || group.articles.has(stream, end)) && (!inClause(end+1) || group.neutral.has(stream, end+1))
}

// asksWith reports whether the hostile one at `subject` is the one who asks with the word at `ask`. Between them
// stand only auxiliaries; or those, then a verb of its own (reaching, posing or neutral), at most six more words,
// and then the asking word, which is an asking form or has a conjunction or a relative directly before it. No
// comma stands anywhere between, and none of the six words is the sender's, unless the verb is one of posing.
func asksWith(group *requestGroup, stream []token, subject, ask int) bool {
	for k := subject + 1; k <= ask; k++ {
		if stream[k].commaBefore {
			return false
		}
	}
	k := subject + 1
	for k < ask && group.auxiliaries.has(stream, k) {
		k++
	}
	if k == ask {
		return true
	}
	posing := entryAt(stream, k, group.posing) >= 0
	if !posing && !group.reaching.has(stream, k) && !group.neutral.has(stream, k) {
		return false
	}
	// The word that joins the asking word stands after the verb: in "a scammer whoever asks" the verb is that
	// word itself, and nothing joins
	joined := ask-1 > k && (group.conjunctions.has(stream, ask-1) || group.relatives.has(stream, ask-1))
	// Somebody who pretends is known for what he is, whatever word he asks with
	if !joined && !posing && !group.askingForms.has(stream, ask) {
		return false
	}
	until := ask
	if joined {
		until = ask - 1
	}
	if until-(k+1) > 6 {
		return false
	}
	if !posing {
		for j := k + 1; j < until; j++ {
			if group.firstPerson.has(stream, j) {
				return false
			}
		}
	}
	return true
}

// reported reports whether the request that starts at `at` is someone else's, reported in a warning (SPEC.md,
// "It is someone else's, in a warning"): "if anyone asks you to share your PIN, report it". words are the words
// of the request entry as it stands in the text, without what stands between its pieces.
func reported(group *requestGroup, stream []token, at int, words []span, secretEnd int) bool {
	// The asking word: one of the request entry's own words ("asks you for"), or the one left of the `to` word
	// before the request ("asks you to share")
	ask := -1
	for _, piece := range words {
		for j := piece[0]; j < piece[1] && ask < 0; j++ {
			if group.ask.has(stream, j) {
				ask = j
			}
		}
	}
	if ask < 0 {
		if at < 2 || stream[at].breakBefore || !group.to.has(stream, at-1) {
			return false
		}
		skippable := func(i int) bool {
			return group.objects.has(stream, i) || group.auxiliaries.has(stream, i) || group.linked.has(stream, i) ||
				group.conjunctions.has(stream, i) || group.softeners.has(stream, i)
		}
		i := at - 2
		for i >= 0 && !stream[i+1].breakBefore && !group.ask.has(stream, i) && skippable(i) {
			i--
		}
		if i < 0 || stream[i+1].breakBefore || !group.ask.has(stream, i) {
			return false
		}
		for j := i + 1; j < at; j++ {
			if group.firstPerson.has(stream, j) {
				return false
			}
		}
		ask = i
	}
	// Who asks: looked for up to ReportReach words left of the asking word. The asking word itself may say that
	// somebody will ask ("demandera")
	announced := group.announcing.has(stream, ask)
	for j := ask - 1; j >= 0 && j >= ask-ReportReach; j-- {
		current := &stream[j]
		if stream[j+1].breakBefore {
			return false
		}
		if group.firstPerson.has(stream, j) {
			// The sender, as the one somebody pretends to be: "pretend to be us", "claiming to be from our team"
			k := j - 1
			start := -1
			for passed := 0; passed <= 3 && k >= 0 && together(stream, k, j); passed++ {
				start = entryEnding(stream, k, group.posing)
				if start >= 0 || !(group.to.has(stream, k) || group.being.has(stream, k) || group.prepositions.has(stream, k)) {
					break
				}
				k--
			}
			if start < 0 {
				return false
			}
			j = start + 1
			continue
		}
		if group.announcing.has(stream, j) {
			announced = true
		}
		before := -1
		if j > 0 && !current.breakBefore {
			before = j - 1
		}
		// Somebody who pretends is a hostile one: "someone pretending to be from PayEase"
		pretender := group.neutral.has(stream, j) && together(stream, j, j+1) && entryAt(stream, j+1, group.posing) >= 0
		if group.hostile.has(stream, j) || pretender {
			if asksWith(group, stream, j, ask) {
				return true
			}
			continue
		}
		// "they", "it" directly after a condition are whoever it may be: "if they ask for your PIN, …"
		whoever := group.thirdPerson.has(stream, j) && before >= 0 && !current.commaBefore && entryEnding(stream, j-1, group.conditions) >= 0
		if !whoever {
			if !group.neutral.has(stream, j) {
				continue
			}
			// Right after a verb of its own group, or after the hostile one, it is a verb ("may call"), and who
			// asks stands further left. After a word of `to` it is what the verb is about ("reply to texts that
			// ask")
			if before >= 0 && ((group.auxiliaries.has(stream, before) && !group.to.has(stream, before)) || group.hostile.has(stream, before)) {
				continue
			}
			// Right after a verb of reaching somebody it is what somebody sends, and who sends it stands further left
			if before >= 0 && group.reaching.has(stream, before) {
				continue
			}
			// The sender's own: "our caller", "this message"
			if before >= 0 && (group.firstPerson.has(stream, before) || group.demonstratives.has(stream, before)) {
				return false
			}
		}
		// Somebody will ask: an announcement, whatever is said around it
		if announced {
			return false
		}
		if !whoever && warnedBefore(group, stream, j) {
			return true
		}
		// A question about somebody's request speaks of whoever asks, like a condition: "Did someone ask for your
		// PIN? Report it"
		general := whoever || group.askingForms.has(stream, ask) || group.relatives.has(stream, ask-1) || stream[ask].question || conditionBefore(group, stream, j)
		return general && warnedAfter(group, stream, secretEnd)
	}
	return false
}

// readersOwn reports whether the request that starts at `at` says what the reader needs, and so asks nothing:
// one of the words of its entry is a word of own ("need", "request") and, left of it through auxiliaries only,
// stands a word of secondPerson that starts its clause ("you'll need your PIN to pay", "all you need is").
func readersOwn(group *requestGroup, stream []token, at int, words []span) bool {
	own := false
	for _, piece := range words {
		for j := piece[0]; j < piece[1]; j++ {
			if group.own.has(stream, j) {
				own = true
			}
		}
	}
	if !own {
		return false
	}
	i := at - 1
	for i >= 0 && !stream[i+1].breakBefore && !stream[i+1].commaBefore && group.auxiliaries.has(stream, i) {
		i--
	}
	if i < 0 || stream[i+1].breakBefore || stream[i+1].commaBefore || !group.secondPerson.has(stream, i) {
		return false
	}
	reader := &stream[i]
	if i == 0 || reader.breakBefore || reader.commaBefore {
		return true
	}
	before := &stream[i-1]
	if group.subordinators.has(stream, i-1) {
		return true
	}
	for _, condition := range group.conditions {
		if strictAt(stream, i-len(condition.bares), condition) {
			return true
		}
	}
	return (group.openers.has(stream, i-1) || group.conjunctions.has(stream, i-1)) && (i == 1 || before.breakBefore || before.commaBefore)
}

// secretAt is a secret word found at a word of a reading.
type secretAt struct {
	end     int
	written string
	// marked is the word as folded with its marks, when the secret is one word written with marks ("" else).
	marked string
}

// foundRequest is a request found in one reading, and whether it is excused.
type foundRequest struct {
	value   string
	excused bool
	reading int
}

// SecretRequests gives the requests for secrets in a text (SPEC.md, "Requests for secrets"): a request word
// followed, within RequestReach words and inside one sentence part, by a secret word; unless the request is
// negated, is someone else's reported in a warning, says what the reader needs, or stands inside an allowed
// phrase. Each is returned once, as `<request word> … <secret word>` in the lists' own spelling. Plain mentions
// of a secret are not requests.
//
// TypeScript: secretRequests.
//
//	rules := NewSecretRequestRules([]string{"en"}, nil, nil)
//	found := SecretRequests(PrepareText("Enter your PIN"), rules, NewWordList(nil, nil)) // ["enter … pin"]
func SecretRequests(text *PreparedText, rules *SecretRequestRules, list *WordList) []string {
	if len(rules.groups) == 0 {
		return []string{}
	}
	streams := streamsOf(text)
	// Each request found, by the order it is read in and where its words stand there. The first reading that
	// finds a request decides whether it is excused, and what a later reading makes of it changes nothing
	found := map[string]*foundRequest{}
	var foundOrder []*foundRequest
	places := placesOf(text, streams, list)
	for index, read := range streams {
		stream := read.tokens
		family := text.families[index]
		note := func(key, written string, isExcused bool) {
			earlier, ok := found[key]
			if !ok {
				item := &foundRequest{value: written, excused: isExcused, reading: index}
				found[key] = item
				foundOrder = append(foundOrder, item)
			} else if isExcused && earlier.reading == index {
				earlier.excused = true
			}
		}
		place := func(at int) string { return itoa(stream[at].offset) }
		// Where each secret word starts, with where it ends: the first entry of the list that matches there
		secrets := map[int]secretAt{}
		var secretStarts []int
		for at := range stream {
			for _, secret := range rules.secrets.candidates(stream, at, true) {
				end := wordsEnd(stream, at, secret, true, 0)
				if end < 0 {
					continue
				}
				item := secretAt{end: end, written: secret.written}
				if end == at+1 && stream[at].raw != stream[at].bare {
					item.marked = stream[at].raw
				}
				secrets[at] = item
				secretStarts = append(secretStarts, at)
				break
			}
		}
		if len(secrets) == 0 {
			continue
		}
		covered := places(family)
		// A value a phone fills in is not signed and may be any few words: it is read as a word that asks.
		// Nothing excuses it but an allowed phrase, since the value may as well end one sentence and start the next
		for at := range stream {
			name := stream[at].placeholder
			if name == "" || !PlaceholderValues[name].Words {
				continue
			}
			for start := at + 1; start <= at+1+RequestReach && start < len(stream); start++ {
				if stream[start].breakBefore {
					break
				}
				secret, ok := secrets[start]
				if !ok {
					continue
				}
				note(family+":"+place(at)+":value", "{"+name+"} … "+secret.written, inside(stream, at, secret.end, covered))
				break
			}
		}
		// The words as the excuses read them: with a comma wherever a pause stands. A request is found across a
		// dash, a colon or an ellipsis ("Enter your – PIN"); an excuse is not carried across one
		paused := false
		for i := range stream {
			if stream[i].pauseBefore && !stream[i].commaBefore {
				paused = true
			}
		}
		view := stream
		if paused {
			view = make([]token, len(stream))
			copy(view, stream)
			for i := range view {
				if view[i].pauseBefore && !view[i].commaBefore {
					view[i].commaBefore = true
				}
			}
		}
		for _, group := range rules.groups {
			requests := requestsOf(group, stream)
			// The request entries that the excuses speak of, found in those words
			var viewed *requestsFound
			context := func() *requestsFound {
				if viewed == nil {
					if paused {
						viewed = requestsOf(group, view)
					} else {
						viewed = requests
					}
				}
				return viewed
			}
			// An excuse holds only when it holds both ways: with a comma read at every pause, and with a space
			// read there. So a pause carries no excuse across it, and gives none either
			both := func(holds func(words []token, found *requestsFound) bool) bool {
				return holds(view, context()) && (!paused || holds(stream, requests))
			}
			// `at` is where the request starts, `words` the words of its entry, `to` the end of everything it is
			// made of
			excused := func(at int, words []span, to int, isEntry bool) bool {
				if inside(stream, at, to, covered) {
					return true
				}
				if !stream[at].question && both(func(read []token, found *requestsFound) bool { return negated(group, read, at, found) }) {
					return true
				}
				if both(func(read []token, _ *requestsFound) bool { return reported(group, read, at, words, to) }) {
					return true
				}
				return isEntry && both(func(read []token, _ *requestsFound) bool { return readersOwn(group, read, at, words) })
			}
			for at := range stream {
				bestEnd := requests.ends[at]
				best := requests.entries[at]
				if best == nil {
					continue
				}
				// An entry with a placeholder among its words is the same request as the placeholder's own, when
				// that one is reported: nothing more is looked for at this word
				known := false
				for j := at; j < bestEnd && !known; j++ {
					if stream[j].placeholder != "" {
						if item, ok := found[family+":"+place(j)+":value"]; ok && !item.excused {
							known = true
						}
					}
				}
				if known {
					continue
				}
				for start := bestEnd; start <= bestEnd+RequestReach && start < len(stream); start++ {
					if start > at && stream[start].breakBefore {
						break
					}
					secret, ok := secrets[start]
					if !ok || (secret.marked != "" && group.ownMarked[secret.marked]) {
						continue
					}
					pieces := requests.pieces[at]
					if pieces == nil {
						pieces = []span{{at, bestEnd}}
					}
					note(family+":"+place(at)+":"+place(start), best.written+" … "+secret.written, excused(at, pieces, secret.end, true))
					break
				}
			}
			if group.after.size == 0 {
				continue
			}
			for _, start := range secretStarts {
				secret := secrets[start]
				if secret.marked != "" && group.ownMarked[secret.marked] {
					continue
				}
				for at := secret.end; at <= secret.end+RequestGap && at < len(stream); at++ {
					if stream[at].breakBefore {
						break
					}
					var matched *entry
					end := -1
					for _, word := range group.after.candidates(stream, at, false) {
						end = wordsEnd(stream, at, word, false, 0)
						if end >= 0 {
							matched = word
							break
						}
					}
					if matched == nil {
						continue
					}
					note(family+":"+place(start)+":after", secret.written+" … "+matched.written, excused(start, []span{{start, secret.end}}, end, false))
					break
				}
			}
		}
	}
	out := []string{}
	for _, item := range foundOrder {
		if !item.excused && !contains(out, item.value) {
			out = append(out, item.value)
		}
	}
	return out
}
