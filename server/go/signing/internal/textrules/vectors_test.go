// Runs the vector files of the text and address rules against this package, the way
// server/signing/test/vectors.test.ts runs them against the reference: data.json and fold.json, text.json,
// corpus.json and addresses.json, every section. Failures name the section and the case number, never the text
// of a case.

package textrules

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// vectorDir is where the vector files are, from this package's directory.
var vectorDir = filepath.Join("..", "..", "..", "..", "conformance", "vectors", "signing")

func readVectorBytes(t *testing.T, name string) []byte {
	t.Helper()
	content, err := os.ReadFile(filepath.Join(vectorDir, name))
	if err != nil {
		t.Fatalf("vector file %s can't be read: %v", name, err)
	}
	return content
}

// readVectors reads one vector file into value.
func readVectors(t *testing.T, name string, value any) {
	t.Helper()
	if err := json.Unmarshal(readVectorBytes(t, name), value); err != nil {
		t.Fatalf("vector file %s can't be decoded: %v", name, err)
	}
}

// same compares two values as JSON would show them, so that a nil list and an empty one are alike.
func same(t *testing.T, got, want any) bool {
	t.Helper()
	gotJSON, err := json.Marshal(got)
	if err != nil {
		t.Fatalf("can't encode a result: %v", err)
	}
	wantJSON, err := json.Marshal(want)
	if err != nil {
		t.Fatalf("can't encode an expected value: %v", err)
	}
	var gotValue, wantValue any
	_ = json.Unmarshal(gotJSON, &gotValue)
	_ = json.Unmarshal(wantJSON, &wantValue)
	if gotValue == nil {
		gotValue = []any{}
	}
	if wantValue == nil {
		wantValue = []any{}
	}
	return reflect.DeepEqual(gotValue, wantValue)
}

func TestEmbeddedTablesAreTheVectorFiles(t *testing.T) {
	if !bytes.Equal(dataJSON, readVectorBytes(t, "data.json")) {
		t.Error("the embedded data.json differs from conformance/vectors/signing/data.json: copy it again")
	}
	if !bytes.Equal(foldJSON, readVectorBytes(t, "fold.json")) {
		t.Error("the embedded fold.json differs from conformance/vectors/signing/fold.json: copy it again")
	}
}

func TestDataAndFoldVectors(t *testing.T) {
	var file struct {
		UnicodeVersion    string   `json:"unicode_version"`
		TableVersion      int      `json:"table_version"`
		ValueSecretWords  []string `json:"value_secret_words"`
		ValueRequestWords []string `json:"value_request_words"`
		ValueContactWords []string `json:"value_contact_words"`
		ValueLetters      []struct {
			Script string  `json:"script"`
			Marks  []Range `json:"marks"`
			Ranges []struct {
				From  rune     `json:"from"`
				To    rune     `json:"to"`
				Bases []string `json:"bases"`
			} `json:"ranges"`
		} `json:"value_letters"`
	}
	readVectors(t, "data.json", &file)
	var foldFile foldFile
	readVectors(t, "fold.json", &foldFile)
	if file.UnicodeVersion != UnicodeVersion || file.TableVersion != TableVersion {
		t.Error("data.json names other tables")
	}
	if foldFile.UnicodeVersion != UnicodeVersion || foldFile.TableVersion != TableVersion {
		t.Error("fold.json names other tables")
	}
	if len(foldFile.Map) != len(FoldMap) {
		t.Errorf("FoldMap has %d entries, fold.json %d", len(FoldMap), len(foldFile.Map))
	}
	for from, to := range foldFile.Map {
		expected := string(hexPoints(to))
		if string(FoldMap[mustHex(from)]) != expected {
			t.Errorf("FoldMap differs at U+%s", from)
		}
		// Folding a folded text changes nothing
		if Fold(expected) != expected {
			t.Errorf("folding what U+%s folds to changes it", from)
		}
	}
	for i, item := range foldFile.Samples {
		if Fold(item.Text) != item.Folded {
			t.Errorf("fold.json samples: case %d", i)
		}
	}
	if !same(t, ValueSecretWords(), file.ValueSecretWords) {
		t.Error("value_secret_words differ")
	}
	if !same(t, ValueRequestWords(), file.ValueRequestWords) {
		t.Error("value_request_words differ")
	}
	if !same(t, ValueContactWords(), file.ValueContactWords) {
		t.Error("value_contact_words differ")
	}
	// What a phone reads each letter of a value as
	if len(file.ValueLetters) != len(ValueScripts) {
		t.Fatalf("value_letters has %d scripts, ValueScripts %d", len(file.ValueLetters), len(ValueScripts))
	}
	checked := 0
	for index, script := range file.ValueLetters {
		own := ValueScripts[index]
		if own.Name != script.Script || !same(t, own.Marks, script.Marks) {
			t.Errorf("value_letters: script %d differs", index)
		}
		for i, item := range script.Ranges {
			if own.Ranges[i] != (Range{item.From, item.To}) {
				t.Errorf("value_letters: script %d range %d differs", index, i)
			}
			for point := item.From; point <= item.To; point++ {
				want := "."
				if item.Bases != nil {
					want = item.Bases[point-item.From]
				}
				if ValueLetterBase(point) != want {
					t.Errorf("value_letters: U+%04X reads as %q, data.json says %q", point, ValueLetterBase(point), want)
				}
				checked++
			}
		}
	}
	t.Logf("fold map %d entries, %d samples, %d value letters", len(foldFile.Map), len(foldFile.Samples), checked)
}

func TestTextVectors(t *testing.T) {
	var file struct {
		Fold []struct {
			Text   string `json:"text"`
			Folded string `json:"folded"`
		} `json:"fold"`
		SetApart []struct {
			Text   string `json:"text"`
			Apart  string `json:"apart"`
			Folded string `json:"folded"`
		} `json:"set_apart"`
		Directions []struct {
			Text      string `json:"text"`
			Direction string `json:"direction"`
		} `json:"directions"`
		DisplayOrders []struct {
			Text      string   `json:"text"`
			FromLeft  []string `json:"from_left"`
			FromRight []string `json:"from_right"`
		} `json:"display_orders"`
		SecretRequests []struct {
			Text  string   `json:"text"`
			Found []string `json:"found"`
		} `json:"secret_requests"`
		SecretRequestsTuned []struct {
			Name           string   `json:"name"`
			Text           string   `json:"text"`
			Languages      []string `json:"languages"`
			SecretWords    []string `json:"secret_words"`
			RequestWords   []string `json:"request_words"`
			AllowedPhrases []string `json:"allowed_phrases"`
			Found          []string `json:"found"`
		} `json:"secret_requests_tuned"`
		BlockedWords []struct {
			Text           string   `json:"text"`
			BlockedWords   []string `json:"blocked_words"`
			AllowedPhrases []string `json:"allowed_phrases"`
			Found          []string `json:"found"`
		} `json:"blocked_words"`
		ContactDetails []struct {
			Text    string           `json:"text"`
			Allow   []string         `json:"allow"`
			Domains []string         `json:"domains"`
			Found   []ContactFinding `json:"found"`
		} `json:"contact_details"`
		Placeholders []struct {
			Text  string   `json:"text"`
			Found []string `json:"found"`
		} `json:"placeholders"`
		JoinedPlaceholders []struct {
			Text   string   `json:"text"`
			Joined []string `json:"joined"`
		} `json:"joined_placeholders"`
		FilledIn []struct {
			Text      string            `json:"text"`
			Fallbacks map[string]string `json:"fallbacks"`
			Shown     string            `json:"shown"`
		} `json:"filled_in"`
	}
	readVectors(t, "text.json", &file)

	for i, item := range file.Fold {
		if Fold(item.Text) != item.Folded {
			t.Errorf("fold: case %d", i)
		}
	}
	for i, item := range file.SetApart {
		if CapitalsApart(item.Text) != item.Apart {
			t.Errorf("set_apart: case %d (apart)", i)
		}
		if FoldApart(item.Apart) != item.Folded {
			t.Errorf("set_apart: case %d (folded)", i)
		}
	}
	for i, item := range file.Directions {
		if string(TextDirectionOf(item.Text)) != item.Direction {
			t.Errorf("directions: case %d", i)
		}
	}
	for i, item := range file.DisplayOrders {
		orders := DisplayOrdersOf(item.Text)
		if !same(t, orders.FromLeft, item.FromLeft) || !same(t, orders.FromRight, item.FromRight) {
			t.Errorf("display_orders: case %d", i)
		}
	}
	var languages struct {
		RequestLanguages []string `json:"request_languages"`
	}
	readVectors(t, "data.json", &languages)
	everything := NewSecretRequestRules(languages.RequestLanguages, nil, nil)
	none := NewWordList(nil, nil)
	for i, item := range file.SecretRequests {
		if !same(t, SecretRequests(PrepareText(item.Text), everything, none), item.Found) {
			t.Errorf("secret_requests: case %d", i)
		}
	}
	for i, item := range file.SecretRequestsTuned {
		rules := NewSecretRequestRules(item.Languages, item.SecretWords, item.RequestWords)
		if !same(t, SecretRequests(PrepareText(item.Text), rules, NewWordList(nil, item.AllowedPhrases)), item.Found) {
			t.Errorf("secret_requests_tuned: case %d (%s)", i, item.Name)
		}
	}
	for i, item := range file.BlockedWords {
		if !same(t, BlockedWords(PrepareText(item.Text), NewWordList(item.BlockedWords, item.AllowedPhrases)), item.Found) {
			t.Errorf("blocked_words: case %d", i)
		}
	}
	for i, item := range file.ContactDetails {
		if !same(t, ContactDetails(PrepareText(item.Text), NewContactAllowances(item.Allow, item.Domains)), item.Found) {
			t.Errorf("contact_details: case %d", i)
		}
	}
	for i, item := range file.Placeholders {
		if !same(t, PlaceholdersIn(item.Text), item.Found) {
			t.Errorf("placeholders: case %d", i)
		}
	}
	for i, item := range file.JoinedPlaceholders {
		if !same(t, JoinedPlaceholders(Fold(item.Text)), item.Joined) {
			t.Errorf("joined_placeholders: case %d", i)
		}
	}
	for i, item := range file.FilledIn {
		if WithFallbacks(item.Text, item.Fallbacks) != item.Shown {
			t.Errorf("filled_in: case %d", i)
		}
	}
	t.Logf("fold %d, set_apart %d, directions %d, display_orders %d, secret_requests %d, secret_requests_tuned %d, blocked_words %d, contact_details %d, placeholders %d, joined_placeholders %d, filled_in %d",
		len(file.Fold), len(file.SetApart), len(file.Directions), len(file.DisplayOrders), len(file.SecretRequests), len(file.SecretRequestsTuned),
		len(file.BlockedWords), len(file.ContactDetails), len(file.Placeholders), len(file.JoinedPlaceholders), len(file.FilledIn))
}

func TestCorpusVectors(t *testing.T) {
	var file struct {
		Settings struct {
			Languages      []string `json:"languages"`
			SecretWords    []string `json:"secret_words"`
			RequestWords   []string `json:"request_words"`
			BlockedWords   []string `json:"blocked_words"`
			AllowedPhrases []string `json:"allowed_phrases"`
			ContactDetails []string `json:"contact_details"`
			Domains        []string `json:"domains"`
		} `json:"settings"`
		Texts []struct {
			Text               string           `json:"text"`
			Direction          string           `json:"direction"`
			SecretRequests     []string         `json:"secret_requests"`
			BlockedWords       []string         `json:"blocked_words"`
			ContactDetails     []ContactFinding `json:"contact_details"`
			JoinedPlaceholders []string         `json:"joined_placeholders"`
		} `json:"texts"`
		Values []struct {
			Name     string `json:"name"`
			Value    string `json:"value"`
			Accepted bool   `json:"accepted"`
		} `json:"values"`
		Edges []struct {
			Name         string   `json:"name"`
			Rule         string   `json:"rule"`
			Text         string   `json:"text"`
			BlockedWords []string `json:"blocked_words"`
			Found        any      `json:"found"`
		} `json:"edges"`
	}
	readVectors(t, "corpus.json", &file)
	settings := file.Settings
	requests := NewSecretRequestRules(settings.Languages, settings.SecretWords, settings.RequestWords)
	lists := NewWordList(settings.BlockedWords, settings.AllowedPhrases)
	allow := NewContactAllowances(settings.ContactDetails, settings.Domains)
	for i, item := range file.Texts {
		text := PrepareText(item.Text)
		if string(text.Direction) != item.Direction {
			t.Errorf("texts: case %d (direction)", i)
		}
		if !same(t, JoinedPlaceholders(Fold(item.Text)), item.JoinedPlaceholders) {
			t.Errorf("texts: case %d (joined placeholders)", i)
		}
		// A text that hides the order it is read in is refused, and no other rule looks at it
		if text.Direction == DirectionRefused {
			continue
		}
		if !same(t, SecretRequests(text, requests, lists), item.SecretRequests) {
			t.Errorf("texts: case %d (secret requests)", i)
		}
		if !same(t, BlockedWords(text, lists), item.BlockedWords) {
			t.Errorf("texts: case %d (blocked words)", i)
		}
		if !same(t, ContactDetails(text, allow), item.ContactDetails) {
			t.Errorf("texts: case %d (contact details)", i)
		}
	}
	for i, item := range file.Values {
		if AcceptPlaceholderValue(item.Name, item.Value) != item.Accepted {
			t.Errorf("values: case %d (%s)", i, item.Name)
		}
	}
	var languages struct {
		RequestLanguages []string `json:"request_languages"`
	}
	readVectors(t, "data.json", &languages)
	everything := NewSecretRequestRules(languages.RequestLanguages, nil, nil)
	none := NewWordList(nil, nil)
	nothing := NewContactAllowances(nil, nil)
	for i, item := range file.Edges {
		var got any
		switch item.Rule {
		case "secret_requests":
			got = SecretRequests(PrepareText(item.Text), everything, none)
		case "blocked_words":
			got = BlockedWords(PrepareText(item.Text), NewWordList(item.BlockedWords, nil))
		case "contact_details":
			got = ContactDetails(PrepareText(item.Text), nothing)
		default:
			t.Errorf("edges: case %d is of an unknown rule", i)
			continue
		}
		if !same(t, got, item.Found) {
			t.Errorf("edges: case %d (%s)", i, item.Name)
		}
	}
	t.Logf("texts %d, values %d, edges %d", len(file.Texts), len(file.Values), len(file.Edges))
}

func TestAddressVectors(t *testing.T) {
	var file struct {
		Web []struct {
			Address string          `json:"address"`
			Read    json.RawMessage `json:"read"`
			Problem string          `json:"problem"`
		} `json:"web"`
		AppPaths []struct {
			Path    string          `json:"path"`
			Read    json.RawMessage `json:"read"`
			Problem string          `json:"problem"`
		} `json:"app_paths"`
		AppLinks []struct {
			Link    string          `json:"link"`
			Scheme  *string         `json:"scheme"`
			Read    json.RawMessage `json:"read"`
			Problem string          `json:"problem"`
		} `json:"app_links"`
		DomainPatterns []string `json:"domain_patterns"`
		Domains        []struct {
			Host    string `json:"host"`
			Allowed bool   `json:"allowed"`
		} `json:"domains"`
		InvalidDomainPatterns []string `json:"invalid_domain_patterns"`
		PathPatterns          []string `json:"path_patterns"`
		PathMatches           []struct {
			Path       string    `json:"path"`
			Parameters *[]string `json:"parameters"`
		} `json:"path_matches"`
		InvalidPathPatterns []string `json:"invalid_path_patterns"`
		ActionPatterns      []struct {
			Pattern string          `json:"pattern"`
			Read    json.RawMessage `json:"read"`
		} `json:"action_patterns"`
		ServiceAddresses []struct {
			Address string          `json:"address"`
			Read    json.RawMessage `json:"read"`
		} `json:"service_addresses"`
		SharedSuffixes []struct {
			Host   string `json:"host"`
			Shared bool   `json:"shared"`
		} `json:"shared_suffixes"`
		ClikgateLinkHosts []struct {
			Host             string `json:"host"`
			ClikgateLinkHost bool   `json:"clikgate_link_host"`
		} `json:"clikgate_link_hosts"`
	}
	readVectors(t, "addresses.json", &file)

	// sameRead compares what was read with the vector: its `read` value, or its `problem`
	sameRead := func(ok bool, value any, problem AddressProblem, read json.RawMessage, wantProblem string) bool {
		hasRead := len(read) > 0 && string(read) != "null"
		if ok != hasRead {
			return false
		}
		if !ok {
			return string(problem) == wantProblem
		}
		var want any
		_ = json.Unmarshal(read, &want)
		return same(t, value, want)
	}
	for i, item := range file.Web {
		read := ReadWebAddress(item.Address)
		if !sameRead(read.OK, read.Value, read.Problem, item.Read, item.Problem) {
			t.Errorf("web: case %d", i)
		}
	}
	for i, item := range file.AppPaths {
		read := ReadAppPath(item.Path)
		if !sameRead(read.OK, read.Value, read.Problem, item.Read, item.Problem) {
			t.Errorf("app_paths: case %d", i)
		}
	}
	for i, item := range file.AppLinks {
		scheme, ok := SchemeOf(item.Link)
		if ok != (item.Scheme != nil) || (ok && scheme != *item.Scheme) {
			t.Errorf("app_links: case %d (scheme)", i)
		}
		read := ReadAppLink(item.Link)
		if !sameRead(read.OK, read.Value, read.Problem, item.Read, item.Problem) {
			t.Errorf("app_links: case %d", i)
		}
	}
	var domains []DomainPattern
	for i, item := range file.DomainPatterns {
		pattern, ok := ReadDomainPattern(item)
		if !ok {
			t.Errorf("domain_patterns: case %d can't be read", i)
		}
		domains = append(domains, pattern)
	}
	for i, item := range file.Domains {
		if DomainAllowed(item.Host, domains) != item.Allowed {
			t.Errorf("domains: case %d", i)
		}
	}
	for i, item := range file.InvalidDomainPatterns {
		if _, ok := ReadDomainPattern(item); ok {
			t.Errorf("invalid_domain_patterns: case %d was read", i)
		}
	}
	var patterns []PathPattern
	for i, item := range file.PathPatterns {
		pattern, ok := ReadPathPattern(item)
		if !ok {
			t.Errorf("path_patterns: case %d can't be read", i)
		}
		patterns = append(patterns, pattern)
	}
	for i, item := range file.PathMatches {
		read := ReadAppPath(item.Path)
		if !read.OK {
			t.Errorf("path_matches: case %d is no app path", i)
			continue
		}
		names, ok := PathParameters(read.Value.Segments, patterns)
		if ok != (item.Parameters != nil) || (ok && !same(t, names, *item.Parameters)) {
			t.Errorf("path_matches: case %d", i)
		}
	}
	for i, item := range file.InvalidPathPatterns {
		if _, ok := ReadPathPattern(item); ok {
			t.Errorf("invalid_path_patterns: case %d was read", i)
		}
	}
	for i, item := range file.ActionPatterns {
		pattern, ok := ReadActionPattern(item.Pattern)
		var got any
		if ok {
			got = pattern
		}
		var want any
		_ = json.Unmarshal(item.Read, &want)
		if (got == nil) != (want == nil) || (got != nil && !same(t, got, want)) {
			t.Errorf("action_patterns: case %d", i)
		}
	}
	for i, item := range file.ServiceAddresses {
		read := ReadServiceAddress(item.Address)
		var got any
		if read.OK {
			got = map[string]any{"host": read.Value.Host, "port": read.Value.Port, "path": read.Value.Path}
		}
		var want any
		_ = json.Unmarshal(item.Read, &want)
		if (got == nil) != (want == nil) || (got != nil && !same(t, got, want)) {
			t.Errorf("service_addresses: case %d", i)
		}
	}
	for i, item := range file.SharedSuffixes {
		if IsSharedSuffix(item.Host) != item.Shared {
			t.Errorf("shared_suffixes: case %d", i)
		}
	}
	for i, item := range file.ClikgateLinkHosts {
		if IsClikgateLinkHost(item.Host) != item.ClikgateLinkHost {
			t.Errorf("clikgate_link_hosts: case %d", i)
		}
	}
	t.Logf("web %d, app_paths %d, app_links %d, domain_patterns %d, domains %d, invalid_domain_patterns %d, path_patterns %d, path_matches %d, invalid_path_patterns %d, action_patterns %d, service_addresses %d, shared_suffixes %d, clikgate_link_hosts %d",
		len(file.Web), len(file.AppPaths), len(file.AppLinks), len(file.DomainPatterns), len(file.Domains), len(file.InvalidDomainPatterns),
		len(file.PathPatterns), len(file.PathMatches), len(file.InvalidPathPatterns), len(file.ActionPatterns), len(file.ServiceAddresses),
		len(file.SharedSuffixes), len(file.ClikgateLinkHosts))
}
