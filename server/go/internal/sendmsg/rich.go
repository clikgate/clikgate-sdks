package sendmsg

// The rich part of a push send request (SPEC 42.1).

import (
	"encoding/json"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

var (
	designShape   = regexp.MustCompile(`^iam_[0-9A-Za-z]{26}$`)
	groupShape    = regexp.MustCompile(`^pug_[0-9A-Za-z]{26}$`)
	templateShape = regexp.MustCompile(`^[a-z][a-z_]{0,39}$`)
	variantShape  = regexp.MustCompile(`^[a-e]$`)
	digitsShape   = regexp.MustCompile(`^[0-9]{1,15}$`)
	wholeShape    = regexp.MustCompile(`^-?(?:0|[1-9][0-9]*)$`)
)

// richNumbers are the values that are whole numbers, and their ranges; richTexts the values that are texts.
var (
	richNumbers = map[string][2]int64{"ends_at": {0, 253_402_300_799}, "progress": {0, 100}}
	richTexts   = map[string]bool{"reward_amount": true, "campaign_name": true, "first_name_of_referrer": true, "partner_display_name": true}
)

// MaxRichValuesBytes is the most the values of a rich push may take, written as RichValuesJSON.
const MaxRichValuesBytes = 512

// RichPart is the rich part of a push that could be read. ExpiresAt 0 and Variant "" are none.
type RichPart struct {
	DesignID    string
	Version     int64
	Variant     string
	Group       string
	Template    string
	AndroidData bool
	ExpiresAt   int64
	// Fixed are the step's own values, shaped.
	Fixed map[string]any
	// Items are the values the server fills: name and template.
	Items [][2]string
}

// whole reads a JSON whole number in [low, high].
func whole(value any, low, high int64) (int64, bool) {
	number, ok := value.(json.Number)
	if !ok || !wholeShape.MatchString(string(number)) {
		return 0, false
	}
	n, err := strconv.ParseInt(string(number), 10, 64)
	return n, err == nil && n >= low && n <= high
}

// ReadRich reads the rich part of a push; nil when there is none or one field can't be read.
//
//	part := ReadRich(request.Rich)
func ReadRich(value any) *RichPart {
	given, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	text := func(name string, shape *regexp.Regexp) (string, bool) {
		s, ok := given[name].(string)
		return s, ok && shape.MatchString(s)
	}
	p := &RichPart{Fixed: map[string]any{}}
	var okDesign, okGroup, okTemplate bool
	p.DesignID, okDesign = text("design_id", designShape)
	p.Group, okGroup = text("group", groupShape)
	p.Template, okTemplate = text("template", templateShape)
	if !okDesign || !okGroup || !okTemplate {
		return nil
	}
	if p.Version, ok = whole(given["version"], 1, 1<<53); !ok {
		return nil
	}
	if p.AndroidData, ok = given["android_data"].(bool); !ok {
		return nil
	}
	switch variant := given["variant"].(type) {
	case nil:
	case string:
		if !variantShape.MatchString(variant) {
			return nil
		}
		p.Variant = variant
	default:
		return nil
	}
	if given["expires_at"] != nil {
		if p.ExpiresAt, ok = whole(given["expires_at"], 0, 253_402_300_799); !ok {
			return nil
		}
	}
	fixed, isMap := given["fixed_values"].(map[string]any)
	if given["fixed_values"] != nil && !isMap {
		return nil
	}
	for name, limits := range richNumbers {
		if n, ok := whole(fixed[name], limits[0], limits[1]); ok {
			p.Fixed[name] = n
		}
	}
	items, isList := given["values"].([]any)
	if given["values"] != nil && !isList {
		return nil
	}
	for _, item := range items {
		one, _ := item.(map[string]any)
		name, _ := one["name"].(string)
		kind, _ := one["kind"].(string)
		template, _ := one["template"].(string)
		if name == "" || (kind != "number" && kind != "text") || template == "" || utf8.RuneCountInString(template) > 200 {
			continue
		}
		p.Items = append(p.Items, [2]string{name, template})
	}
	return p
}

// RichValues are the values of a rich push: the fixed ones, then those filled (fill fills one template, format line).
// Empty when they would take more than MaxRichValuesBytes.
func (p *RichPart) RichValues(fill func(template string) string) map[string]any {
	out := map[string]any{}
	for name, value := range p.Fixed {
		out[name] = value
	}
	for _, item := range p.Items {
		name, filled := item[0], fill(item[1])
		if limits, ok := richNumbers[name]; ok {
			if !digitsShape.MatchString(filled) {
				continue
			}
			if n, err := strconv.ParseInt(filled, 10, 64); err == nil && n >= limits[0] && n <= limits[1] {
				out[name] = n
			}
		} else if richTexts[name] && filled != "" {
			out[name] = filled
		}
	}
	if len(RichValuesJSON(out)) > MaxRichValuesBytes {
		return map[string]any{}
	}
	return out
}

// RichValuesJSON writes values as cg_x: names in order, no spaces, texts with only \ and " escaped (SPEC 42.2).
//
//	RichValuesJSON(map[string]any{"progress": int64(40)}) // {"progress":40}
func RichValuesJSON(values map[string]any) string {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	b.WriteByte('{')
	for i, name := range names {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(quoteRich(name))
		b.WriteByte(':')
		switch v := values[name].(type) {
		case int64:
			b.WriteString(strconv.FormatInt(v, 10))
		case int:
			b.WriteString(strconv.Itoa(v))
		case string:
			b.WriteString(quoteRich(v))
		}
	}
	b.WriteByte('}')
	return b.String()
}

func quoteRich(text string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(text) + `"`
}
