package engine

// Port of signing/src/rules-file.ts, "THE SCHEMA": the settings (SPEC 9), read from the YAML subset of yaml.go or
// from settings given in code, checked against the one schema. An unknown setting stops the load.

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// RulesError is a problem in the settings: what is wrong and on which line (0 when no single line is at fault, or
// when the settings came from code). Its message has been through Redact: it never holds a key.
//
//	_, err := ParseRules([]byte("mode: sometimes\n"))
//	var problem *RulesError
//	if errors.As(err, &problem) { fmt.Println(problem.Line) } // 1
type RulesError struct {
	// Message is the whole sentence: "signing settings, line 3: …" or "signing settings: …".
	Message string
	// Line is the line of the problem, from 1, or 0.
	Line int
}

// Error gives the message.
//
//	err.Error() // `signing settings, line 1: "mode" must be one of: rules, approval, automatic`
func (e *RulesError) Error() string { return e.Message }

func newRulesError(message string, line int) *RulesError {
	if line > 0 {
		return &RulesError{Message: Redact("signing settings, line " + strconv.Itoa(line) + ": " + message), Line: line}
	}
	return &RulesError{Message: Redact("signing settings: " + message), Line: 0}
}

// RulesMode is how a signer decides: by the rules, by the rules and a person, or not at all.
type RulesMode string

// The three modes.
const (
	ModeRules     RulesMode = "rules"
	ModeApproval  RulesMode = "approval"
	ModeAutomatic RulesMode = "automatic"
)

// ApprovalWebhook is `approval.webhook`: where a request is sent for a decision.
type ApprovalWebhook struct {
	URL string
	// SecretEnv is the name of the environment variable that holds the secret the calls are signed with.
	SecretEnv string
}

// ApprovalLinks is `approval.links`: links to the organisation's own review page.
type ApprovalLinks struct {
	BaseURL string
	// SlackWebhookEnv is the variable that holds a chat webhook's address, or "".
	SlackWebhookEnv string
	// NotifyWebhook is the organisation's own webhook for links, or "".
	NotifyWebhook string
	// NotifySecretEnv is the variable that holds the secret the notify webhook's calls are signed with, or "".
	NotifySecretEnv string
	// ImageHosts are the hosts the review page may fetch a message's images from, to show them.
	ImageHosts []textrules.DomainPattern
	// MaxPerHour is the most links one process sends in an hour. A request over it waits, without a link, until
	// there is room.
	MaxPerHour int
}

// WebRules is `web`.
type WebRules struct {
	Domains     []textrules.DomainPattern
	LinkDomains []textrules.DomainPattern
	Parameters  []string
}

// AppRules is `app`.
type AppRules struct {
	Schemes []string
	Paths   []textrules.PathPattern
	// OtherPaths is "allow" or "refuse": what happens to an app path that isn't listed.
	OtherPaths string
}

// TextRules is `text`, ready for the text rules.
type TextRules struct {
	// Requests is the rule against requests for secrets ("enter your PIN").
	Requests *textrules.SecretRequestRules
	// Words holds the organisation's own blocked words and allowed phrases.
	Words *textrules.WordList
	// Contacts is what the organisation allows in text: contact details and its web domains.
	Contacts *textrules.ContactAllowances
	// Placeholders are the placeholder names a text may use.
	Placeholders []string
	// TranslationKeys are the app's own text keys a message may show: exact, or a start followed by `*`.
	TranslationKeys []string
}

// PublisherRules is `publishers`. A list that wasn't given is nil; a list given empty is empty but not nil.
type PublisherRules struct {
	EmailDomains []string
	Roles        []string
}

// ApprovalRules is `approval`.
type ApprovalRules struct {
	// TestMessages: Test messages wait for approval too.
	TestMessages bool
	// LivePreviews: a preview in a Live app waits for approval like a Live message.
	LivePreviews bool
	// RenewUnchanged: a renewal of what this signer signed, with nothing changed but its end, is signed without a
	// second approval.
	RenewUnchanged bool
	// Withdrawals: taking a message away waits for a person like publishing one.
	Withdrawals  bool
	TimeoutHours int
	// Webhook and Links are nil when not set; at most one of them is set.
	Webhook *ApprovalWebhook
	Links   *ApprovalLinks
}

// Limits is `limits`.
type Limits struct {
	RequestsPerHour int
	// WithdrawalsPerHour is how many withdrawal notices are signed in an hour; 0: no limit.
	WithdrawalsPerHour int
	MaxDays            int
	MaxStartDays       int
}

// DefaultWithdrawalsPerHour is how many withdrawal notices a signer signs in an hour when the settings don't say.
const DefaultWithdrawalsPerHour = 60

// DeliveryRules is `delivery`: the most the organisation's signed delivery settings may allow.
type DeliveryRules struct {
	MaxPerDay             int
	MaxPerWeek            int
	MaxOverlaysPerSession int
	// AllowQuietDefaultsOff: signed settings may turn the built-in quiet words off.
	AllowQuietDefaultsOff bool
}

// KeyReferences is `keys`: key vault references by slot.
type KeyReferences struct {
	Live   []string
	Backup []string
	Test   []string
}

// Rules are the settings, checked and ready to use. Make them with ParseRules, LoadRules or DefaultRules; never by
// hand.
type Rules struct {
	Mode RulesMode
	// Organization is the organisation ID the settings name, or "" when they name none.
	Organization  string
	Web           WebRules
	App           AppRules
	CustomActions []textrules.ActionPattern
	Text          TextRules
	// Languages are the allowed language codes, in lowercase, or nil when the settings don't restrict languages
	// (a list given empty allows none and is not nil).
	Languages  []string
	Publishers PublisherRules
	Approval   ApprovalRules
	Limits     Limits
	Delivery   DeliveryRules
	// Keys are the key vault references of the file's `keys`, or nil when it has none.
	Keys       *KeyReferences
	PublicKeys []sigcore.PublicKey
	// Source is `built-in`, or `sha256:<hex>` of the settings as they were given.
	Source string
}

var (
	vaultReferenceText = regexp.MustCompile(`^(gcp-kms|aws-kms|azure-kv)://[\x21-\x7e]+$`)
	translationKeyRule = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,120}\*?$`)
	languageCode       = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$`)
	parameterName      = regexp.MustCompile(`^[A-Za-z0-9._~-]{1,100}$`)
	envName            = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,99}$`)
	wholeNumber        = regexp.MustCompile(`^(0|[1-9][0-9]{0,8})$`)
	organizationID     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	schemeName         = regexp.MustCompile(`^[a-z][a-z0-9+.-]{0,31}$`)
	roleName           = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)
)

// located is a plain value with the line it stands on.
type located struct {
	value string
	line  int
}

// settingsReader reads one group of settings. where is the dotted name of the group ("" at the top).
type settingsReader struct {
	node  *node
	where string
}

func (r *settingsReader) name(key string) string {
	if r.where == "" {
		return key
	}
	return r.where + "." + key
}

// readGroup reads the settings of a group. Every setting must be one of known.
func readGroup(n *node, where string, known []string) *settingsReader {
	if n.kind != mapNode {
		fail(`"`+where+`" must be a group of settings`, n.line)
	}
	for _, key := range n.keys {
		child := n.entries[key]
		if contains(known, key) {
			continue
		}
		full := key
		if where != "" {
			full = where + "." + key
		}
		message := `unknown setting "` + full + `"`
		wanted := sigcore.ASCIILower(strings.NewReplacer("_", "", "-", "").Replace(key))
		for _, item := range known {
			if strings.ReplaceAll(item, "_", "") == wanted {
				message += ` (did you mean "` + item + `"?)`
				break
			}
		}
		line := child.line
		if line == 0 {
			line = n.line
		}
		fail(message, line)
	}
	return &settingsReader{node: n, where: where}
}

func (r *settingsReader) get(key string) *node {
	if r == nil || r.node.kind != mapNode {
		return nil
	}
	return r.node.entries[key]
}

// text gives a single value, or nil when the setting isn't given.
func (r *settingsReader) text(key string) *located {
	n := r.get(key)
	if n == nil {
		return nil
	}
	if n.kind != scalarNode {
		fail(`"`+r.name(key)+`" must be a single value`, n.line)
	}
	return &located{value: n.value, line: n.line}
}

func (r *settingsReader) oneOf(key string, values []string, fallback string) string {
	found := r.text(key)
	if found == nil {
		return fallback
	}
	if !contains(values, found.value) {
		fail(`"`+r.name(key)+`" must be one of: `+strings.Join(values, ", "), found.line)
	}
	return found.value
}

func (r *settingsReader) flag(key string, fallback bool) bool {
	found := r.text(key)
	if found == nil {
		return fallback
	}
	if found.value != "true" && found.value != "false" {
		fail(`"`+r.name(key)+`" must be true or false`, found.line)
	}
	return found.value == "true"
}

func (r *settingsReader) whole(key string, low, high, fallback int) int {
	found := r.text(key)
	if found == nil {
		return fallback
	}
	value := -1
	if wholeNumber.MatchString(found.value) {
		value, _ = strconv.Atoi(found.value)
	}
	if !wholeNumber.MatchString(found.value) || value < low || value > high {
		fail(`"`+r.name(key)+`" must be a whole number from `+strconv.Itoa(low)+" to "+strconv.Itoa(high), found.line)
	}
	return value
}

// readList reads a list of values; a single value counts as a list of one. Each is checked and converted by each.
// The second result is false when the setting isn't given.
func readList[T any](r *settingsReader, key string, each func(value string, line int, name string) T) ([]T, bool) {
	n := r.get(key)
	if n == nil {
		return nil, false
	}
	var items []*node
	switch n.kind {
	case listNode:
		items = n.items
	case scalarNode:
		items = []*node{n}
	default:
		fail(`"`+r.name(key)+`" must be a list`, n.line)
	}
	out := make([]T, 0, len(items))
	for _, item := range items {
		if item.kind != scalarNode {
			fail(`"`+r.name(key)+`" must be a list of plain values`, item.line)
		}
		out = append(out, each(item.value, item.line, r.name(key)))
	}
	return out, true
}

// listOr is readList with a value for a setting that isn't given.
func listOr[T any](r *settingsReader, key string, each func(value string, line int, name string) T, fallback []T) []T {
	if r == nil {
		return fallback
	}
	out, given := readList(r, key, each)
	if !given {
		return fallback
	}
	return out
}

func (r *settingsReader) group(key string, known []string) *settingsReader {
	n := r.get(key)
	if n == nil {
		return nil
	}
	return readGroup(n, r.name(key), known)
}

// wordEntry is an entry of a word list: 1 to 200 code points, and not only spaces and tabs.
func wordEntry(value string, line int, name string) string {
	if sigcore.TrimSpaces(value) == "" || sigcore.CodePointLength(value) > 200 {
		fail(`"`+name+`" entries are 1 to 200 characters`, line)
	}
	return value
}

// serviceURL is an https address checked by the core's own address reader, so every SDK accepts and refuses the
// same addresses.
func serviceURL(value string, line int, name string) string {
	if !textrules.ReadServiceAddress(value).OK {
		fail(`"`+name+`" must be an https address: a host name, an optional port and a path, without a user name`, line)
	}
	return value
}

func domainPattern(value string, line int, _ string) textrules.DomainPattern {
	pattern, ok := textrules.ReadDomainPattern(value)
	if !ok {
		fail(`"`+value+`" isn't a domain: write it in lowercase, like payease.com or "*.payease.com" (punycode for other scripts)`, line)
	}
	if pattern.Subdomains && textrules.IsSharedSuffix(pattern.Host) {
		fail(`"`+value+`" would cover every site under `+pattern.Host+`, which anybody can get a name on. List the hosts themselves`, line)
	}
	return pattern
}

func patternText(pattern textrules.DomainPattern) string {
	if pattern.Subdomains {
		return "*." + pattern.Host
	}
	return pattern.Host
}

var topSettings = []string{"version", "mode", "organization", "web", "app", "custom_actions", "text", "languages", "publishers", "approval", "limits", "delivery", "keys", "public_keys"}

// buildRules checks a settings tree against the schema and makes the Rules.
func buildRules(root *node, source string) (rules *Rules, err error) {
	defer catchRules(&err)
	rules = &Rules{Source: source}
	top := readGroup(root, "", topSettings)
	if version := top.text("version"); version != nil && version.value != "1" {
		fail(`"version" must be 1; a newer file needs a newer Clikgate SDK`, version.line)
	}
	rules.Mode = RulesMode(top.oneOf("mode", []string{"rules", "approval", "automatic"}, "rules"))
	if organization := top.text("organization"); organization != nil {
		if !organizationID.MatchString(organization.value) {
			fail(`"organization" must be your organisation ID (org_…)`, organization.line)
		}
		rules.Organization = organization.value
	}
	readWeb(top, rules)
	readApp(top, rules)
	rules.CustomActions = listOr(top, "custom_actions", func(value string, line int, _ string) textrules.ActionPattern {
		pattern, ok := textrules.ReadActionPattern(value)
		if !ok {
			fail(`"`+value+`" isn't a custom action: write it like open_kyc or open_offer?offer_id=`, line)
		}
		return pattern
	}, []textrules.ActionPattern{})
	readText(top, rules)
	if languages, given := readList(top, "languages", func(value string, line int, _ string) string {
		if !languageCode.MatchString(value) {
			fail(`"`+value+`" isn't a language code: write it like en, yo or en-NG`, line)
		}
		return sigcore.ASCIILower(value)
	}); given {
		rules.Languages = languages
	}
	readPublishers(top, rules)
	readApproval(top, rules)
	limits := top.group("limits", []string{"requests_per_hour", "withdrawals_per_hour", "max_days", "max_start_days"})
	delivery := top.group("delivery", []string{"max_per_day", "max_per_week", "max_overlays_per_session", "allow_quiet_defaults_off"})
	readKeys(top, rules)
	rules.PublicKeys = listOr(top, "public_keys", func(value string, line int, _ string) sigcore.PublicKey {
		key, err := sigcore.ParsePublicKey(value)
		if err != nil {
			message := "not a public key"
			if keyErr, ok := err.(*sigcore.KeyError); ok {
				message = keyErr.Message
			}
			fail(`"public_keys": `+message, line)
		}
		return key
	}, []sigcore.PublicKey{})
	// The reference reads these last, after everything else: a file with several problems reports the same one
	rules.Limits = Limits{RequestsPerHour: 0, WithdrawalsPerHour: DefaultWithdrawalsPerHour, MaxDays: 90, MaxStartDays: 30}
	readApprovalFlags(top, rules)
	if limits != nil {
		rules.Limits.RequestsPerHour = limits.whole("requests_per_hour", 0, 1_000_000, 0)
		rules.Limits.WithdrawalsPerHour = limits.whole("withdrawals_per_hour", 0, 1_000_000, DefaultWithdrawalsPerHour)
		rules.Limits.MaxDays = limits.whole("max_days", 1, 90, 90)
		rules.Limits.MaxStartDays = limits.whole("max_start_days", 0, 365, 30)
	}
	rules.Delivery = DeliveryRules{MaxPerDay: sigcore.MaxPerDay, MaxPerWeek: sigcore.MaxPerWeek, MaxOverlaysPerSession: sigcore.MaxOverlaysPerSession}
	if delivery != nil {
		rules.Delivery.MaxPerDay = delivery.whole("max_per_day", 1, sigcore.MaxPerDay, sigcore.MaxPerDay)
		rules.Delivery.MaxPerWeek = delivery.whole("max_per_week", 1, sigcore.MaxPerWeek, sigcore.MaxPerWeek)
		rules.Delivery.MaxOverlaysPerSession = delivery.whole("max_overlays_per_session", 1, sigcore.MaxOverlaysPerSession, sigcore.MaxOverlaysPerSession)
		rules.Delivery.AllowQuietDefaultsOff = delivery.flag("allow_quiet_defaults_off", false)
	}
	return rules, nil
}

func readWeb(top *settingsReader, rules *Rules) {
	web := top.group("web", []string{"domains", "link_domains", "parameters"})
	linkDomains, linkDomainsGiven := []textrules.DomainPattern{}, false
	if web != nil {
		if listed, given := readList(web, "link_domains", domainPattern); given {
			linkDomains, linkDomainsGiven = listed, true
		}
	}
	rules.Web.LinkDomains = linkDomains
	rules.Web.Domains = listOr(web, "domains", func(value string, line int, name string) textrules.DomainPattern {
		pattern := domainPattern(value, line, name)
		// A wildcard covers hosts nobody named. One of them may be a host that Clikgate serves links on, so whoever
		// writes a wildcard says which those are, in the same file, even when the answer is none
		if pattern.Subdomains && !linkDomainsGiven {
			fail(`"`+value+`" allows every host under `+pattern.Host+`. Say which of your domains Clikgate serves links on: add "link_domains" under "web" (link_domains: [] when there is none)`, line)
		}
		// Where a link on a Clikgate link domain leads is decided by Clikgate when it is opened
		if textrules.IsClikgateLinkHost(pattern.Host) {
			fail(`"`+value+`" is a Clikgate link domain. Its links go into a message as Clikgate link buttons, whose destination is signed; it can't be an allowed web domain`, line)
		}
		// The same host can't be both. A wildcard may reach over a link domain: the link domain then wins
		for _, item := range linkDomains {
			if item.Host == pattern.Host && item.Subdomains == pattern.Subdomains {
				fail(`"`+value+`" is in "web.link_domains" too. A domain is either one whose pages you serve yourself or one that Clikgate serves links on`, line)
			}
		}
		return pattern
	}, []textrules.DomainPattern{})
	rules.Web.Parameters = listOr(web, "parameters", func(value string, line int, _ string) string {
		if !parameterName.MatchString(value) {
			fail(`"`+value+`" isn't a parameter name`, line)
		}
		return value
	}, []string{})
}

func readApp(top *settingsReader, rules *Rules) {
	app := top.group("app", []string{"schemes", "paths", "other_paths"})
	rules.App.Schemes = listOr(app, "schemes", func(value string, line int, _ string) string {
		if !schemeName.MatchString(value) {
			fail(`"`+value+`" isn't an app link scheme: write it like payease`, line)
		}
		if contains(textrules.UnsafeSchemes, value) {
			fail(`"`+value+`" can't be listed as your app's scheme`, line)
		}
		return value
	}, []string{})
	rules.App.Paths = listOr(app, "paths", func(value string, line int, _ string) textrules.PathPattern {
		pattern, ok := textrules.ReadPathPattern(value)
		if !ok {
			fail(`"`+value+`" isn't an app path: write it like /wallet/fund?amount= or /offers/*`, line)
		}
		return pattern
	}, []textrules.PathPattern{})
	rules.App.OtherPaths = "allow"
	if app != nil {
		rules.App.OtherPaths = app.oneOf("other_paths", []string{"allow", "refuse"}, "allow")
	}
}

func readText(top *settingsReader, rules *Rules) {
	text := top.group("text", []string{"secret_requests", "blocked_words", "allowed_phrases", "contact_details", "placeholders", "translation_keys"})
	var requests *settingsReader
	if text != nil {
		requests = text.group("secret_requests", []string{"languages", "secret_words", "request_words"})
	}
	requestLanguages := listOr(requests, "languages", func(value string, line int, _ string) string {
		if !contains(textrules.RequestLanguages, value) {
			fail(`there are no built-in lists for "`+value+`" (`+strings.Join(textrules.RequestLanguages, ", ")+`): use "blocked_words" for other languages`, line)
		}
		return value
	}, append([]string{}, textrules.RequestLanguages...))
	secretWords := listOr(requests, "secret_words", wordEntry, []string{})
	requestWords := listOr(requests, "request_words", wordEntry, []string{})
	blocked := listOr(text, "blocked_words", wordEntry, []string{})
	allowedPhrases := listOr(text, "allowed_phrases", wordEntry, []string{})
	linkDomains := rules.Web.LinkDomains
	contacts := listOr(text, "contact_details", func(value string, line int, name string) string {
		entry := wordEntry(value, line, name)
		// A domain that Clikgate serves links on can't be allowed in text either: where a link on it leads is
		// decided when it is opened
		host := sigcore.ASCIILower(sigcore.TrimSpaces(entry))
		if textrules.IsHost(host) && (textrules.IsClikgateLinkHost(host) || onLinkDomain(host, linkDomains)) {
			fail(`"`+value+`" is a domain that Clikgate serves links on. A link on it goes into a message as a Clikgate link button, whose destination is signed; it can't be allowed in text`, line)
		}
		return entry
	}, []string{})
	placeholders := listOr(text, "placeholders", func(value string, line int, _ string) string {
		if !contains(textrules.Placeholders, value) {
			fail(`"`+value+`" isn't a placeholder (`+strings.Join(textrules.Placeholders, ", ")+`)`, line)
		}
		return value
	}, append([]string{}, textrules.Placeholders...))
	translationKeys := listOr(text, "translation_keys", func(value string, line int, _ string) string {
		if !translationKeyRule.MatchString(value) {
			fail(`"`+value+`" isn't a text key of your app: write it like onboarding.title, or onboarding.* for every key that starts so`, line)
		}
		return value
	}, []string{})
	domains := make([]string, len(rules.Web.Domains))
	for i, pattern := range rules.Web.Domains {
		domains[i] = patternText(pattern)
	}
	rules.Text = TextRules{
		Requests:        textrules.NewSecretRequestRules(requestLanguages, secretWords, requestWords),
		Words:           textrules.NewWordList(blocked, allowedPhrases),
		Contacts:        textrules.NewContactAllowances(contacts, domains),
		Placeholders:    placeholders,
		TranslationKeys: translationKeys,
	}
}

func readPublishers(top *settingsReader, rules *Rules) {
	publishers := top.group("publishers", []string{"email_domains", "roles"})
	if publishers == nil {
		return
	}
	if domains, given := readList(publishers, "email_domains", func(value string, line int, _ string) string {
		if !textrules.IsHost(value) {
			fail(`"`+value+`" isn't an email domain: write it in lowercase, like payease.com`, line)
		}
		return value
	}); given {
		rules.Publishers.EmailDomains = domains
	}
	if roles, given := readList(publishers, "roles", func(value string, line int, _ string) string {
		if !roleName.MatchString(value) {
			fail(`"`+value+`" isn't a role name`, line)
		}
		return value
	}); given {
		rules.Publishers.Roles = roles
	}
}

func requiredText(group *settingsReader, key, where string) *located {
	found := group.text(key)
	if found == nil {
		fail(`"`+where+"."+key+`" is needed`, 0)
	}
	return found
}

func readEnvName(found *located, name string) string {
	if !envName.MatchString(found.value) {
		fail(`"`+name+`" must be the name of an environment variable (the secret itself never goes in this file)`, found.line)
	}
	return found.value
}

func readApproval(top *settingsReader, rules *Rules) {
	approval := top.group("approval", []string{"test_messages", "live_previews", "renew_unchanged", "withdrawals", "timeout_hours", "webhook", "links"})
	if approval == nil {
		return
	}
	webhookGroup := approval.group("webhook", []string{"url", "secret_env"})
	linksGroup := approval.group("links", []string{"base_url", "slack_webhook_env", "notify_webhook", "notify_secret_env", "image_hosts", "max_per_hour"})
	if webhookGroup != nil {
		url := requiredText(webhookGroup, "url", "approval.webhook")
		webhook := &ApprovalWebhook{URL: serviceURL(url.value, url.line, "approval.webhook.url")}
		webhook.SecretEnv = readEnvName(requiredText(webhookGroup, "secret_env", "approval.webhook"), "approval.webhook.secret_env")
		rules.Approval.Webhook = webhook
	}
	if linksGroup != nil {
		base := requiredText(linksGroup, "base_url", "approval.links")
		slack := linksGroup.text("slack_webhook_env")
		notify := linksGroup.text("notify_webhook")
		notifySecret := linksGroup.text("notify_secret_env")
		if slack == nil && notify == nil {
			fail(`"approval.links" needs "slack_webhook_env" or "notify_webhook": where the links are sent`, 0)
		}
		if notify != nil && notifySecret == nil {
			fail(`"approval.links.notify_webhook" needs "notify_secret_env": the variable that holds the secret its calls are signed with`, notify.line)
		}
		links := &ApprovalLinks{BaseURL: serviceURL(base.value, base.line, "approval.links.base_url")}
		if slack != nil {
			links.SlackWebhookEnv = readEnvName(slack, "approval.links.slack_webhook_env")
		}
		if notify != nil {
			links.NotifyWebhook = serviceURL(notify.value, notify.line, "approval.links.notify_webhook")
		}
		if notifySecret != nil {
			links.NotifySecretEnv = readEnvName(notifySecret, "approval.links.notify_secret_env")
		}
		links.ImageHosts = listOr(linksGroup, "image_hosts", domainPattern, []textrules.DomainPattern{})
		links.MaxPerHour = linksGroup.whole("max_per_hour", 1, 1000, 30)
		rules.Approval.Links = links
	}
	if rules.Approval.Webhook != nil && rules.Approval.Links != nil {
		fail(`"approval" takes "webhook" or "links", not both`, 0)
	}
}

// readApprovalFlags reads the three plain settings of `approval`. The reference reads them when it puts the result
// together, after `keys` and `public_keys`.
func readApprovalFlags(top *settingsReader, rules *Rules) {
	approval := top.group("approval", []string{"test_messages", "live_previews", "renew_unchanged", "withdrawals", "timeout_hours", "webhook", "links"})
	rules.Approval.TestMessages = false
	rules.Approval.LivePreviews = true
	rules.Approval.RenewUnchanged = true
	rules.Approval.Withdrawals = false
	rules.Approval.TimeoutHours = 72
	if approval == nil {
		return
	}
	rules.Approval.TestMessages = approval.flag("test_messages", false)
	rules.Approval.LivePreviews = approval.flag("live_previews", true)
	rules.Approval.RenewUnchanged = approval.flag("renew_unchanged", true)
	rules.Approval.Withdrawals = approval.flag("withdrawals", false)
	rules.Approval.TimeoutHours = approval.whole("timeout_hours", 1, 720, 72)
}

func readKeys(top *settingsReader, rules *Rules) {
	keys := top.group("keys", []string{"live", "backup", "test"})
	if keys == nil {
		return
	}
	reference := func(value string, line int, name string) string {
		if strings.HasPrefix(value, "cgsk_") {
			fail(`"`+name+`" holds a secret key. Never put a secret key in this file: use the environment or your secrets manager, and replace this key`, line)
		}
		if !vaultReferenceText.MatchString(value) {
			fail(`"`+name+`" must be a key vault reference (gcp-kms://, aws-kms:// or azure-kv://)`, line)
		}
		return value
	}
	rules.Keys = &KeyReferences{
		Live:   listOr(keys, "live", reference, []string{}),
		Backup: listOr(keys, "backup", reference, []string{}),
		Test:   listOr(keys, "test", reference, []string{}),
	}
}

// onLinkDomain reports whether a host is one of the domains, or under one.
func onLinkDomain(host string, patterns []textrules.DomainPattern) bool {
	for _, pattern := range patterns {
		if host == pattern.Host || strings.HasSuffix(host, "."+pattern.Host) {
			return true
		}
	}
	return false
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// ParseRules reads a settings file from its bytes (SPEC 9). It returns a *RulesError with the line of the first
// problem. Bytes that aren't UTF-8 stop the load (line 0).
//
// TypeScript: parseRules.
//
//	data, _ := os.ReadFile("clikgate-signing.yaml")
//	rules, err := ParseRules(data)
func ParseRules(data []byte) (*Rules, error) {
	if !sigcore.IsWellFormed(string(data)) {
		return nil, newRulesError("the settings must be UTF-8 text", 0)
	}
	root, err := parseYAML(string(data))
	if err != nil {
		return nil, err
	}
	return buildRules(root, "sha256:"+sigcore.HexEncode(sigcore.SHA256(data)))
}

// DefaultRules gives the built-in rules: what applies when no settings are given (SPEC 9).
//
// TypeScript: defaultRules (or loadRules(null)).
//
//	rules := DefaultRules()
//	rules.Mode // "rules"
func DefaultRules() *Rules {
	rules, err := buildRules(newMapNode(0), "built-in")
	if err != nil {
		// The empty settings always read
		panic("engine: the built-in rules don't read: " + err.Error())
	}
	return rules
}

// LoadRules reads settings given in code: an object of the same shape as the file, with texts, whole numbers,
// true and false, lists ([]any or []string) and objects (map[string]any). A value or a list entry that is nil is a
// setting that wasn't given. A nil map gives the built-in rules. The settings are named `sha256:` and the SHA-256
// of their canonical JSON without what is nil, so the same settings have the same name in every SDK.
//
// TypeScript: loadRules with an object.
//
//	rules, err := LoadRules(map[string]any{"web": map[string]any{"domains": []string{"payease.com"}}})
func LoadRules(settings map[string]any) (*Rules, error) {
	if settings == nil {
		return DefaultRules(), nil
	}
	tree, err := treeOf(settings)
	if err != nil {
		return nil, err
	}
	// Checked first, so that the digest is only ever made of settings that read; then named by the canonical JSON
	// of what was given, which is the same text in every SDK
	if _, err := buildRules(tree, ""); err != nil {
		return nil, err
	}
	written, err := sigcore.Canonicalize(givenOnly(settings))
	if err != nil {
		return nil, newRulesError("the settings hold a value that has no canonical form (a control character, or half of a pair)", 0)
	}
	return buildRules(tree, "sha256:"+sigcore.HexEncode(sigcore.SHA256([]byte(written))))
}

// treeOf turns settings given in code into the same tree the file reader makes.
func treeOf(settings map[string]any) (root *node, err error) {
	defer catchRules(&err)
	return fromValue(settings, ""), nil
}

// wholeText gives the text of a whole number given in code ("90"), or false when the value isn't one: a number
// with a fraction, or one beyond 2^53 - 1 (where the reference's numbers stop being exact).
func wholeText(value any) (string, bool) {
	var number float64
	switch v := value.(type) {
	case int:
		return wholeInt(int64(v))
	case int8:
		return wholeInt(int64(v))
	case int16:
		return wholeInt(int64(v))
	case int32:
		return wholeInt(int64(v))
	case int64:
		return wholeInt(v)
	case uint:
		return wholeInt(int64(v))
	case uint8:
		return wholeInt(int64(v))
	case uint16:
		return wholeInt(int64(v))
	case uint32:
		return wholeInt(int64(v))
	case uint64:
		if v > sigcore.MaxCanonicalInteger {
			return "", false
		}
		return wholeInt(int64(v))
	case float32:
		number = float64(v)
	case float64:
		number = v
	case json.Number:
		parsed, err := strconv.ParseFloat(string(v), 64)
		if err != nil {
			return "", false
		}
		number = parsed
	default:
		return "", false
	}
	if math.IsNaN(number) || math.IsInf(number, 0) || number != math.Trunc(number) || math.Abs(number) > sigcore.MaxCanonicalInteger {
		return "", false
	}
	return wholeInt(int64(number))
}

func wholeInt(value int64) (string, bool) {
	if value > sigcore.MaxCanonicalInteger || value < -sigcore.MaxCanonicalInteger {
		return "", false
	}
	return strconv.FormatInt(value, 10), true
}

// fromValue turns one value given in code into a node. path is its dotted name, for the error.
func fromValue(value any, path string) *node {
	switch v := value.(type) {
	case string:
		return &node{kind: scalarNode, value: v}
	case bool:
		return &node{kind: scalarNode, value: strconv.FormatBool(v)}
	case []string:
		list := &node{kind: listNode, items: []*node{}}
		for _, item := range v {
			list.items = append(list.items, &node{kind: scalarNode, value: item})
		}
		return list
	case []any:
		list := &node{kind: listNode, items: []*node{}}
		index := 0
		for _, item := range v {
			if item == nil {
				continue
			}
			list.items = append(list.items, fromValue(item, path+"["+strconv.Itoa(index)+"]"))
			index++
		}
		return list
	case map[string]any:
		group := newMapNode(0)
		// The entries in canonical key order: a Go map has no order of its own
		for _, key := range sigcore.KeysOf(v) {
			if v[key] == nil {
				// A setting that is nil is a setting that wasn't given
				continue
			}
			name := key
			if path != "" {
				name = path + "." + key
			}
			group.set(key, fromValue(v[key], name))
		}
		return group
	}
	if text, ok := wholeText(value); ok {
		return &node{kind: scalarNode, value: text}
	}
	fail(`"`+path+`" must be text, a whole number, true or false, a list or an object`, 0)
	return nil
}

// givenOnly gives the settings without what is nil, with whole numbers as int64, ready for Canonicalize.
func givenOnly(value any) any {
	switch v := value.(type) {
	case []any:
		out := []any{}
		for _, item := range v {
			if item != nil {
				out = append(out, givenOnly(item))
			}
		}
		return out
	case map[string]any:
		out := map[string]any{}
		for key, item := range v {
			if item != nil {
				out[key] = givenOnly(item)
			}
		}
		return out
	case string, bool, []string:
		return v
	}
	if text, ok := wholeText(value); ok {
		number, _ := strconv.ParseInt(text, 10, 64)
		return number
	}
	return value
}
