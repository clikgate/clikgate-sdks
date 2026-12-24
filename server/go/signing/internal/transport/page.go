package transport

// Port of signing/src/approval-page.ts: the review page (SPEC 12, "Approval links"), the page an approver opens
// from the link the signer sent. It is served by the organisation's own server, shows everything that would be
// signed, and turns the approver's decision into a token for Clikgate to carry back to a signer.
//
// Opening the link never decides anything: only the form's POST does, so link previews and scanners are harmless.
// When something that would be signed can't be shown (an image that can't be fetched, a part that can't be read),
// the page says so and offers no approval: nobody approves what they couldn't see.

import (
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// escape writes a text for HTML: the five characters markup could read are written as entities.
var escape = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;").Replace

// pageHeaders are the headers of every answer of the page.
func pageHeaders() map[string]string {
	return map[string]string{
		"Content-Type":            "text/html; charset=utf-8",
		"Cache-Control":           "no-store",
		"Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
		"X-Content-Type-Options":  "nosniff",
		// The link holds a token: it must not travel on in a Referer header
		"Referrer-Policy": "no-referrer",
	}
}

const pageStyle = "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}" +
	"table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}" +
	"code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}" +
	// A text of the message is set as a phone sets it: every line from its first letter, with its line breaks
	".t{unicode-bidi:plaintext;white-space:pre-wrap;text-align:start;margin:0 0 4px}.l{color:#555;font-size:13px;margin-top:6px}.n{color:#555;font-size:14px;margin:0 0 6px}"

func page(status int, title, body string) RouteResponse {
	html := `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>` +
		escape(title) + `</title><style>` + pageStyle + `</style></head><body><h1>` + escape(title) + `</h1>` + body + `</body></html>`
	return RouteResponse{Status: status, Header: pageHeaders(), Body: []byte(html)}
}

// timeText is a time as the page prints it: 2026-12-01T10:00:00Z, or "none".
func timeText(seconds *int64) string {
	if seconds == nil {
		return "none"
	}
	return time.Unix(*seconds, 0).UTC().Format("2006-01-02T15:04:05Z")
}

func row(name, value string) string {
	return "<tr><th>" + escape(name) + "</th><td>" + value + "</td></tr>"
}
func code(value string) string { return "<code>" + escape(value) + "</code>" }

// jsonOf writes a value of a document as JSON: its canonical form ("" for a missing value).
func jsonOf(value any, present bool) string {
	if !present {
		return ""
	}
	text, err := sigcore.Canonicalize(value)
	if err != nil {
		return ""
	}
	return text
}

// said is a part of an action as the page prints it: the text itself, and never the word a missing value turns into.
func said(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return "(not given)"
}

func object(value any) (map[string]any, bool) {
	out, ok := value.(map[string]any)
	return out, ok
}

// appPage is a page of the app as a button names it. An app link in its web form opens the page that its path and
// parameters name, whatever its host: the page says both, so nobody takes it for a web page.
func appPage(value any) string {
	text, ok := value.(string)
	if !ok {
		return "an app page (not given)"
	}
	if strings.HasPrefix(text, "https://") {
		if link := textrules.ReadHTTPSAppLink(text); link.OK {
			return "the app page " + link.Value.Path + " (written as the app link " + text + ")"
		}
		return "the app link " + text
	}
	return "the app page " + text
}

// describe says what an action does.
func describe(action map[string]any, links any) string {
	kind := said(action["type"])
	switch kind {
	case "deep_link":
		fallback := ""
		if other, ok := object(action["fallback"]); ok {
			if url, ok := other["url"].(string); ok {
				fallback = " (if the app doesn't know it: the web page " + url + ")"
			} else {
				fallback = " (if the app doesn't know it: " + appPage(other["path"]) + ")"
			}
		}
		return "Opens " + appPage(action["path"]) + fallback
	case "web":
		return "Opens the web page " + said(action["url"])
	case "clikgate_link":
		var link map[string]any
		if listed, ok := object(links); ok {
			link, _ = object(listed[said(action["link_id"])])
		}
		parts := []string{}
		if deepLink, ok := object(link["deep_link"]); ok {
			deep := appPage(deepLink["path"])
			if data, ok := object(deepLink["data"]); ok && len(data) > 0 {
				deep += " with " + jsonOf(data, true)
			}
			parts = append(parts, deep)
		}
		if web, ok := link["web_url"].(string); ok {
			parts = append(parts, "the web page "+web)
		}
		if len(parts) == 0 {
			return "Opens a Clikgate link: no destination listed"
		}
		return "Opens a Clikgate link: " + strings.Join(parts, ", or ")
	case "custom":
		values, present := action["values"]
		if !present {
			values = map[string]any{}
		}
		return "Runs your app's own action " + said(action["key"]) + " with " + jsonOf(values, true)
	case "message":
		return "Shows another in-app message (" + said(action["message_id"]) + ")"
	case "referral_invite":
		return "Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed"
	case "close":
		return "Closes the message"
	}
	return "Unknown action: " + kind
}

// imageTypes are the kinds of picture the page shows.
var imageTypes = []string{"image/png", "image/webp", "image/jpeg", "image/gif"}

func imageType(value any) string {
	if text, ok := value.(string); ok {
		for _, known := range imageTypes {
			if text == known {
				return text
			}
		}
	}
	return ""
}

// The most pictures one page fetches, the most bytes it reads for each, and for all of them together. They bound
// what a page costs and are far above what a message holds (a carousel of eight slides in three sizes is 24
// pictures), so they never stand between a real message and its approval.
const (
	maxPictures         = 60
	maxPictureBytes     = 1_048_576
	maxPagePictureBytes = 20_971_520
)

// pictures fetches and checks pictures for a page: each distinct checksum once, only from the hosts the settings
// list.
type pictures struct {
	signer   *engine.Signer
	urls     map[string]any
	fetch    engine.Fetcher
	done     map[string]string
	fetched  int
	bytes    int
	complete bool
}

func (p *pictures) missing(why string) string {
	p.complete = false
	return `<span class="warn">Not shown: ` + escape(why) + `</span>`
}

func (p *pictures) load(ctx context.Context, checksum, kind string) string {
	address, hasAddress := p.urls[checksum].(string)
	if kind == "" {
		return p.missing("this is not a kind of picture the page can show.")
	}
	if !hasAddress {
		return p.missing("Clikgate gave no address for this picture.")
	}
	var hosts []textrules.DomainPattern
	if links := p.signer.Rules().Approval.Links; links != nil {
		hosts = links.ImageHosts
	}
	read := textrules.ReadWebAddress(address)
	if !read.OK || !textrules.DomainAllowed(read.Value.Host, hosts) {
		named := ""
		if read.OK {
			named = " (" + read.Value.Host + ")"
		}
		return p.missing("its address is not on a host listed under approval.links.image_hosts in your signing settings" + named + ".")
	}
	if p.fetched >= maxPictures || p.bytes >= maxPagePictureBytes {
		return p.missing("this page shows at most " + strconv.Itoa(maxPictures) + " pictures, of 20 MB together.")
	}
	p.fetched++
	response, err := p.fetch.Fetch(ctx, engine.FetchRequest{Method: "GET", URL: address, Headers: map[string]string{}, Timeout: 10 * time.Second, MaxBytes: maxPictureBytes})
	if err != nil {
		return p.missing("the picture couldn't be fetched, or is larger than 1 MB.")
	}
	var data []byte
	if response.Status == 200 {
		data = response.Body
		p.bytes += len(data)
	}
	// Only the bytes with the signed checksum are the picture phones will show
	if data == nil || len(data) > maxPictureBytes || sigcore.HexEncode(sigcore.SHA256(data)) != checksum {
		return p.missing("what was served for this picture does not match the checksum that would be signed.")
	}
	return `<img alt="" src="data:` + kind + `;base64,` + base64.StdEncoding.EncodeToString(data) + `">`
}

func (p *pictures) show(ctx context.Context, checksum, kind string) string {
	if earlier, ok := p.done[checksum]; ok {
		return earlier
	}
	html := p.load(ctx, checksum, kind)
	p.done[checksum] = html
	return html
}

// images is every variant of every image: one picture for each distinct checksum, with the sizes that use it.
func images(ctx context.Context, document *sigcore.MessageDocument, shown *pictures) string {
	assets, ok := object(document.Message["assets"])
	if !ok || len(assets) == 0 {
		return "<p>No images.</p>"
	}
	rows := ""
	for _, entry := range sigcore.EntriesOf(assets) {
		type group struct {
			kind  string
			sizes []string
		}
		order := []string{}
		groups := map[string]*group{}
		if asset, ok := object(entry.Value); ok {
			if variants, ok := object(asset["variants"]); ok {
				for _, variant := range sigcore.EntriesOf(variants) {
					checksum, kind := "", ""
					if fields, ok := object(variant.Value); ok {
						checksum, _ = fields["sha256"].(string)
						kind = imageType(fields["content_type"])
					}
					found, ok := groups[checksum]
					if !ok {
						found = &group{kind: kind}
						groups[checksum] = found
						order = append(order, checksum)
					}
					found.sizes = append(found.sizes, variant.Key)
				}
			}
		}
		if len(order) == 0 {
			shown.complete = false
			rows += "<tr><td>" + code(entry.Key) + `</td><td><span class="warn">Not shown: this image lists no picture.</span></td></tr>`
		}
		for _, checksum := range order {
			found := groups[checksum]
			rows += "<tr><td>" + code(entry.Key) + "<br>Sizes: " + escape(strings.Join(found.sizes, ", ")) + "<br>" + code(checksum) + "</td><td>" + shown.show(ctx, checksum, found.kind) + "</td></tr>"
		}
	}
	return "<table><tr><th>Image, the sizes that show this picture, and its checksum</th><th>Picture</th></tr>" + rows + "</table>"
}

// knownParts are the keys of a message the page shows in a way of their own.
var knownParts = []string{"assets", "content", "image_overrides", "links", "placeholder_fallbacks", "translations"}

// maxRawCharacters is the most characters of a document's own text the page prints.
const maxRawCharacters = 200_000

// cell is a text of the message in a cell: set as a phone sets it, each line from its first letter.
func cell(value string) string { return `<div class="t" dir="auto">` + escape(value) + `</div>` }

func contains(list []string, item string) bool {
	for _, value := range list {
		if value == item {
			return true
		}
	}
	return false
}

// words is one text as the page shows it: the way a phone draws it when it is given no values (its placeholders
// replaced by the fallback texts of its language), the text as it is written when that differs, and, for a text
// that mixes writing directions, the order a phone shows it in. language "" stands for none.
func words(value string, fills engine.Fills, language string, hasLanguage bool) string {
	names := textrules.PlaceholdersIn(value)
	shown := value
	if hasLanguage {
		shown = textrules.WithFallbacks(value, engine.FallbacksFor(fills, language))
	}
	html := cell(shown)
	if shown != value {
		html += `<div class="n">As it is written: ` + code(value) + `</div>`
	}
	left := []string{}
	for _, name := range textrules.PlaceholdersIn(shown) {
		if contains(names, name) {
			left = append(left, name)
		}
	}
	if len(left) > 0 {
		named := make([]string, len(left))
		for i, name := range left {
			named[i] = code("{" + name + "}")
		}
		html += `<div class="n">` + strings.Join(named, ", ") + `: filled in on the phone with a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>`
	} else if shown != value {
		html += `<div class="n">Shown here with its fallback texts. On a phone each name in braces may instead be a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>`
	}
	if textrules.TextDirectionOf(shown) == textrules.DirectionMixed {
		order := shown
		if orders := textrules.DisplayOrdersOf(shown); len(orders.FromLeft) > 0 {
			order = orders.FromLeft[0]
		}
		html += `<div class="n">This text holds both writing directions, so a phone may show its parts in another order than they were typed in. Read from the left, it shows: <bdo dir="ltr">` + escape(order) + `</bdo></div>`
	}
	return html
}

// outlineRow is one part of the layout.
type outlineRow struct {
	depth int
	// label is the block's type and ID, or where the part stands in the layout.
	label string
	// texts are the texts the part shows: the field that names each, and the text's ID.
	texts    [][2]string
	image    string
	hasImage bool
	taps     []tap
	ownText  string
	hasOwn   bool
}

type tap struct {
	field  string
	action map[string]any
}

// outline lists the layout in its own order: every block, and every other part that shows a text, an image or
// does something when it is tapped. A field of a part names a text when its value is the ID of a text of the
// message.
func outline(value any, path string, depth int, textIDs map[string]bool, rows *[]outlineRow) {
	if list, ok := value.([]any); ok {
		for index, item := range list {
			outline(item, path+"/"+strconv.Itoa(index), depth, textIDs, rows)
		}
		return
	}
	fields, ok := object(value)
	if !ok {
		return
	}
	kind, block := fields["type"].(string)
	item := outlineRow{depth: depth}
	switch {
	case block:
		item.label = kind
		if id, ok := fields["id"].(string); ok {
			item.label += " " + id
		}
	case path == "":
		item.label = "the whole message"
	default:
		item.label = path
	}
	entries := sigcore.EntriesOf(fields)
	for _, entry := range entries {
		text, isText := entry.Value.(string)
		action, isObject := object(entry.Value)
		switch {
		case (entry.Key == "action" || entry.Key == "tap_action") && isObject:
			item.taps = append(item.taps, tap{field: entry.Key, action: action})
		case (entry.Key == "asset_id" || entry.Key == "image") && isText:
			item.image, item.hasImage = text, true
		case entry.Key == "translation_key" && isText:
			item.ownText, item.hasOwn = text, true
		case entry.Key != "type" && entry.Key != "id" && isText && textIDs[text]:
			item.texts = append(item.texts, [2]string{entry.Key, text})
		}
	}
	if block || len(item.texts) > 0 || item.hasImage || len(item.taps) > 0 || item.hasOwn {
		*rows = append(*rows, item)
	}
	next := depth
	if block {
		next++
	}
	for _, entry := range entries {
		if entry.Key != "action" && entry.Key != "tap_action" {
			outline(entry.Value, path+"/"+entry.Key, next, textIDs, rows)
		}
	}
}

// utf16Length is the length of a text in UTF-16 units, as the reference counts a text's length.
func utf16Length(text string) int {
	n := 0
	for _, r := range text {
		if r >= 0x10000 {
			n += 2 // a code point above U+FFFF is a pair of UTF-16 units
		} else {
			n++
		}
	}
	return n
}

// languageTexts are the texts of one language.
type languageTexts struct {
	code  string
	texts map[string]any
}

// summary shows a request: what Clikgate reports, then each document as it would be signed. complete is false
// when something that would be signed couldn't be shown.
// withdrawalSummary shows what a withdrawal request would sign: which message is taken away, and up to which
// version.
func withdrawalSummary(request *engine.Request, mode sigcore.Mode, name, who string) (string, bool) {
	html := "<table>" + row("What this is", "Taking an in-app message away, for good") + row("Message, as Clikgate names it", escape(name)) + row("Ended in Clikgate by", escape(who)) + "</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>"
	var d *sigcore.WithdrawalNotice
	text := ""
	if len(request.Documents) == 1 {
		text = request.Documents[0]
		if read, problem := sigcore.ReadWithdrawalNotice(text); problem == nil {
			d = read
		}
	}
	if d == nil || d.Mode != mode {
		return html + `<p class="warn">This notice can't be read, or isn't a ` + escape(string(mode)) + " notice. It would not be signed.</p>", false
	}
	html += "<h2>The notice</h2><table>" + row("Message ID", code(d.MessageID)) + row("Takes away", escape("every version up to "+strconv.FormatInt(d.ThroughVersion, 10))) + row("Mode", escape(string(d.Mode))) + row("Written", escape(timeText(&d.IssuedAt))) + "</table><p>Phones that receive this notice never show these versions again. It can't be undone; a later version can still be published.</p>"
	html += "<details><summary>The exact text that would be signed</summary><pre>" + escape(text) + "</pre></details>"
	return html, true
}

// settingsSummary shows what a settings request would sign: the limits, the quiet screens and the web domains, for
// every app of the organisation.
func settingsSummary(request *engine.Request, mode sigcore.Mode, who, approved string) (string, bool) {
	html := "<table>" + row("What this is", "The delivery settings of your in-app messages") + row("Changed in Clikgate by", escape(who)) + row("Approved in Clikgate by", escape(approved)) + "</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>"
	var d *sigcore.SettingsDocument
	text := ""
	if len(request.Documents) == 1 {
		text = request.Documents[0]
		if read, problem := sigcore.ReadSettingsDocument(text); problem == nil {
			d = read
		}
	}
	if d == nil || d.Mode != mode {
		return html + `<p class="warn">These settings can't be read, or aren't ` + escape(string(mode)) + " settings. They would not be signed.</p>", false
	}
	s := d.Settings
	list := func(items []string) string {
		if len(items) == 0 {
			return "none"
		}
		shown := make([]string, len(items))
		for i, item := range items {
			shown[i] = code(item)
		}
		return strings.Join(shown, ", ")
	}
	whole := func(value int64) string { return escape(strconv.FormatInt(value, 10)) }
	defaults := `<span class="warn">off</span>`
	if s.QuietDefaults {
		defaults = "on"
	}
	domains := "any domain your signing rules allow"
	if s.WebDomains != nil {
		domains = list(s.WebDomains)
	}
	html += "<h2>The settings</h2><table>" + row("Version", whole(d.Version)) + row("Mode", escape(string(d.Mode))) + row("Apply to", "every app of the organisation") + row("Until", escape(timeText(&d.NotAfter))) + row("Messages a day, at most", whole(s.Limits.PerDay)) + row("Messages a week, at most", whole(s.Limits.PerWeek)) + row("Pop-ups in one session, at most", whole(s.Limits.OverlaysPerSession)) + row("Built-in quiet screens (sign-in, PIN, one-time code, password, payment)", defaults) + row("More quiet screens", list(s.QuietScreens)) + row("More quiet words", list(s.QuietWords)) + row("Web pages may be on", domains) + "</table>"
	raw, first := text, ""
	if utf16Length(text) > maxRawCharacters {
		raw, first = sigcore.FirstCodePoints(text, maxRawCharacters), " (the first part)"
	}
	html += "<details><summary>The exact text that would be signed" + first + "</summary><pre>" + escape(raw) + "</pre></details>"
	return html, true
}

func summary(ctx context.Context, request *engine.Request, mode sigcore.Mode, shown *pictures) (string, bool) {
	who := "API key " + request.Publisher.APIKeyPrefix
	if request.Publisher.Type == "user" {
		who = request.Publisher.Email + " (" + request.Publisher.Role + ")"
	}
	approved := "nobody"
	if request.Approver != nil {
		name := request.Approver.Email
		if name == "" {
			name = request.Approver.APIKeyPrefix
		}
		approved = name + " (" + request.Approver.Role + ")"
	}
	name := request.ID
	if text, ok := request.Info["message_name"].(string); ok {
		name = text
	}
	if request.Purpose == engine.PurposeSettings {
		return settingsSummary(request, mode, who, approved)
	}
	if request.Purpose == engine.PurposeWithdraw {
		return withdrawalSummary(request, mode, name, who)
	}
	complete := true
	var html strings.Builder
	html.WriteString("<table>" + row("Message, as Clikgate names it", escape(name)) + row("Published in Clikgate by", escape(who)) + row("Approved in Clikgate by", escape(approved)) + "</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>")
	for index, text := range request.Documents {
		d, problem := sigcore.ReadMessageDocument(text, sigcore.DocumentRequest)
		if problem != nil || d.Mode != mode {
			complete = false
			html.WriteString("<h2>Part " + strconv.Itoa(index+1) + `</h2><p class="warn">This part can't be read, or isn't a ` + escape(string(mode)) + " message. It would not be signed.</p>")
			continue
		}
		html.WriteString(documentPart(ctx, text, d, shown))
	}
	return html.String(), complete && shown.complete
}

// documentPart shows one document.
func documentPart(ctx context.Context, text string, d *sigcore.MessageDocument, shown *pictures) string {
	message := d.Message
	apps := "every app of the organisation"
	if !d.AllApps {
		names := make([]string, len(d.Apps))
		for i, app := range d.Apps {
			names[i] = app.Identifier + " (" + app.Platform + ")"
		}
		apps = strings.Join(names, ", ")
	}
	until := "half an hour after it is signed"
	preview := "no"
	if d.PreviewDevice == nil {
		until = timeText(d.NotAfter)
	} else {
		preview = "yes, on the one paired phone " + code(*d.PreviewDevice)
	}
	title := "The message"
	if d.Variant != nil {
		title = "Variant " + *d.Variant
	}
	var html strings.Builder
	html.WriteString("<h2>" + escape(title) + "</h2><table>" + row("Message ID", code(d.MessageID)) + row("Version", escape(strconv.FormatInt(d.Version, 10))) + row("Mode", escape(string(d.Mode))) +
		row("Shows in", escape(apps)) + row("From", escape(timeText(d.NotBefore))) + row("Until", escape(until)) + row("Preview", preview) + "</table>")
	other := ""
	for _, entry := range sigcore.EntriesOf(message) {
		if !contains(knownParts, entry.Key) {
			other += row(entry.Key, code(jsonOf(entry.Value, true)))
		}
	}
	if other == "" {
		html.WriteString("<h2>Format, place and timing</h2><p>None.</p>")
	} else {
		html.WriteString("<h2>Format, place and timing</h2><table>" + other + "</table>")
	}

	// The layout, block by block: its words in every language, its image, and what a tap does
	fills := engine.FillsOf(message)
	languages := []languageTexts{}
	if translations, ok := object(message["translations"]); ok {
		for _, entry := range sigcore.EntriesOf(translations) {
			if texts, ok := object(entry.Value); ok {
				languages = append(languages, languageTexts{code: entry.Key, texts: texts})
			}
		}
	}
	textIDs := map[string]bool{}
	for _, language := range languages {
		for id := range language.texts {
			textIDs[id] = true
		}
	}
	rows := []outlineRow{}
	outline(message["content"], "", 0, textIDs, &rows)
	used := map[string]bool{}
	assets, _ := object(message["assets"])
	lines := ""
	for _, item := range rows {
		parts := ""
		for _, named := range item.texts {
			field, id := named[0], named[1]
			used[id] = true
			label := "Words"
			if field != "text" {
				label = "Words (" + escape(field) + ")"
			}
			parts += `<div class="l">` + label + ", text " + code(id) + "</div>"
			for _, language := range languages {
				parts += `<div class="l">` + escape(language.code) + "</div>"
				if value, ok := language.texts[id].(string); ok {
					parts += words(value, fills, language.code, true)
				} else {
					parts += `<div class="n">No text in this language.</div>`
				}
			}
		}
		if item.hasOwn {
			parts += `<div class="l">A text of your own app</div><div class="n">` + code(item.ownText) + ": built into your app. It is not part of the message and is not shown here.</div>"
		}
		if item.hasImage {
			// The picture of the first size here; every size is under "Images"
			checksum, kind, found := "", "", false
			if asset, ok := object(assets[item.image]); ok {
				if variants, ok := object(asset["variants"]); ok {
					if entries := sigcore.EntriesOf(variants); len(entries) > 0 {
						if first, ok := object(entries[0].Value); ok {
							checksum, found = first["sha256"].(string)
							kind = imageType(first["content_type"])
						}
					}
				}
			}
			parts += `<div class="l">Image ` + code(item.image) + "</div>"
			if found {
				parts += shown.show(ctx, checksum, kind)
			} else {
				parts += `<div class="n">Not among the images of this message.</div>`
			}
		}
		for _, t := range item.taps {
			label := "When the message is tapped"
			if t.field == "action" {
				label = "When it is tapped"
			}
			parts += `<div class="l">` + label + `</div><div class="n">` + escape(describe(t.action, message["links"])) + "</div>"
		}
		if parts == "" {
			parts = `<div class="n">Shows nothing of its own.</div>`
		}
		lines += "<tr><td>" + strings.Repeat("&nbsp;&nbsp;&nbsp;", min(item.depth, 12)) + code(item.label) + "</td><td>" + parts + "</td></tr>"
	}
	if lines == "" {
		html.WriteString("<h2>What people see and can tap, block by block</h2><p>The layout has no blocks.</p>")
	} else {
		html.WriteString("<h2>What people see and can tap, block by block</h2><table><tr><th>Block</th><th>Its words, its image and what a tap does</th></tr>" + lines + "</table>")
	}

	// Every other text of the message: signed too, though no block names it
	unused := ""
	for _, language := range languages {
		for _, entry := range sigcore.EntriesOf(language.texts) {
			if used[entry.Key] {
				continue
			}
			shownText := ""
			if value, ok := entry.Value.(string); ok {
				shownText = words(value, fills, language.code, true)
			} else {
				shownText = escape(jsonOf(entry.Value, true))
			}
			unused += "<tr><td>" + escape(language.code) + "</td><td>" + code(entry.Key) + "</td><td>" + shownText + "</td></tr>"
		}
	}
	if unused != "" {
		html.WriteString("<h2>Texts that no block names</h2><table><tr><th>Language</th><th>Text</th><th>Words</th></tr>" + unused + "</table>")
	}

	html.WriteString("<h2>Shown when a value can&#39;t be filled in</h2>")
	fallbacks, _ := object(message["placeholder_fallbacks"])
	if len(fallbacks) == 0 {
		html.WriteString("<p>Nothing.</p>")
	} else {
		filled := ""
		for _, placeholder := range sigcore.EntriesOf(fallbacks) {
			byLanguage, _ := object(placeholder.Value)
			for _, entry := range sigcore.EntriesOf(byLanguage) {
				shownText := ""
				if value, ok := entry.Value.(string); ok {
					shownText = words(value, fills, "", false)
				} else {
					shownText = escape(jsonOf(entry.Value, true))
				}
				filled += "<tr><td>" + code("{"+placeholder.Key+"}") + "</td><td>" + escape(entry.Key) + "</td><td>" + shownText + "</td></tr>"
			}
		}
		html.WriteString("<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>" + filled + "</table>")
	}
	html.WriteString("<h2>Images</h2>" + images(ctx, d, shown))
	if overrides, ok := object(message["image_overrides"]); ok && len(overrides) > 0 {
		listed := ""
		for _, language := range sigcore.EntriesOf(overrides) {
			blocks, _ := object(language.Value)
			for _, entry := range sigcore.EntriesOf(blocks) {
				asset, isText := entry.Value.(string)
				if !isText {
					asset = jsonOf(entry.Value, true)
				}
				listed += "<tr><td>" + escape(language.Key) + "</td><td>" + code(entry.Key) + "</td><td>" + code(asset) + "</td></tr>"
			}
		}
		html.WriteString("<h2>Images that differ by language</h2><table><tr><th>Language</th><th>Block</th><th>Image</th></tr>" + listed + "</table>")
	}
	cut := utf16Length(text) > maxRawCharacters
	raw, first := text, ""
	if cut {
		raw, first = sigcore.FirstCodePoints(text, maxRawCharacters), " (the first part)"
	}
	html.WriteString("<details><summary>The exact text that would be signed" + first + "</summary><pre>" + escape(raw) + "</pre></details>")
	return html.String()
}

// formValues reads a form or a query (application/x-www-form-urlencoded) as URLSearchParams does: `+` is a space,
// a broken %-escape is kept as it is, bytes that aren't UTF-8 become U+FFFD, and the last of two equal names counts.
func formValues(text string) map[string]string {
	out := map[string]string{}
	if text == "" {
		return out
	}
	for _, part := range strings.Split(text, "&") {
		if part == "" {
			continue
		}
		name, value, _ := strings.Cut(part, "=")
		out[formDecode(name)] = formDecode(value)
	}
	return out
}

func formDecode(text string) string {
	var out []byte
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case c == '+':
			out = append(out, ' ')
		case c == '%' && i+2 < len(text) && isHex(text[i+1]) && isHex(text[i+2]):
			out = append(out, unhex(text[i+1])<<4|unhex(text[i+2]))
			i += 2
		default:
			out = append(out, c)
		}
	}
	return strings.ToValidUTF8(string(out), string(utf8.RuneError))
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}

func unhex(c byte) byte {
	switch {
	case c >= '0' && c <= '9':
		return c - '0'
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10
	}
	return c - 'A' + 10
}

// PageRequest is a request to the review page.
type PageRequest struct {
	Method string
	// URL is the request's path and query (`/approvals?token=…`).
	URL  string
	Body []byte
	// Approver is who is signed in, when the page stands behind the organisation's own sign-in (it should): that
	// name goes into the decision, and the page asks for none. "" when nobody is known.
	Approver string
}

// maxFormBytes is how much of a posted form the page reads.
const maxFormBytes = 16_384

// ApprovalPage is the review page's handler, for the address in approval.links.base_url. GET with ?token= shows
// the request; POST (the page's own form) records the decision. Pictures are fetched with the signer's Fetcher.
//
// The link is all a person needs to decide, for as long as it is valid: serve this page behind your own sign-in,
// and pass who is signed in as Approver.
//
// TypeScript: approvalPage.
//
//	answer := ApprovalPage(ctx, signer, api, PageRequest{Method: "GET", URL: "/approvals?token=…"})
func ApprovalPage(ctx context.Context, signer *engine.Signer, api API, request PageRequest) RouteResponse {
	method := ""
	switch sigcore.ASCIILower(request.Method) {
	case "get":
		method = "GET"
	case "post":
		method = "POST"
	}
	if method == "" {
		answer := page(405, "Not available", "")
		answer.Header["Allow"] = "GET, POST"
		return answer
	}
	form := map[string]string{}
	token, hasToken := "", false
	if method == "POST" {
		body := request.Body
		if len(body) > maxFormBytes {
			body = body[:maxFormBytes]
		}
		form = formValues(strings.ToValidUTF8(string(body), string(utf8.RuneError)))
		token, hasToken = form["token"]
	} else {
		query := ""
		if at := strings.IndexByte(request.URL, '?'); at >= 0 {
			query = request.URL[at+1:]
		}
		token, hasToken = formValues(query)["token"]
	}
	var link map[string]any
	keyID := ""
	if hasToken {
		link, keyID, _ = engine.ReadSignedToken(token, signer.PublicKeys())
	}
	mode := sigcore.Mode("")
	if text, ok := link["mode"].(string); ok && (text == string(sigcore.ModeLive) || text == string(sigcore.ModeTest)) {
		mode = sigcore.Mode(text)
	}
	// A link counts only when a key that signs this mode made it: a test key can never open the door to a Live message
	byRightKey := false
	if link != nil && mode != "" {
		for _, key := range signer.SigningKeys(mode) {
			if key.PublicKey().KeyID == keyID {
				byRightKey = true
			}
		}
	}
	linkRequestID, hasID := link["request_id"].(string)
	expiresAt, hasExpiry := link["expires_at"].(int64)
	if link == nil || mode == "" || !byRightKey || link["type"] != "approval_link" || !hasID || !hasExpiry {
		return page(403, "This link is not valid", "<p>Ask for a new approval link.</p>")
	}
	if expiresAt < signer.NowSeconds() {
		return page(403, "This link has expired", "<p>Ask the publisher to publish the message again.</p>")
	}
	value, err := api.GetRequest(ctx, linkRequestID)
	if err != nil {
		return page(502, "The message couldn't be loaded", "<p>Clikgate did not return the request. It may already be signed, refused or cancelled.</p>")
	}
	read := engine.ReadRequest(value)
	if !read.OK {
		return page(502, "The message couldn't be loaded", "<p>Clikgate returned a request that cannot be read.</p>")
	}
	digest := sigcore.DocumentsDigest(read.Request.Documents)
	// The link was made for one exact content and one mode. Anything else is not what was sent for approval
	if digest != link["documents_sha256"] || read.Request.Mode != mode || read.Request.ID != linkRequestID {
		return page(409, "The message has changed", `<p class="warn">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>`)
	}
	urls, _ := object(read.Request.Info["asset_urls"])
	shown := &pictures{signer: signer, urls: urls, fetch: signer.Fetcher(), done: map[string]string{}, complete: true}
	html, complete := summary(ctx, read.Request, mode, shown)
	if method == "GET" {
		warning, approve := "", ""
		if complete {
			approve = `<button name="decision" value="approved">Approve and sign</button>`
		} else {
			warning = `<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here. You can refuse it, or fix what is missing and open the link again.</p>`
		}
		who := `<p><label>Your name or email, for your organisation&#39;s records<br><input name="approver" maxlength="200" required></label></p>`
		if request.Approver != "" {
			who = "<p>Deciding as " + escape(request.Approver) + ".</p>"
		}
		body := html + "<h2>Your decision</h2>" + warning + `<form method="post"><input type="hidden" name="token" value="` + escape(token) + `">` + who + "<p>" + approve + `<button name="decision" value="refused">Refuse</button></p></form>`
		return page(200, "Approve an in-app message", body)
	}
	decision := ""
	switch form["decision"] {
	case engine.DecisionApproved:
		decision = engine.DecisionApproved
	case engine.DecisionRefused:
		decision = engine.DecisionRefused
	}
	keys := signer.SigningKeys(mode)
	if decision == "" || len(keys) == 0 {
		return page(400, "Nothing was recorded", "<p>Choose Approve or Refuse.</p>")
	}
	if decision == engine.DecisionApproved && !complete {
		return page(409, "Nothing was approved", `<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here.</p>`)
	}
	approver := request.Approver
	if approver == "" {
		approver = form["approver"]
	}
	decided, err := engine.DecisionToken(ctx, keys[0], read.Request.ID, mode, digest, decision, approver, signer.NowSeconds())
	if err == nil {
		err = api.SubmitApproval(ctx, read.Request.ID, decided)
	}
	if err != nil {
		return page(502, "Your decision was not recorded", "<p>Clikgate could not be reached. Try again.</p>")
	}
	if decision == engine.DecisionApproved {
		return page(200, "Approved", "<p>Your signing service will now sign the message.</p>")
	}
	return page(200, "Refused", "<p>The message will not be signed.</p>")
}

// ServePage serves the review page on net/http. approver gives who is signed in ("" for nobody known).
//
//	ServePage(w, r, signer, api, func(r *http.Request) string { return r.Header.Get("X-Signed-In-Email") })
func ServePage(w http.ResponseWriter, r *http.Request, signer *engine.Signer, api API, approver func(*http.Request) string) {
	// Only the start of a form is read: the page's own form is far smaller
	var body []byte
	if r.Body != nil {
		body, _ = io.ReadAll(io.LimitReader(r.Body, maxFormBytes))
	}
	request := PageRequest{Method: r.Method, URL: r.URL.RequestURI(), Body: body}
	if approver != nil {
		request.Approver = approver(r)
	}
	Write(w, ApprovalPage(r.Context(), signer, api, request))
}
