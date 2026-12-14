// Port of signing/src/data.ts: the fixed tables of the text and address rules (SPEC.md, "Text rules").
//
// The TypeScript reference writes its tables out in source (and in the generated unicode-data.ts and tlds.ts);
// this port reads the same tables from data.json and fold.json, copies of server/conformance/vectors/signing
// embedded in the package. vectors_test.go fails when a copy differs from the vector file by one byte, so the
// tables can only change together with the vectors (SPEC.md section 20: "An implementation reads its tables
// from fold.json and data.json, or from a copy made from them that its own tests hold to these two files").
// Nothing here asks Go about Unicode, so one text gets one answer in every language and on every runtime.

package textrules

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

//go:embed data.json
var dataJSON []byte

//go:embed fold.json
var foldJSON []byte

// Range is an inclusive pair of code points: [low, high].
type Range [2]rune

// InRanges reports whether the code point is inside one of the ranges, which are sorted and don't overlap.
//
//	if InRanges(0x5d0, RightToLeft) { ... } // Hebrew alef is set from the right
func InRanges(codePoint rune, ranges []Range) bool {
	low, high := 0, len(ranges)-1
	for low <= high {
		middle := (low + high) / 2
		item := ranges[middle]
		switch {
		case codePoint < item[0]:
			high = middle - 1
		case codePoint > item[1]:
			low = middle + 1
		default:
			return true
		}
	}
	return false
}

// RequestWords are the words of one language that turn a mention of a secret into a request for it, and the
// ones that undo that (SPEC.md, "Requests for secrets"). Each field is one list of data.json's `request_words`.
type RequestWords struct {
	// Requests are the words that ask: `enter`, `reply with`, `call ... with` (`...` stands for up to three words).
	Requests []string `json:"requests"`
	// After are the words that ask and come after the secret (`is required`).
	After []string `json:"after"`
	// Own are the words of Requests that say what somebody needs, in the form the reader takes as their subject.
	Own []string `json:"own"`
	// SecondPerson is the reader: `you`.
	SecondPerson []string `json:"secondPerson"`
	// Subordinators are the words after which a clause starts wherever they stand (`that`, `because`).
	Subordinators []string `json:"subordinators"`
	// Openers start a clause only where they stand first (`all`, `now`).
	Openers []string `json:"openers"`
	// Negations say the opposite: `never`, `do not`.
	Negations []string `json:"negations"`
	// SubjectNegations are negations that are the one who acts (`no`, `nobody`).
	SubjectNegations []string `json:"subjectNegations"`
	// Prepositions, Determiners and Pronouns may stand between a subject negation and its verb group.
	Prepositions []string `json:"prepositions"`
	// Determiners: `the`, `our`, `any`.
	Determiners []string `json:"determiners"`
	// Pronouns: `i`, `we`, `you`: never the noun of a subject negation.
	Pronouns []string `json:"pronouns"`
	// Auxiliaries are words of one verb group: `ever`, `to`, `will`, `have`.
	Auxiliaries []string `json:"auxiliaries"`
	// Linked are objects and verbs of their own (`you`, `call`, `ask`).
	Linked []string `json:"linked"`
	// Particles may stand between a linked word and the `to` word after it (French `pas`).
	Particles []string `json:"particles"`
	// Conjunctions: `and`, `or`, `nor`.
	Conjunctions []string `json:"conjunctions"`
	// Softeners: `just`, `simply`, `please`.
	Softeners []string `json:"softeners"`
	// Emphasis belongs to the negation before it even over a comma: `never, ever`.
	Emphasis []string `json:"emphasis"`
	// VoidBefore: a negation right after one of these is no negation (`why not`).
	VoidBefore []string `json:"voidBefore"`
	// Conditions: `if`, `unless`.
	Conditions []string `json:"conditions"`
	// Ask, Objects and To make "… asks you to …".
	Ask []string `json:"ask"`
	// Objects: who is asked.
	Objects []string `json:"objects"`
	// To: the word before the request.
	To []string `json:"to"`
	// AskingForms are asking words that speak of whoever asks: `asking`.
	AskingForms []string `json:"askingForms"`
	// Announcing words say what will happen (`will`, `may`).
	Announcing []string `json:"announcing"`
	// Hostile names who a warning is about: `scammers`.
	Hostile []string `json:"hostile"`
	// Neutral names who a warning may be about: `anyone`, `a call`.
	Neutral []string `json:"neutral"`
	// Warnings say what to do: `report`, `ignore`, `hang up`.
	Warnings []string `json:"warnings"`
	// Cautions tell the reader to take care: `careful`, `beware`.
	Cautions []string `json:"cautions"`
	// Reaching are the verbs of reaching somebody: `call`, `texting`, `send`.
	Reaching []string `json:"reaching"`
	// Posing are the verbs of pretending: `pretending to`, `posing as`.
	Posing []string `json:"posing"`
	// ThirdPerson: `they`, `he`, `she`, `it`.
	ThirdPerson []string `json:"thirdPerson"`
	// Demonstratives: `this`, `these`.
	Demonstratives []string `json:"demonstratives"`
	// Relatives: `who`, `that`, `which`.
	Relatives []string `json:"relatives"`
	// Verdicts: `scam`, `fraud`, counted only after a word of Being.
	Verdicts []string `json:"verdicts"`
	// Being: `is`, `are`.
	Being []string `json:"being"`
	// Articles: `a`, `an`, `the`.
	Articles []string `json:"articles"`
	// Refusals make a warning after a negation: `do not respond`.
	Refusals []string `json:"refusals"`
	// FirstPerson makes it the sender's own request after all: `we`, `our`.
	FirstPerson []string `json:"firstPerson"`
}

// PlaceholderValue is what a signer takes a filled-in value for: whether it may be any few words, and the most
// digits it can bring next to the digits of the text.
type PlaceholderValue struct {
	Words  bool `json:"words"`
	Digits int  `json:"digits"`
}

// ValueShape holds the limits of one name a phone fills in (SPEC.md, "Values filled in on the phone").
type ValueShape struct {
	MaxCharacters int
	MaxWords      int
	MaxDigits     int
	// Year: the name may instead hold one run of four digits that is a year of ValueYears.
	Year bool
	// Phrase: the name is long enough to say something, so it may hold no request or contact word.
	Phrase bool
	// Punctuation holds the characters that may stand between or after its letters.
	Punctuation string
}

// ValueScript holds the letters a value may hold in one script, and the combining marks that script may
// carry besides ValueMarks.
type ValueScript struct {
	Name   string
	Ranges []Range
	Marks  []Range
}

// The tables. They are filled in once, from the embedded files, before anything else of the package runs.
// They must never be changed.
var (
	// UnicodeVersion and TableVersion name the tables; a signer reports them as "<unicode>-<table>".
	UnicodeVersion string
	// TableVersion is raised whenever a table changes.
	TableVersion int
	// TLDListVersion is the version of the list of top-level domains.
	TLDListVersion string

	// FoldRemove holds the code points dropped by folding: invisible characters, direction marks, variation
	// selectors, tags.
	FoldRemove []Range
	// FoldMap is what every other code point is read as. A code point that isn't here stays as it is.
	FoldMap map[rune][]rune
	// Marks are accents, tone marks and enclosing marks: kept in a folded text, set aside when a word is compared.
	Marks []Range
	// Separators are the characters from U+0080 up that end a word.
	Separators []Range
	// RightToLeft is what a screen sets from right to left (bidirectional classes R, AL, AN).
	RightToLeft []Range
	// LeftToRight, EuropeanNumbers and NonspacingMarks say how a screen sets every other code point from U+0080
	// up, by its bidirectional class (L, EN, NSM). What is in none of them is neutral.
	LeftToRight []Range
	// EuropeanNumbers: bidirectional class EN.
	EuropeanNumbers []Range
	// NonspacingMarks: bidirectional class NSM.
	NonspacingMarks []Range
	// Capitals and SmallLetters from U+0080 up, of every script that has the two.
	Capitals []Range
	// SmallLetters: see Capitals.
	SmallLetters []Range
	// LineControls part a line on some screens and not on others.
	LineControls []rune
	// DirectionOverrides are the embeddings, overrides and isolates: a text that holds one is refused.
	DirectionOverrides []rune
	// DirectionMarks are U+061C, U+200E and U+200F.
	DirectionMarks []rune
	// RightToLeftMarks are the direction marks set from the right.
	RightToLeftMarks []rune
	// LeftToRightMark is the direction mark set from the left.
	LeftToRightMark rune

	// Skeleton gives the letter a look-alike sign or digit is read as when a word is compared (`1` is `i`).
	Skeleton map[rune]string
	// InnerSigns count as part of a word with an ASCII letter or digit on both sides (`p@ss`).
	InnerSigns string
	// JoinedMiddle is the most characters the middle one of three words may have for the three to be one.
	JoinedMiddle int
	// UnspacedScripts are scripts written without spaces: an entry in one is looked for anywhere in a text.
	UnspacedScripts []Range
	// ClauseEnds end a sentence part, unless a word character stands directly on both sides.
	ClauseEnds string
	// Pauses: a hyphen, the dashes, the bullets and the middle dot.
	Pauses string
	// OpenWords never end a sentence (`your`, `the`).
	OpenWords []string
	// Quotes are the quotation marks, as folding leaves them.
	Quotes string
	// WordJoiners part nothing with a word character directly on both sides (`12:30`, `and/or`).
	WordJoiners string
	// QuestionMarks: `?` and the Arabic question mark.
	QuestionMarks string
	// Commas: `,` and the Arabic and ideographic commas.
	Commas string
	// LineBreaks: one is a space; two or more end a sentence part.
	LineBreaks string
	// LineEnds end a line on a screen.
	LineEnds string
	// NumberSigns is how many signs may stand between two groups of one number.
	NumberSigns int
	// NumberDashes are letters drawn as a dash, a dot or a colon: signs between two groups of digits.
	NumberDashes string
	// NumberJoiners belong to a number with a digit directly on both sides (`1,500.50`).
	NumberJoiners string
	// Spaces inside a line: U+0020 and the tab.
	Spaces string
	// OtherSpaces are every other space and line separator.
	OtherSpaces []Range

	// RequestReach is how many words may stand between a request word and its secret.
	RequestReach int
	// RequestGap is how many words `...` in a request entry stands for, at most.
	RequestGap int
	// ReportReach is how far back from "asks you to" a warning's subject is looked for.
	ReportReach int
	// NegationReach is how many words left of a request word a negation is looked for.
	NegationReach int
	// ConditionReach is how many words left of a negation a condition is looked for.
	ConditionReach int
	// WarningReach is how many words around a request a warning word is looked for.
	WarningReach int

	// SecretWords are the secret words by list (`all`, then each language), in SecretWordLists order.
	SecretWords map[string][]string
	// SecretWordLists are the keys of SecretWords in the order data.json writes them.
	SecretWordLists []string
	// RequestWordsByLanguage are the built-in request words, by language (TypeScript: REQUEST_WORDS).
	RequestWordsByLanguage map[string]RequestWords
	// RequestLanguages are the languages that have built-in request words.
	RequestLanguages []string

	// CurrencySigns: a long number next to one is an amount of money.
	CurrencySigns string
	// CurrencyWords: a long number next to one (lowercase) is an amount of money.
	CurrencyWords []string
	// CurrencyPrefixes count only straight before the digits (`N2500000`).
	CurrencyPrefixes []string
	// DigitLetters are read as digits inside a run of digits (`O8O3`).
	DigitLetters map[rune]rune
	// TopLevelDomains holds every top-level domain, lowercase, in its ASCII form.
	TopLevelDomains []string
	// UnicodeTopLevelDomains holds the top-level domains of other scripts, in their own letters.
	UnicodeTopLevelDomains []string
	// ClikgateLinkDomains are the domains Clikgate serves links on.
	ClikgateLinkDomains []string
	// SharedSuffixes are names under which anybody can get a host of their own.
	SharedSuffixes []string
	// SharedSecondLevels are second levels many countries hand out (`co.uk`).
	SharedSecondLevels []string
	// UnsafeSchemes open another app or a system feature.
	UnsafeSchemes []string

	// Placeholders are the values a text may be filled with on the phone.
	Placeholders []string
	// PlaceholderValues says what a signer takes each filled-in value for.
	PlaceholderValues map[string]PlaceholderValue
	// PlaceholderSigns join a placeholder to what stands on their other side.
	PlaceholderSigns string
	// PlaceholderSoftSigns join only before a letter, a digit, a mark or another placeholder.
	PlaceholderSoftSigns string
	// UTMParameters are query parameters every web address may carry.
	UTMParameters []string
	// SchemaVersions are the layout versions this core knows.
	SchemaVersions []int
	// LanguageNames are readable names for language codes in a refusal.
	LanguageNames map[string]string

	// MaxTextCodePoints is the most code points one text may hold.
	MaxTextCodePoints int
	// MaxDocumentTextCodePoints is the most code points all the texts of one document may hold together.
	MaxDocumentTextCodePoints int
	// MaxTexts is the most texts one document may hold.
	MaxTexts int
	// MaxActions is the most actions one document may hold.
	MaxActions int
	// MaxShownTextCodePoints is the most code points a signer reads of a document's texts as a phone shows them.
	MaxShownTextCodePoints int

	// ValueShapes holds the limits of each name a phone fills in.
	ValueShapes map[string]ValueShape
	// ValueYears are the years a name may hold as its one run of four digits: [low, high].
	ValueYears [2]int
	// ValueAbbreviations are what a full stop may follow in a name (`st`, `ltd`).
	ValueAbbreviations []string
	// ValueMarks are the combining marks any value letter may carry.
	ValueMarks []Range
	// ValueMaxMarks is the most combining marks one letter of a value may carry.
	ValueMaxMarks int
	// ValueScripts are the letters a value may hold, by script, in the order of data.json.
	ValueScripts []ValueScript
	// ValueContactWordList holds the words that tell a reader how to reach somebody, as the signer's list writes
	// them (TypeScript: VALUE_CONTACT_WORDS). ValueContactWords gives them as a phone compares them.
	ValueContactWordList []string
	// ValueHeldWords are words of the signer's lists that an app's tables don't hold yet.
	ValueHeldWords []string
)

// The fields of data.json, as they are read. Lists of single characters are joined into one string.
type dataFile struct {
	UnicodeVersion            string                      `json:"unicode_version"`
	TableVersion              int                         `json:"table_version"`
	Marks                     []Range                     `json:"marks"`
	Separators                []Range                     `json:"separators"`
	RightToLeft               []Range                     `json:"right_to_left"`
	LeftToRight               []Range                     `json:"left_to_right"`
	EuropeanNumbers           []Range                     `json:"european_numbers"`
	NonspacingMarks           []Range                     `json:"nonspacing_marks"`
	Capitals                  []Range                     `json:"capitals"`
	SmallLetters              []Range                     `json:"small_letters"`
	LineControls              []rune                      `json:"line_controls"`
	DirectionOverrides        []rune                      `json:"direction_overrides"`
	DirectionMarks            []rune                      `json:"direction_marks"`
	RightToLeftMarks          []rune                      `json:"right_to_left_marks"`
	LeftToRightMark           rune                        `json:"left_to_right_mark"`
	Skeleton                  map[string]string           `json:"skeleton"`
	InnerSigns                []string                    `json:"inner_signs"`
	JoinedMiddle              int                         `json:"joined_middle"`
	UnspacedScripts           []Range                     `json:"unspaced_scripts"`
	ClauseEnds                []string                    `json:"clause_ends"`
	Pauses                    []string                    `json:"pauses"`
	OpenWords                 []string                    `json:"open_words"`
	Quotes                    []string                    `json:"quotes"`
	WordJoiners               []string                    `json:"word_joiners"`
	QuestionMarks             []string                    `json:"question_marks"`
	Commas                    []string                    `json:"commas"`
	LineBreaks                []string                    `json:"line_breaks"`
	LineEnds                  []string                    `json:"line_ends"`
	NumberSigns               int                         `json:"number_signs"`
	NumberDashes              []string                    `json:"number_dashes"`
	NumberJoiners             []string                    `json:"number_joiners"`
	Spaces                    []string                    `json:"spaces"`
	OtherSpaces               []Range                     `json:"other_spaces"`
	RequestReach              int                         `json:"request_reach"`
	RequestGap                int                         `json:"request_gap"`
	ReportReach               int                         `json:"report_reach"`
	NegationReach             int                         `json:"negation_reach"`
	ConditionReach            int                         `json:"condition_reach"`
	WarningReach              int                         `json:"warning_reach"`
	SecretWords               json.RawMessage             `json:"secret_words"`
	RequestWords              map[string]RequestWords     `json:"request_words"`
	RequestLanguages          []string                    `json:"request_languages"`
	CurrencySigns             []string                    `json:"currency_signs"`
	CurrencyWords             []string                    `json:"currency_words"`
	CurrencyPrefixes          []string                    `json:"currency_prefixes"`
	DigitLetters              map[string]string           `json:"digit_letters"`
	TLDListVersion            string                      `json:"tld_list_version"`
	TopLevelDomains           []string                    `json:"top_level_domains"`
	UnicodeTopLevelDomains    []string                    `json:"unicode_top_level_domains"`
	ClikgateLinkDomains       []string                    `json:"clikgate_link_domains"`
	SharedSuffixes            []string                    `json:"shared_suffixes"`
	SharedSecondLevels        []string                    `json:"shared_second_levels"`
	UnsafeSchemes             []string                    `json:"unsafe_schemes"`
	Placeholders              []string                    `json:"placeholders"`
	PlaceholderValues         map[string]PlaceholderValue `json:"placeholder_values"`
	PlaceholderSigns          []string                    `json:"placeholder_signs"`
	PlaceholderSoftSigns      []string                    `json:"placeholder_soft_signs"`
	UTMParameters             []string                    `json:"utm_parameters"`
	SchemaVersions            []int                       `json:"schema_versions"`
	LanguageNames             map[string]string           `json:"language_names"`
	MaxTextCodePoints         int                         `json:"max_text_code_points"`
	MaxDocumentTextCodePoints int                         `json:"max_document_text_code_points"`
	MaxTexts                  int                         `json:"max_texts"`
	MaxActions                int                         `json:"max_actions"`
	MaxShownTextCodePoints    int                         `json:"max_shown_text_code_points"`
	ValueShapes               map[string]valueShapeFile   `json:"value_shapes"`
	ValueYears                [2]int                      `json:"value_years"`
	ValueAbbreviations        []string                    `json:"value_abbreviations"`
	ValueMarks                []Range                     `json:"value_marks"`
	ValueMaxMarks             int                         `json:"value_max_marks"`
	ValueLetters              []valueLettersFile          `json:"value_letters"`
	ValueHeldWords            []string                    `json:"value_held_words"`
}

type valueShapeFile struct {
	MaxCharacters int      `json:"max_characters"`
	MaxWords      int      `json:"max_words"`
	MaxDigits     int      `json:"max_digits"`
	Year          bool     `json:"year"`
	Phrase        bool     `json:"phrase"`
	Punctuation   []string `json:"punctuation"`
}

type valueLettersFile struct {
	Script string  `json:"script"`
	Marks  []Range `json:"marks"`
	Ranges []struct {
		From  rune     `json:"from"`
		To    rune     `json:"to"`
		Bases []string `json:"bases"`
	} `json:"ranges"`
}

// The fields of fold.json.
type foldFile struct {
	UnicodeVersion string            `json:"unicode_version"`
	TableVersion   int               `json:"table_version"`
	Remove         []Range           `json:"remove"`
	Map            map[string]string `json:"map"`
	Samples        []struct {
		Text   string `json:"text"`
		Folded string `json:"folded"`
	} `json:"samples"`
}

// The tables are read when the package starts. loadTables also makes the tables that are made from them
// (buildDerivedTables), so nothing is made from a table that is still empty.
var _ = loadTables()

// loadTables reads data.json and fold.json into the package's tables. The files are part of the package, so a
// problem with them is a broken build: it stops the program at start, and the tests find it first.
func loadTables() bool {
	var data dataFile
	if err := json.Unmarshal(dataJSON, &data); err != nil {
		panic(fmt.Sprintf("textrules: data.json can't be read: %v", err))
	}
	var fold foldFile
	if err := json.Unmarshal(foldJSON, &fold); err != nil {
		panic(fmt.Sprintf("textrules: fold.json can't be read: %v", err))
	}
	if fold.UnicodeVersion != data.UnicodeVersion || fold.TableVersion != data.TableVersion {
		panic("textrules: data.json and fold.json name different tables")
	}
	UnicodeVersion = data.UnicodeVersion
	TableVersion = data.TableVersion
	TLDListVersion = data.TLDListVersion

	FoldRemove = fold.Remove
	FoldMap = make(map[rune][]rune, len(fold.Map))
	for from, to := range fold.Map {
		FoldMap[mustHex(from)] = hexPoints(to)
	}
	Marks = data.Marks
	Separators = data.Separators
	RightToLeft = data.RightToLeft
	LeftToRight = data.LeftToRight
	EuropeanNumbers = data.EuropeanNumbers
	NonspacingMarks = data.NonspacingMarks
	Capitals = data.Capitals
	SmallLetters = data.SmallLetters
	LineControls = data.LineControls
	DirectionOverrides = data.DirectionOverrides
	DirectionMarks = data.DirectionMarks
	RightToLeftMarks = data.RightToLeftMarks
	LeftToRightMark = data.LeftToRightMark

	Skeleton = make(map[rune]string, len(data.Skeleton))
	for from, to := range data.Skeleton {
		Skeleton[singleRune(from)] = to
	}
	InnerSigns = strings.Join(data.InnerSigns, "")
	JoinedMiddle = data.JoinedMiddle
	UnspacedScripts = data.UnspacedScripts
	ClauseEnds = strings.Join(data.ClauseEnds, "")
	Pauses = strings.Join(data.Pauses, "")
	OpenWords = data.OpenWords
	Quotes = strings.Join(data.Quotes, "")
	WordJoiners = strings.Join(data.WordJoiners, "")
	QuestionMarks = strings.Join(data.QuestionMarks, "")
	Commas = strings.Join(data.Commas, "")
	LineBreaks = strings.Join(data.LineBreaks, "")
	LineEnds = strings.Join(data.LineEnds, "")
	NumberSigns = data.NumberSigns
	NumberDashes = strings.Join(data.NumberDashes, "")
	NumberJoiners = strings.Join(data.NumberJoiners, "")
	Spaces = strings.Join(data.Spaces, "")
	OtherSpaces = data.OtherSpaces

	RequestReach = data.RequestReach
	RequestGap = data.RequestGap
	ReportReach = data.ReportReach
	NegationReach = data.NegationReach
	ConditionReach = data.ConditionReach
	WarningReach = data.WarningReach

	SecretWordLists, SecretWords = orderedLists(data.SecretWords)
	RequestWordsByLanguage = data.RequestWords
	RequestLanguages = data.RequestLanguages

	CurrencySigns = strings.Join(data.CurrencySigns, "")
	CurrencyWords = data.CurrencyWords
	CurrencyPrefixes = data.CurrencyPrefixes
	DigitLetters = make(map[rune]rune, len(data.DigitLetters))
	for from, to := range data.DigitLetters {
		DigitLetters[singleRune(from)] = singleRune(to)
	}
	TopLevelDomains = data.TopLevelDomains
	UnicodeTopLevelDomains = data.UnicodeTopLevelDomains
	ClikgateLinkDomains = data.ClikgateLinkDomains
	SharedSuffixes = data.SharedSuffixes
	SharedSecondLevels = data.SharedSecondLevels
	UnsafeSchemes = data.UnsafeSchemes

	Placeholders = data.Placeholders
	PlaceholderValues = data.PlaceholderValues
	PlaceholderSigns = strings.Join(data.PlaceholderSigns, "")
	PlaceholderSoftSigns = strings.Join(data.PlaceholderSoftSigns, "")
	UTMParameters = data.UTMParameters
	SchemaVersions = data.SchemaVersions
	LanguageNames = data.LanguageNames

	MaxTextCodePoints = data.MaxTextCodePoints
	MaxDocumentTextCodePoints = data.MaxDocumentTextCodePoints
	MaxTexts = data.MaxTexts
	MaxActions = data.MaxActions
	MaxShownTextCodePoints = data.MaxShownTextCodePoints

	ValueShapes = make(map[string]ValueShape, len(data.ValueShapes))
	for name, shape := range data.ValueShapes {
		ValueShapes[name] = ValueShape{
			MaxCharacters: shape.MaxCharacters,
			MaxWords:      shape.MaxWords,
			MaxDigits:     shape.MaxDigits,
			Year:          shape.Year,
			Phrase:        shape.Phrase,
			Punctuation:   strings.Join(shape.Punctuation, ""),
		}
	}
	ValueYears = data.ValueYears
	ValueAbbreviations = data.ValueAbbreviations
	ValueMarks = data.ValueMarks
	ValueMaxMarks = data.ValueMaxMarks
	for _, script := range data.ValueLetters {
		item := ValueScript{Name: script.Script, Marks: script.Marks}
		for _, r := range script.Ranges {
			item.Ranges = append(item.Ranges, Range{r.From, r.To})
		}
		ValueScripts = append(ValueScripts, item)
	}
	ValueHeldWords = data.ValueHeldWords
	// The signer's own contact words are not in data.json: it holds them as a phone compares them
	// (`value_contact_words`), which is made from this list by ValueContactWords. The list is written out here,
	// as in data.ts, and the tests hold what is made from it to data.json.
	ValueContactWordList = []string{
		"call", "dial", "text", "sms", "email", "mail", "message", "dm", "inbox", "chat", "whatsapp", "telegram",
		"instagram", "facebook", "messenger", "twitter", "tiktok", "snapchat", "signal", "viber", "imo", "wechat",
		"skype", "gmail", "yahoo", "hotmail", "outlook", "ussd",
	}
	// What is made from the tables: made here, once the tables are read
	buildDerivedTables()
	return true
}

// orderedLists reads a JSON object of string lists, keeping the order of its keys.
func orderedLists(raw json.RawMessage) ([]string, map[string][]string) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	if _, err := decoder.Token(); err != nil {
		panic("textrules: secret_words can't be read")
	}
	var keys []string
	lists := map[string][]string{}
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			panic("textrules: secret_words can't be read")
		}
		key, _ := token.(string)
		var list []string
		if err := decoder.Decode(&list); err != nil {
			panic("textrules: secret_words can't be read")
		}
		if _, seen := lists[key]; !seen {
			keys = append(keys, key)
		}
		lists[key] = list
	}
	return keys, lists
}

// mustHex reads a code point written in hex ("00e9").
func mustHex(text string) rune {
	value, err := strconv.ParseUint(text, 16, 32)
	if err != nil {
		panic("textrules: fold.json holds a code point that is no hex number")
	}
	return rune(value)
}

// hexPoints reads code points written in hex and parted by spaces ("0031 0030").
func hexPoints(text string) []rune {
	var out []rune
	for _, item := range strings.Split(text, " ") {
		out = append(out, mustHex(item))
	}
	return out
}

// singleRune is the one code point of a text of one character.
func singleRune(text string) rune {
	runes := []rune(text)
	if len(runes) != 1 {
		panic("textrules: data.json holds a character entry that is not one character")
	}
	return runes[0]
}
