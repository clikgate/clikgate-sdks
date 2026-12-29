package sendmsg

import (
	"encoding/json"
	"fmt"
	"html/template"
	"math/big"
	"math/rand"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

type vectorVariable struct {
	Name, Source, Kind string
	Fallback           *string
	Value              any
}

// Every case of the shared vectors.
func TestFillCases(t *testing.T) {
	data, err := os.ReadFile("../../../conformance/vectors/message-fill-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []struct {
			ID, Style, Format, Content string
			Variables                  []vectorVariable
			Values                     map[string]any
			Filled                     *string
			Missing                    []string
		}
	}
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.UseNumber()
	if err := decoder.Decode(&file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 50 {
		t.Fatalf("only %d cases", len(file.Cases))
	}
	for _, item := range file.Cases {
		variables := make([]Variable, len(item.Variables))
		for i, v := range item.Variables {
			variables[i] = Variable(v)
		}
		filler := NewFiller(variables, item.Values, item.Style)
		got := filler.Fill(item.Content, item.Format)
		if !reflect.DeepEqual(append([]string{}, filler.Missing()...), append([]string{}, item.Missing...)) {
			t.Errorf("%s: missing %v, want %v", item.ID, filler.Missing(), item.Missing)
		}
		if item.Filled != nil && got != *item.Filled {
			t.Errorf("%s: got %q, want %q", item.ID, got, *item.Filled)
		}
	}
}

type (
	ownText   string
	ownNumber int64
	sneaky    string
)

// String is never asked: what counts is the text the value holds.
func (sneaky) String() string { return "<b>not me</b>" }

func TestTheValuesGoCanGive(t *testing.T) {
	text, empty, number := "Ada", "", 7
	var none *string
	for _, test := range []struct {
		name  string
		value any
		want  string // "" is missing
	}{
		{"text", "Ada", "Ada"}, {"trimmed", " \tAda\r\n", "Ada"}, {"safe html is escaped", template.HTML("<b>A</b>"), "&lt;b&gt;A&lt;/b&gt;"},
		{"safe url", template.URL("a&b"), "a&amp;b"}, {"own type", ownText("<"), "&lt;"}, {"a String method is not asked", sneaky("Ada"), "Ada"},
		{"pointer", &text, "Ada"}, {"pointer to nothing", none, ""}, {"pointer to an empty text", &empty, ""}, {"pointer to a number", &number, "7"},
		{"int", -3, "-3"}, {"uint64", uint64(18446744073709551615), "18446744073709551615"}, {"own number", ownNumber(12), "12"},
		{"big", new(big.Int).Lsh(big.NewInt(1), 70), "1180591620717411303424"}, {"nil big", (*big.Int)(nil), ""},
		{"json whole", json.Number("42"), "42"}, {"json minus zero", json.Number("-0"), "0"}, {"json decimal", json.Number("4.20"), ""}, {"json exponent", json.Number("1e3"), ""}, {"json nonsense", json.Number("x"), ""},
		{"float", 4.0, ""}, {"true", true, ""}, {"list", []string{"a"}, ""}, {"bytes", []byte("Ada"), ""}, {"object", map[string]any{}, ""}, {"nil", nil, ""},
		{"not utf-8", "A\xffda", ""}, {"a time", time.Now(), ""}, {"an error", json.Unmarshal([]byte("{"), new(int)), ""},
		{"a long s is no s", "http\u017f:/ x", "http\u017f:/ x"}, {"joined by a control", "www\x01.bad.example", ""}, {"joined by a direction mark", "https:\u202e//bad", ""},
		{"1000 code points", strings.Repeat("é", 1000), strings.Repeat("é", 1000)}, {"1001 code points", strings.Repeat("é", 1001), ""},
	} {
		filler := NewFiller([]Variable{{Name: "a", Source: SourceServer, Kind: KindText}}, map[string]any{"a": test.value}, DefaultStyle)
		got := filler.Fill("{{a}}", FormatHTML)
		if got != test.want || (test.want == "") != (len(filler.Missing()) == 1) {
			t.Errorf("%s: got %.40q, missing %v", test.name, got, filler.Missing())
		}
	}
}

// What is put in is never read again, and no character of it means anything to the replacing.
func TestAFilledValueIsPlainText(t *testing.T) {
	values := map[string]any{"a": "{{b}} $1 ${1} \\1 $& %s", "b": "B"}
	variables := []Variable{{Name: "a", Source: SourceServer, Kind: KindText}, {Name: "b", Source: SourceServer, Kind: KindText}}
	if got := NewFiller(variables, values, DefaultStyle).Fill("{{a}}|{{b}}|{{c}}", FormatText); got != "{{b}} $1 ${1} \\1 $& %s|B|{{c}}" {
		t.Errorf("got %q", got)
	}
}

func TestCleaning(t *testing.T) {
	for _, test := range []struct{ value, format, want string }{
		{"a\r\u202a\nb", FormatText, "a\nb"}, {"a\r\nb\rc", FormatText, "a\nb\nc"}, {"a\x00\u2028b\tc", FormatText, "ab\tc"},
		{"a\r\n\x01 b", FormatLine, "a  b"}, {"\u2028a\u0085", FormatLine, "a"}, {"&amp;<'\">", FormatHTML, "&amp;amp;&lt;&#39;&quot;&gt;"},
	} {
		if got := Written(test.value, test.format); got != test.want {
			t.Errorf("%q as %s: %q, want %q", test.value, test.format, got, test.want)
		}
	}
}

const readable = `{"id":"srq_1","protocol":1,"livemode":true,"channel":"sms","customer_id":"user_1","expires_at":"2030-01-01T00:00:00Z","variable_style":"{{ }}","variables":[],"sms":{"text":"Hi"}}`

func TestReadRequest(t *testing.T) {
	if ReadRequest([]byte(readable)) == nil {
		t.Fatal("a request can't be read")
	}
	for name, change := range map[string][2]string{
		"another protocol": {`"protocol":1`, `"protocol":2`}, "a text as the protocol": {`"protocol":1`, `"protocol":"1"`}, "an unknown channel": {`"sms"`, `"fax"`},
		"no customer": {`"user_1"`, `""`}, "no mode": {`"livemode":true`, `"livemode":null`}, "a date": {`2030-01-01T00:00:00Z`, `2030-01-01`}, "no such date": {`2030-01-01T`, `2030-13-01T`},
		"another style": {`{{ }}`, `<< >>`}, "no variables": {`"variables":[]`, `"variables":null`}, "a variable without a name": {`[]`, `[{"source":"server","kind":"text"}]`},
		"a variable of no kind": {`[]`, `[{"name":"a","source":"server"}]`}, "no text": {`"text":"Hi"`, `"text":null`}, "a number as text": {`"text":"Hi"`, `"text":1`},
		"half a pair": {`"Hi"`, `"\ud83d"`}, "bytes that aren't UTF-8": {`"Hi"`, "\"\xff\""},
	} {
		if ReadRequest([]byte(strings.ReplaceAll(readable, change[0], change[1]))) != nil {
			t.Errorf("%s: it was read", name)
		}
	}
	// A key with another case is another key
	if ReadRequest([]byte(strings.Replace(readable, `"customer_id"`, `"Customer_ID"`, 1))) != nil {
		t.Error("Customer_ID was read as customer_id")
	}
	if ReadRequest([]byte(strings.Replace(readable, `"Hi"`, `"\ud83d\ude00"`, 1))) == nil {
		t.Error("a whole pair was refused")
	}
}

func TestReadLease(t *testing.T) {
	one := `{"lease_id":"l","request":{}}`
	for text, want := range map[string]int{
		`{"requests":[]}`: 0, `{"requests":[` + one + `]}`: 1, `{"requests":[` + one + `,` + one + `,` + one + `]}`: 2,
		`{"requests":[{"lease_id":1,"request":{}},7,null,` + one + `]}`: 1,
		// no list of requests is an empty one, as in the signing connection
		`{}`: 0, `{"requests":{}}`: 0, `[]`: -1, ``: -1, "{\"requests\":[]}x": -1, "<html>": -1,
	} {
		got, ok := ReadLease([]byte(text), 2)
		if ok != (want >= 0) || (ok && len(got) != want) {
			t.Errorf("%s: %d, %v", text, len(got), ok)
		}
	}
}

func TestHasLinkText(t *testing.T) {
	for text, want := range map[string]bool{
		"": false, "://": true, "a://b": true, ":/": false, "www.": true, "x.wWw.y": true, "awww.": true, "ww.": false, ".ww.w": false,
		"www": false, "w.ww.": false, "\x17\x17\x17.": false, "ſwww": false, "a.b.c": false, "ww\uff57.": false,
	} {
		if hasLinkText(text) != want {
			t.Errorf("%q: not %v", text, want)
		}
	}
}

// A hostile content takes no time.
func TestLongContent(t *testing.T) {
	start := time.Now()
	filler := NewFiller([]Variable{{Name: "a", Source: SourceServer, Kind: KindText}}, map[string]any{"a": strings.Repeat("<", 1000)}, DefaultStyle)
	const most = 1 << 20
	for _, part := range []string{"{{", "{{ ", "{{a", "{{" + strings.Repeat(" ", 1000)} {
		filler.Fill(strings.Repeat(part, most/len(part)), FormatHTML)
	}
	filler.Fill(strings.Repeat("{{a}}", 20_000), FormatHTML)
	limit := 20 * time.Second // well under a second on its own; the allowance is for a slow machine
	if raceDetector {
		limit = 90 * time.Second
	}
	if took := time.Since(start); took > limit {
		t.Errorf("it took %v", took)
	}
}

// Each refused value can make the next one a link, so a content can be written to need many readings. After 20 of them
// every value in it counts as missing.
func TestAContentIsReadTwentyTimesAtMost(t *testing.T) {
	chain := func(length int) (string, []Variable, map[string]any) {
		// Piece i is a link once a(i+1) shows its fallback ".com", and the pieces come in the order that needs a pass each
		variables, values, pieces := []Variable{}, map[string]any{}, make([]string, length)
		for i := 0; i < length; i++ {
			name, fallback := "a"+strconv.Itoa(i), ".com"
			variables = append(variables, Variable{Name: name, Source: SourceServer, Kind: KindText, Fallback: &fallback})
			values[name] = "bad"
			if i == 0 {
				pieces[length-1] = "{{a0}}.com"
			} else {
				pieces[length-1-i] = "{{" + name + "}}{{a" + strconv.Itoa(i-1) + "}}"
			}
		}
		alone := "x"
		variables = append(variables, Variable{Name: "alone", Source: SourceServer, Kind: KindText, Fallback: &alone})
		values["alone"] = "Ada"
		return strings.Join(pieces, " ") + " {{alone}}", variables, values
	}
	for length, want := range map[int]string{5: "Ada", 19: "Ada", 20: "x", 60: "x"} {
		content, variables, values := chain(length)
		got := NewFiller(variables, values, DefaultStyle).Fill(content, FormatText)
		if !strings.HasSuffix(got, " "+want) || strings.Contains(got, "bad") {
			t.Errorf("%d: %q", length, got)
		}
	}
}

// Together with the text next to them, and in one content only.
func TestValuesThatMakeALinkTogether(t *testing.T) {
	fallback := "there"
	variables := []Variable{{Name: "a", Source: SourceServer, Kind: KindText, Fallback: &fallback}, {Name: "b", Source: SourceServer, Kind: KindText}}
	filler := NewFiller(variables, map[string]any{"a": "bad", "b": ".com"}, DefaultStyle)
	for _, test := range []struct{ content, format, want string }{
		{"{{a}} {{b}}", FormatText, "bad .com"}, {"{{a}}.com, {{a}}", FormatText, "there.com, there"}, {"{{a}}", FormatLine, "bad"},
		{"{{a}}\x01.com", FormatText, "there\x01.com"}, {"{{a}}\xff.com", FormatText, "bad\xff.com"}, {"<b>{{a}}</b>.com", FormatHTML, "<b>there</b>.com"},
	} {
		if got := filler.Fill(test.content, test.format); got != test.want {
			t.Errorf("%q: %q, want %q", test.content, got, test.want)
		}
	}
	if len(filler.Missing()) != 0 {
		t.Errorf("missing %v", filler.Missing())
	}
	if filler.Fill("{{a}}{{b}}", FormatText); !reflect.DeepEqual(filler.Missing(), []string{"b"}) {
		t.Errorf("missing %v", filler.Missing())
	}
}

// No value changes what the team's HTML is: its tags, its links and its character references stay the same.
func TestAValueStaysText(t *testing.T) {
	team := []string{"<", "</", "&", "&#", "&#x", "&per", "{{a}}", "{{b}}", "{{a}}", "{{b}}", "<p>", "</p>", "<img alt=", `<img alt="`, "<p title='", `"`, "'", ">", " ", "<!--", "<!--", "-->", "--", "-", "!", "<!", "<style>", "</style>",
		`<a href="https://shop.example">`, "x", ";", "=", "/", "<p ", "{{unknown}}", "\x01", "\u4e2d"}
	nasty := []string{"!--", "--", "-", "!", "--!", "a-", "-\u202e-", "a\u2066-", "-->", "style", "p", "/p", "#46;", "46;", "lt;", "iod;", "x2e;", `"`, "'", ">", "<", "&", "onload=q", "/", "="}
	names := []Variable{{Name: "a", Source: SourceServer, Kind: KindText}, {Name: "b", Source: SourceServer, Kind: KindText}}
	fallback := "q"
	for i := range names {
		names[i].Fallback = &fallback
	}
	shape := func(html string) string {
		texts, hrefs := ReadHTML(html)
		return fmt.Sprint(len(texts), hrefs, strings.Count(texts[len(texts)-1], "\n"))
	}
	random := rand.New(rand.NewSource(1))
	for i := 0; i < 30_000; i++ {
		var content strings.Builder
		for n := 2 + random.Intn(8); n > 0; n-- {
			content.WriteString(team[random.Intn(len(team))])
		}
		a, b := nasty[random.Intn(len(nasty))], nasty[random.Intn(len(nasty))]
		got := NewFiller(names, map[string]any{"a": a, "b": b}, DefaultStyle).Fill(content.String(), FormatHTML)
		plain := NewFiller(names, nil, DefaultStyle).Fill(content.String(), FormatHTML)
		if shape(got) != shape(plain) {
			t.Fatalf("%q with %q and %q became %q", content.String(), a, b, got)
		}
	}
}

func TestWhereATextStands(t *testing.T) {
	fallback := "x"
	variables := []Variable{{Name: "a"}, {Name: "c"}, {Name: "d"}}
	for i := range variables {
		variables[i].Source, variables[i].Kind, variables[i].Fallback = SourceServer, KindText, &fallback
	}
	for content, want := range map[string]string{
		`<!--{{a}}`: `<!--zq`, `<!--{{c}}>{{a}}`: `<!--x>zq`, `<!--{{c}}--><p>{{c}}</p>`: `<!--x--><p>x</p>`, `<p>{{c}}</p>`: `<p>b-</p>`, `<!--{{d}}-->`: `<!--Ada-Lu-->`, `<!--> {{a}}`: `<!--> zq`, `<IMG ALT='{{ a }}'>`: `<IMG ALT='zq'>`, `<img alt="1" alt="{{a}}">`: `<img alt="1" alt="zq">`,
		`</p title="{{a}}">`: `</p title="x">`, `<?{{a}}>`: `<?x>`, `</ {{a}}>`: `</ x>`, `< {{a}}>`: `< zq>`, `<style>{{a}}`: `<style>x`, `<style></style>{{a}}`: `<style></style>zq`,
		`<img data-alt="{{a}}">`: `<img data-alt="x">`, `<b title="a" {{a}}="b">`: `<b title="a" x="b">`, "\x01{{a}}\x01": "\x01zq\x01",
	} {
		if got := NewFiller(variables, map[string]any{"a": "zq", "c": "b-", "d": "Ada-Lu"}, DefaultStyle).Fill(content, FormatHTML); got != want {
			t.Errorf("%q: %q", content, got)
		}
	}
}
