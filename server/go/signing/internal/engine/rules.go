package engine

// Port of signing/src/rules.ts: the checks a message goes through before it is signed (SPEC 8, "Checks before
// signing"). The structural checks always run; the organisation's rules run unless the mode is `automatic`.
//
// A document is always walked in canonical key order (sigcore.EntriesOf), never in Go's map order, so every port
// finds the same reasons in the same order.
//
// A check stops once it holds as many reasons as an answer carries. It does that by panicking with enough{},
// which CheckMessage recovers; no panic leaves this file.

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
	"github.com/clikgate/clikgate-go/signing/internal/textrules"
)

var (
	idShape             = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	sha256Shape         = regexp.MustCompile(`^[0-9a-f]{64}$`)
	translationKeyShape = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,120}$`)
	dataName            = regexp.MustCompile(`^[A-Za-z0-9._~-]{1,100}$`)
	// A text that starts like an address: `scheme://`, `//host`, or one of the schemes that need no slashes. It is
	// matched against the text with A-Z made a-z and nothing else, so a letter that only looks like one of these (a
	// long s, a Kelvin sign) is not one, as with the reference's case-insensitive pattern.
	addressLike = regexp.MustCompile(`^([a-z][a-z0-9+.-]*://|//|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)`)
)

// MaxAssetBytes is the largest image variant a document may list, in bytes.
const MaxAssetBytes = 10_485_760

// maxValueLength is the most code points a text an action hands the app may hold.
const maxValueLength = 500

// maxFoldedGrowth is how many times as long as the limit for a text its folded form may be.
const maxFoldedGrowth = 2

// actionFields are the fields each action type may have.
var actionFields = map[string][]string{
	"deep_link":       {"type", "path", "fallback"},
	"clikgate_link":   {"type", "link_id"},
	"web":             {"type", "url", "open_in", "add_utm"},
	"message":         {"type", "message_id"},
	"referral_invite": {"type", "program_id"},
	"custom":          {"type", "key", "values"},
	"close":           {"type"},
}

// Fills is what a phone fills placeholders with when it is given no value: the fallback texts of a message, and
// the languages they are looked up by.
type Fills struct {
	// Fallbacks are the fallback texts: placeholder, then language.
	Fallbacks map[string]map[string]string
	// DefaultLanguage is the language a phone takes a fallback text from when the text's own language has none,
	// or "" when the message names none.
	DefaultLanguage string
	// Languages are the languages of the message's texts, in canonical order.
	Languages []string
}

// FillsOf reads the fallback texts of a message as a phone uses them.
//
// TypeScript: fillsOf.
//
//	fills := FillsOf(document.Message)
func FillsOf(message map[string]any) Fills {
	fills := Fills{Fallbacks: map[string]map[string]string{}, Languages: []string{}}
	if given, ok := message["placeholder_fallbacks"].(map[string]any); ok {
		for _, entry := range sigcore.EntriesOf(given) {
			texts, ok := entry.Value.(map[string]any)
			if !contains(textrules.Placeholders, entry.Key) || !ok {
				continue
			}
			byLanguage := map[string]string{}
			for _, item := range sigcore.EntriesOf(texts) {
				if text, ok := item.Value.(string); ok {
					byLanguage[item.Key] = text
				}
			}
			fills.Fallbacks[entry.Key] = byLanguage
		}
	}
	if language, ok := message["default_language"].(string); ok {
		fills.DefaultLanguage = language
	}
	if translations, ok := message["translations"].(map[string]any); ok {
		for _, code := range sigcore.KeysOf(translations) {
			if languageCode.MatchString(code) {
				fills.Languages = append(fills.Languages, code)
			}
		}
	}
	return fills
}

// FallbacksFor gives the fallback text of each placeholder for a text in language: the one written for that
// language, else the one written for the message's default language. A placeholder with neither isn't in the
// answer.
//
// TypeScript: fallbacksFor.
//
//	texts := FallbacksFor(fills, "yo")
func FallbacksFor(fills Fills, language string) map[string]string {
	out := map[string]string{}
	for _, name := range textrules.Placeholders {
		texts := fills.Fallbacks[name]
		if text, ok := texts[language]; ok {
			out[name] = text
		} else if fills.DefaultLanguage != "" {
			if text, ok := texts[fills.DefaultLanguage]; ok {
				out[name] = text
			}
		}
	}
	return out
}

// CheckContext is what a request adds to the settings for one check.
type CheckContext struct {
	// LinkDomains are the organisation's Clikgate link domains as Clikgate reports them. They can only add
	// refusals.
	LinkDomains []string
}

// enough stops a check once it holds as many reasons as an answer carries.
type enough struct{}

type check struct {
	rules    *Rules
	document int
	// enforce is false in `automatic` mode: only the structure is checked.
	enforce        bool
	found          []textrules.Reason
	texts          int
	textCodePoints int
	shownCodes     int
	actions        int
	linkHosts      []string
	fills          Fills
}

func strPtr(text string) *string { return &text }

// at says where a reason was found: this document, the path, and the language when there is one ("" for none).
func (c *check) at(path string, language string) textrules.Where {
	document := c.document
	where := textrules.Where{Document: &document, Path: strPtr(path)}
	if language != "" {
		where.Language = strPtr(language)
	}
	return where
}

// add adds a reason. A document's check ends when it has as many as an answer carries.
func (c *check) add(reason textrules.Reason) {
	c.found = append(c.found, reason)
	if len(c.found) >= textrules.MaxReasons {
		panic(enough{})
	}
}

// stop adds one last reason and ends the check, whatever the count.
func (c *check) stop(reason textrules.Reason) {
	c.found = append(c.found, reason)
	panic(enough{})
}

// TEXT

// shown gives a text as a phone shows it when placeholders have no value (SPEC 11.7): once for every choice of
// its placeholders that have a fallback text, with those replaced by it and the others left as they are. A text
// without a language (a value an action hands the app) is filled in for every language of the message.
func (c *check) shown(value string, language string, hasLanguage bool) []string {
	names := []string{}
	for _, name := range textrules.Placeholders {
		if strings.Contains(value, "{"+name+"}") {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return nil
	}
	var languages []string
	switch {
	case hasLanguage:
		languages = []string{language}
	case len(c.fills.Languages) > 0:
		languages = c.fills.Languages
	case c.fills.DefaultLanguage != "":
		languages = []string{c.fills.DefaultLanguage}
	}
	out := []string{}
	for _, code := range languages {
		fallbacks := FallbacksFor(c.fills, code)
		type pair struct{ name, text string }
		resolved := []pair{}
		for _, name := range names {
			if text, ok := fallbacks[name]; ok {
				resolved = append(resolved, pair{name, text})
			}
		}
		// Every choice but the empty one, counted up in binary with the first name as the lowest digit
		for mask := 1; mask < 1<<len(resolved); mask++ {
			chosen := map[string]string{}
			for index, item := range resolved {
				if mask&(1<<index) != 0 {
					chosen[item.name] = item.text
				}
			}
			filled := textrules.WithFallbacks(value, chosen)
			if filled != value && !contains(out, filled) {
				out = append(out, filled)
			}
		}
	}
	return out
}

// reasonKey is what makes two reasons of one text the same reason.
func reasonKey(reason textrules.Reason) string {
	kind, value := "", ""
	if reason.Kind != nil {
		kind = string(*reason.Kind)
	}
	if reason.Value != nil {
		value = *reason.Value
	}
	return string(reason.Code) + "\n" + kind + "\n" + value
}

// read applies the text rules to one text. found holds what this text has been refused for already, so that the
// same finding is reported once, however many of its filled-in forms hold it. It returns false when the text
// wasn't looked at to the end.
func (c *check) read(value, path, language string, joins bool, found map[string]bool, filled bool) bool {
	where := c.at(path, language)
	report := func(reason textrules.Reason) {
		key := reasonKey(reason)
		if found[key] {
			return
		}
		found[key] = true
		if filled {
			reason = textrules.Reasons.AsShown(reason)
		}
		c.add(reason)
	}
	prepared := textrules.PrepareText(value)
	// (A filled-in form is as long as its fallback texts make it: those are bounded together, where they are made)
	if !filled && prepared.FoldedLength > textrules.MaxTextCodePoints*maxFoldedGrowth {
		report(textrules.Reasons.InvalidDocument(c.at(path, "")))
		return false
	}
	// A text that hides the order it is read in isn't looked at any further: what the rules read is not what is shown
	if prepared.Direction == textrules.DirectionRefused {
		report(textrules.Reasons.TextDirection(where))
		return false
	}
	if joins {
		for _, name := range textrules.JoinedPlaceholders(prepared.Folded) {
			report(textrules.Reasons.PlaceholderJoined(where, name))
		}
	}
	for _, words := range textrules.SecretRequests(prepared, c.rules.Text.Requests, c.rules.Text.Words) {
		report(textrules.Reasons.SecretRequest(where, words))
	}
	for _, word := range textrules.BlockedWords(prepared, c.rules.Text.Words) {
		report(textrules.Reasons.BlockedWord(where, word))
	}
	for _, item := range textrules.ContactDetails(prepared, c.rules.Text.Contacts) {
		report(textrules.Reasons.ContactDetails(where, item.Kind, item.Value))
	}
	return true
}

// text checks one text. language is "" for a text without one (a value an action hands the app); placeholders
// says whether the text may hold placeholders that a phone fills in.
func (c *check) text(value, path, language string, placeholders bool) {
	// What a text may cost is bounded before anything looks at it
	c.texts++
	length := sigcore.CodePointLength(value)
	c.textCodePoints += length
	if c.texts > textrules.MaxTexts || c.textCodePoints > textrules.MaxDocumentTextCodePoints {
		// The document as a whole holds more text than a signer looks at: that is its one reason, and its check ends
		c.stop(textrules.Reasons.InvalidDocument(c.at(path, "")))
	}
	if length > textrules.MaxTextCodePoints {
		c.add(textrules.Reasons.InvalidDocument(c.at(path, "")))
		return
	}
	if !c.enforce {
		return
	}
	where := c.at(path, language)
	// What this text has been refused for: one text gives a reason once
	found := map[string]bool{}
	if placeholders {
		for _, name := range textrules.PlaceholdersIn(value) {
			if contains(c.rules.Text.Placeholders, name) {
				continue
			}
			reason := textrules.Reasons.PlaceholderNotAllowed(where, name)
			key := reasonKey(reason)
			if found[key] {
				continue
			}
			found[key] = true
			c.add(reason)
		}
	}
	// The text as it is written: a placeholder in it stands for whatever a phone may be given to put there
	if !c.read(value, path, language, placeholders, found, false) || !placeholders {
		return
	}
	// And as a phone shows it when it is given nothing: with the fallback texts in their places
	for _, filled := range c.shown(value, language, language != "") {
		c.shownCodes += sigcore.CodePointLength(filled)
		if c.shownCodes > textrules.MaxShownTextCodePoints {
			// More than a signer reads: one reason, and the document's check ends
			c.stop(textrules.Reasons.InvalidDocument(c.at(path, "")))
		}
		c.read(filled, path, language, false, found, true)
	}
}

func (c *check) languageAllowed(code string) bool {
	if c.rules.Languages == nil {
		return true
	}
	lower := sigcore.ASCIILower(code)
	for _, item := range c.rules.Languages {
		if lower == item || strings.HasPrefix(lower, item+"-") {
			return true
		}
	}
	return false
}

// textGroups checks `{language: {id: text}}` (translations, languageFirst) or `{name: {language: text}}`
// (placeholder fallbacks).
func (c *check) textGroups(value any, path string, languageFirst bool) {
	object, ok := value.(map[string]any)
	if !ok {
		c.add(textrules.Reasons.InvalidDocument(c.at(path, "")))
		return
	}
	for _, entry := range sigcore.EntriesOf(object) {
		groupPath := sigcore.Pointer(path, entry.Key)
		group, ok := entry.Value.(map[string]any)
		if !ok || (languageFirst && !languageCode.MatchString(entry.Key)) {
			c.add(textrules.Reasons.InvalidDocument(c.at(groupPath, "")))
			continue
		}
		if languageFirst && c.enforce && !c.languageAllowed(entry.Key) {
			c.add(textrules.Reasons.LanguageNotAllowed(c.at(groupPath, entry.Key), entry.Key))
		}
		for _, item := range sigcore.EntriesOf(group) {
			textPath := sigcore.Pointer(groupPath, item.Key)
			language := item.Key
			if languageFirst {
				language = entry.Key
			}
			text, ok := item.Value.(string)
			if !ok || !languageCode.MatchString(language) {
				c.add(textrules.Reasons.InvalidDocument(c.at(textPath, "")))
				continue
			}
			// A fallback is shown as it is: it holds no placeholders of its own
			c.text(text, textPath, language, languageFirst)
		}
	}
}

// ADDRESSES

func (c *check) placeholders(parameters []textrules.Parameter, path string) {
	for _, parameter := range parameters {
		for _, name := range textrules.PlaceholdersIn(parameter.Value) {
			if !contains(c.rules.Text.Placeholders, name) {
				c.add(textrules.Reasons.PlaceholderNotAllowed(c.at(path, ""), name))
			}
		}
	}
}

// linkHost is true for a host that Clikgate serves links on: one of Clikgate's own link domains, one the settings
// list under `web.link_domains`, or one this request names. Where a link there leads is decided by Clikgate when
// it is opened, so such an address is signed only as a Clikgate link, with its destination.
func (c *check) linkHost(host string) bool {
	if textrules.IsClikgateLinkHost(host) || onLinkDomain(host, c.rules.Web.LinkDomains) {
		return true
	}
	for _, item := range c.linkHosts {
		if host == item || strings.HasSuffix(host, "."+item) {
			return true
		}
	}
	return false
}

// appLinkHost checks the host of an app link in its web form (`https://host/page`). A phone opens the page by its
// path and asks nothing of the host, so the host only has to be one the organisation calls its own: one of
// `web.domains`; or one of its own link domains, for a page it listed under `app.paths`. Anything else on a
// domain that Clikgate serves links on is taken for a Clikgate link. It returns false after adding the reason.
func (c *check) appLinkHost(host string, segments []string, path string) bool {
	if c.linkHost(host) {
		if _, listed := textrules.PathParameters(segments, c.rules.App.Paths); listed && onLinkDomain(host, c.rules.Web.LinkDomains) {
			return true
		}
		c.add(textrules.Reasons.AppLinkOnLinkDomain(c.at(path, ""), host, "/"+strings.Join(segments, "/")))
		return false
	}
	if !textrules.DomainAllowed(host, c.rules.Web.Domains) {
		c.add(textrules.Reasons.DomainNotAllowed(c.at(path, ""), host))
		return false
	}
	return true
}

// host checks the host of a web page: it must be one of the organisation's own. It returns false after adding the
// reason.
func (c *check) host(host string, path string) bool {
	if c.linkHost(host) {
		c.add(textrules.Reasons.ClikgateLinkRequired(c.at(path, ""), host))
		return false
	}
	if !textrules.DomainAllowed(host, c.rules.Web.Domains) {
		c.add(textrules.Reasons.DomainNotAllowed(c.at(path, ""), host))
		return false
	}
	return true
}

func (c *check) web(address string, path string) {
	read := textrules.ReadWebAddress(address)
	if !read.OK {
		c.add(textrules.Reasons.InvalidWebAddress(c.at(path, ""), address, read.Problem))
		return
	}
	if !c.enforce || !c.host(read.Value.Host, path) {
		return
	}
	for _, parameter := range read.Value.Parameters {
		if !contains(textrules.UTMParameters, parameter.Name) && !contains(c.rules.Web.Parameters, parameter.Name) {
			c.add(textrules.Reasons.WebParameterNotAllowed(c.at(path, ""), read.Value.Host, parameter.Name))
		}
	}
	c.placeholders(read.Value.Parameters, path)
}

func (c *check) appPath(value textrules.AppPath, path string) {
	if !c.enforce {
		return
	}
	written := "/" + strings.Join(value.Segments, "/")
	names, listed := textrules.PathParameters(value.Segments, c.rules.App.Paths)
	if !listed {
		if c.rules.App.OtherPaths == "refuse" {
			c.add(textrules.Reasons.PathNotAllowed(c.at(path, ""), written))
			return
		}
		// Not listed: allowed as a plain page, with nothing that looks like a phone or account number in it,
		// counted over the whole path so that a number can't be spread over its segments
		if textrules.DigitCount(written) >= 7 {
			c.add(textrules.Reasons.PathNumberNotAllowed(c.at(path, ""), written))
		}
		for _, parameter := range value.Parameters {
			c.add(textrules.Reasons.PathParameterNotAllowed(c.at(path, ""), written, parameter.Name))
		}
		return
	}
	if !contains(names, "*") {
		for _, parameter := range value.Parameters {
			if !contains(names, parameter.Name) {
				c.add(textrules.Reasons.PathParameterNotAllowed(c.at(path, ""), written, parameter.Name))
			}
		}
	}
	c.placeholders(value.Parameters, path)
}

// deepLink checks a deep link: a page of the app, written as an app path, as an app link on the app's own scheme,
// or as an app link in its web form (`https://host/page`). In all three the app is handed a path and its
// parameters, so those follow the app path rules whichever way they are written. extra are parameters a Clikgate
// link adds (its data).
func (c *check) deepLink(address string, path string, extra []textrules.Parameter) {
	var read textrules.Read[textrules.AppPath]
	// The host of an app link in its web form, or "" for the other two
	host := ""
	switch {
	case strings.HasPrefix(address, "/"):
		read = textrules.ReadAppPath(address)
	case strings.HasPrefix(address, "https://"):
		web := textrules.ReadWebAddress(address)
		if !web.OK {
			c.add(textrules.Reasons.InvalidWebAddress(c.at(path, ""), address, web.Problem))
			return
		}
		// A phone opens the page by the path and parameters of the address, and never asks anybody where the
		// address leads: so it must read as an app path, and it is checked as one
		link := textrules.ReadHTTPSAppLink(address)
		read = textrules.Read[textrules.AppPath]{OK: link.OK, Value: link.Value.App, Problem: link.Problem}
		host = web.Value.Host
	default:
		scheme, ok := textrules.SchemeOf(address)
		if !ok {
			c.add(textrules.Reasons.InvalidAppAddress(c.at(path, ""), address))
			return
		}
		if c.enforce && !contains(c.rules.App.Schemes, scheme) {
			c.add(textrules.Reasons.SchemeNotAllowed(c.at(path, ""), scheme))
			return
		}
		read = textrules.ReadAppLink(address)
	}
	if !read.OK {
		c.add(textrules.Reasons.InvalidAppAddress(c.at(path, ""), address))
		return
	}
	all := append([]textrules.Parameter{}, read.Value.Parameters...)
	for _, parameter := range extra {
		for _, item := range all {
			if item.Name == parameter.Name {
				c.add(textrules.Reasons.InvalidAppAddress(c.at(path, ""), address))
				return
			}
		}
		all = append(all, parameter)
	}
	if host != "" && c.enforce && !c.appLinkHost(host, read.Value.Segments, path) {
		return
	}
	c.appPath(textrules.AppPath{Segments: read.Value.Segments, Parameters: all}, path)
}

// ACTIONS

func (c *check) action(value any, path string, links map[string]any) {
	c.actions++
	if c.actions > textrules.MaxActions {
		// More actions than a signer looks at: one reason, and the document's check ends
		c.stop(textrules.Reasons.InvalidDocument(c.at(path, "")))
	}
	object, ok := value.(map[string]any)
	if !ok {
		c.add(textrules.Reasons.InvalidAction(c.at(path, "")))
		return
	}
	actionType, ok := object["type"].(string)
	if !ok {
		c.add(textrules.Reasons.InvalidAction(c.at(path, "")))
		return
	}
	fields, known := actionFields[actionType]
	if !known {
		c.add(textrules.Reasons.UnknownAction(c.at(sigcore.Pointer(path, "type"), ""), actionType))
		return
	}
	for key := range object {
		if !contains(fields, key) {
			c.add(textrules.Reasons.InvalidAction(c.at(path, "")))
			return
		}
	}
	switch actionType {
	case "deep_link":
		if page, ok := object["path"].(string); ok {
			c.deepLink(page, sigcore.Pointer(path, "path"), nil)
		} else {
			c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "path"), "")))
		}
		if fallback, has := object["fallback"]; has && fallback != nil {
			fallbackPath := sigcore.Pointer(path, "fallback")
			given, isObject := fallback.(map[string]any)
			switch {
			case !isObject || len(given) != 1:
				c.add(textrules.Reasons.InvalidAction(c.at(fallbackPath, "")))
			case isText(given["path"]):
				c.deepLink(given["path"].(string), sigcore.Pointer(fallbackPath, "path"), nil)
			case isText(given["url"]):
				c.web(given["url"].(string), sigcore.Pointer(fallbackPath, "url"))
			default:
				c.add(textrules.Reasons.InvalidAction(c.at(fallbackPath, "")))
			}
		}
	case "web":
		if url, ok := object["url"].(string); ok {
			c.web(url, sigcore.Pointer(path, "url"))
		} else {
			c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "url"), "")))
		}
		if openIn, has := object["open_in"]; has && openIn != "in_app" && openIn != "browser" {
			c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "open_in"), "")))
		}
		if addUTM, has := object["add_utm"]; has {
			if _, ok := addUTM.(bool); !ok {
				c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "add_utm"), "")))
			}
		}
	case "clikgate_link":
		id, ok := object["link_id"].(string)
		if !ok || !idShape.MatchString(id) {
			c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "link_id"), "")))
		} else if _, listed := links[id].(map[string]any); !listed {
			c.add(textrules.Reasons.LinkNotListed(c.at(sigcore.Pointer(path, "link_id"), ""), id))
		}
	case "message":
		if id, ok := object["message_id"].(string); !ok || !idShape.MatchString(id) {
			c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "message_id"), "")))
		}
	case "referral_invite":
		if program, has := object["program_id"]; has && program != nil {
			if id, ok := program.(string); !ok || !idShape.MatchString(id) {
				c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "program_id"), "")))
			}
		}
	case "custom":
		c.custom(object, path)
	}
}

func isText(value any) bool {
	_, ok := value.(string)
	return ok
}

// isNumber reports whether a value read from canonical text is a number (an int64, or a Decimal).
func isNumber(value any) bool {
	switch value.(type) {
	case int64, sigcore.Decimal:
		return true
	}
	return false
}

func (c *check) custom(object map[string]any, path string) {
	key, ok := object["key"].(string)
	if !ok || !textrules.IsCustomActionKey(key) {
		c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "key"), "")))
		return
	}
	values, isObject := object["values"].(map[string]any)
	if object["values"] != nil && !isObject {
		c.add(textrules.Reasons.InvalidAction(c.at(sigcore.Pointer(path, "values"), "")))
		return
	}
	var pattern *textrules.ActionPattern
	for i := range c.rules.CustomActions {
		if c.rules.CustomActions[i].Key == key {
			pattern = &c.rules.CustomActions[i]
			break
		}
	}
	if c.enforce && pattern == nil {
		c.add(textrules.Reasons.CustomActionNotAllowed(c.at(sigcore.Pointer(path, "key"), ""), key))
		return
	}
	for _, entry := range sigcore.EntriesOf(values) {
		valuePath := sigcore.Pointer(sigcore.Pointer(path, "values"), entry.Key)
		text, isString := entry.Value.(string)
		_, isBool := entry.Value.(bool)
		scalar := isString || isBool || isNumber(entry.Value)
		if !textrules.IsCustomActionKey(entry.Key) || !scalar || (isString && sigcore.CodePointLength(text) > maxValueLength) {
			c.add(textrules.Reasons.InvalidAction(c.at(valuePath, "")))
			continue
		}
		if c.enforce && pattern != nil && !contains(pattern.Values, "*") && !contains(pattern.Values, entry.Key) {
			c.add(textrules.Reasons.CustomValueNotAllowed(c.at(valuePath, ""), key, entry.Key))
			continue
		}
		if isString {
			c.value(text, valuePath)
		}
	}
}

// value checks a text an action hands the app (a custom action's value, a Clikgate link's data): it follows the
// text rules.
func (c *check) value(item string, path string) {
	c.text(item, path, "", true)
}

func (c *check) translationKey(item any, path string) {
	key, ok := item.(string)
	if !ok || !translationKeyShape.MatchString(key) {
		c.add(textrules.Reasons.InvalidDocument(c.at(path, "")))
		return
	}
	if !c.enforce {
		return
	}
	// The app shows its own text for this key, which the signer never sees: only keys the organisation listed
	for _, entry := range c.rules.Text.TranslationKeys {
		if strings.HasSuffix(entry, "*") {
			if strings.HasPrefix(key, entry[:len(entry)-1]) {
				return
			}
		} else if key == entry {
			return
		}
	}
	c.add(textrules.Reasons.TranslationKeyNotAllowed(c.at(path, ""), key))
}

// THE REST OF THE MESSAGE

// usedAsset is an asset ID in use and where it is used.
type usedAsset struct {
	id   string
	path string
}

// walk walks a part of the message: actions go to the action rules, any other text must not be an address.
// assets is nil where asset IDs aren't collected.
func (c *check) walk(value any, path string, links map[string]any, assets *[]usedAsset) {
	switch v := value.(type) {
	case string:
		if addressLike.MatchString(sigcore.ASCIILower(v)) {
			c.add(textrules.Reasons.AddressOutsideAction(c.at(path, ""), v))
		}
	case []any:
		for index, item := range v {
			c.walk(item, sigcore.PointerIndex(path, index), links, assets)
		}
	case map[string]any:
		for _, entry := range sigcore.EntriesOf(v) {
			itemPath := sigcore.Pointer(path, entry.Key)
			switch entry.Key {
			case "action", "tap_action":
				if entry.Value != nil {
					c.action(entry.Value, itemPath, links)
				}
				continue
			case "translation_key":
				if entry.Value != nil {
					c.translationKey(entry.Value, itemPath)
				}
				continue
			}
			if text, ok := entry.Value.(string); ok && assets != nil && (entry.Key == "asset_id" || entry.Key == "image") {
				*assets = append(*assets, usedAsset{id: text, path: itemPath})
			}
			c.walk(entry.Value, itemPath, links, assets)
		}
	}
}

func (c *check) assets(value any, present bool, used []usedAsset) {
	listed, isObject := value.(map[string]any)
	if present && !isObject {
		c.add(textrules.Reasons.InvalidDocument(c.at("/message/assets", "")))
	}
	for _, entry := range sigcore.EntriesOf(listed) {
		path := sigcore.Pointer("/message/assets", entry.Key)
		asset, _ := entry.Value.(map[string]any)
		variants, ok := asset["variants"].(map[string]any)
		if !idShape.MatchString(entry.Key) || !ok || len(variants) == 0 {
			c.add(textrules.Reasons.InvalidAsset(c.at(path, ""), entry.Key))
			continue
		}
		for _, item := range sigcore.EntriesOf(variants) {
			variant, isVariant := item.Value.(map[string]any)
			checksum, hasChecksum := variant["sha256"].(string)
			size, hasSize := variant["bytes"].(int64)
			good := isVariant && hasChecksum && sha256Shape.MatchString(checksum) && hasSize && size >= 1 && size <= MaxAssetBytes
			if !good {
				c.add(textrules.Reasons.InvalidAsset(c.at(sigcore.Pointer(sigcore.Pointer(path, "variants"), item.Key), ""), entry.Key))
			}
		}
	}
	for _, use := range used {
		_, found := listed[use.id].(map[string]any)
		if !isObject || !idShape.MatchString(use.id) || !found {
			c.add(textrules.Reasons.AssetNotListed(c.at(use.path, ""), use.id))
		}
	}
}

// dataText writes a value of a link's data the way the reference's String() does, for the parameter it stands
// for. Only its name is compared and placeholders looked for in it, so the exact spelling of a number is of no
// consequence.
func dataText(value any) string {
	switch v := value.(type) {
	case nil:
		return "null"
	case bool:
		return strconv.FormatBool(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case sigcore.Decimal:
		return string(v)
	}
	return ""
}

func (c *check) links(value any, present bool) map[string]any {
	if !present {
		return nil
	}
	object, ok := value.(map[string]any)
	if !ok {
		c.add(textrules.Reasons.InvalidDocument(c.at("/message/links", "")))
		return nil
	}
	for _, entry := range sigcore.EntriesOf(object) {
		id := entry.Key
		path := sigcore.Pointer("/message/links", id)
		link, isObject := entry.Value.(map[string]any)
		_, hasDeep := link["deep_link"]
		_, hasWeb := link["web_url"]
		if !idShape.MatchString(id) || !isObject || len(link) != 2 || !hasDeep || !hasWeb {
			c.add(textrules.Reasons.InvalidLink(c.at(path, ""), id))
			continue
		}
		deep, web := link["deep_link"], link["web_url"]
		if deep == nil && web == nil {
			c.add(textrules.Reasons.InvalidLink(c.at(path, ""), id))
			continue
		}
		if web != nil {
			if address, ok := web.(string); ok {
				c.web(address, sigcore.Pointer(path, "web_url"))
			} else {
				c.add(textrules.Reasons.InvalidLink(c.at(sigcore.Pointer(path, "web_url"), ""), id))
			}
		}
		if deep == nil {
			continue
		}
		deepPath := sigcore.Pointer(path, "deep_link")
		deepObject, isDeepObject := deep.(map[string]any)
		page, hasPage := deepObject["path"].(string)
		data, hasData := deepObject["data"].(map[string]any)
		if !isDeepObject || len(deepObject) != 2 || !hasPage || !hasData {
			c.add(textrules.Reasons.InvalidLink(c.at(deepPath, ""), id))
			continue
		}
		// What the link hands the app besides the path counts as that path's parameters
		extra := []textrules.Parameter{}
		texts := []usedAsset{}
		fine := true
		for _, item := range sigcore.EntriesOf(data) {
			text, isString := item.Value.(string)
			_, isBool := item.Value.(bool)
			scalar := item.Value == nil || isBool || isNumber(item.Value) || (isString && sigcore.CodePointLength(text) <= maxValueLength)
			if !dataName.MatchString(item.Key) || !scalar {
				fine = false
				continue
			}
			if isString {
				extra = append(extra, textrules.Parameter{Name: item.Key, Value: ""})
				texts = append(texts, usedAsset{id: text, path: sigcore.Pointer(sigcore.Pointer(deepPath, "data"), item.Key)})
			} else {
				extra = append(extra, textrules.Parameter{Name: item.Key, Value: dataText(item.Value)})
			}
		}
		if !fine {
			c.add(textrules.Reasons.InvalidLink(c.at(sigcore.Pointer(deepPath, "data"), ""), id))
			continue
		}
		// What a Clikgate link opens in the app is a path of the app: never another link
		if !strings.HasPrefix(page, "/") {
			c.add(textrules.Reasons.InvalidAppAddress(c.at(sigcore.Pointer(deepPath, "path"), ""), page))
		} else {
			c.deepLink(page, sigcore.Pointer(deepPath, "path"), extra)
		}
		// The texts among them are read by the app like a custom action's values
		for _, item := range texts {
			c.value(item.id, item.path)
		}
	}
	return object
}

// CheckMessage checks one message document (SPEC 8, the message checks). With enforce false (the `automatic`
// mode) only the structure is checked: the layout version is known, addresses can be read, every image and every
// Clikgate link the message uses is listed, and nothing is larger than a signer will look at. It returns the
// reasons found, in document order, at most as many as an answer carries; an empty list means the document may
// be signed.
//
// TypeScript: checkMessage.
//
//	found := CheckMessage(document, rules, 0, true, CheckContext{})
//	if len(found) == 0 { … sign it … }
func CheckMessage(document *sigcore.MessageDocument, rules *Rules, index int, enforce bool, context CheckContext) []textrules.Reason {
	c := &check{rules: rules, document: index, enforce: enforce}
	for _, item := range context.LinkDomains {
		if textrules.IsHost(item) {
			c.linkHosts = append(c.linkHosts, item)
		}
	}
	message := document.Message
	schema, _ := message["schema_version"].(int64)
	knownSchema := false
	for _, version := range textrules.SchemaVersions {
		if int64(version) == schema {
			knownSchema = true
		}
	}
	if !knownSchema {
		return []textrules.Reason{textrules.Reasons.UnsupportedSchemaVersion(textrules.Where{Document: &index, Path: strPtr("/message/schema_version")})}
	}
	c.run(message)
	if c.found == nil {
		return []textrules.Reason{}
	}
	return c.found
}

// run goes through the parts of a message in order, until the end or until the check has enough reasons.
func (c *check) run(message map[string]any) {
	defer func() {
		if recovered := recover(); recovered != nil {
			if _, ok := recovered.(enough); !ok {
				panic(recovered)
			}
		}
	}()
	c.fills = FillsOf(message)
	linksValue, hasLinks := message["links"]
	links := c.links(linksValue, hasLinks)
	used := []usedAsset{}
	for _, entry := range sigcore.EntriesOf(message) {
		path := sigcore.Pointer("/message", entry.Key)
		switch entry.Key {
		case "links", "assets":
			continue
		case "translations":
			c.textGroups(entry.Value, path, true)
		case "placeholder_fallbacks":
			c.textGroups(entry.Value, path, false)
		case "image_overrides":
			collectOverrides(entry.Value, path, &used)
		case "content":
			c.walk(entry.Value, path, links, &used)
		default:
			c.walk(entry.Value, path, links, nil)
		}
	}
	assetsValue, hasAssets := message["assets"]
	c.assets(assetsValue, hasAssets, used)
}

// collectOverrides collects `{language: {block id: asset id}}`: every text at the leaves is an asset in use.
func collectOverrides(value any, path string, used *[]usedAsset) {
	switch v := value.(type) {
	case string:
		*used = append(*used, usedAsset{id: v, path: path})
	case map[string]any:
		for _, entry := range sigcore.EntriesOf(v) {
			collectOverrides(entry.Value, sigcore.Pointer(path, entry.Key), used)
		}
	case []any:
		for index, item := range v {
			collectOverrides(item, sigcore.PointerIndex(path, index), used)
		}
	}
}
