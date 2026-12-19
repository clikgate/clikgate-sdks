package textrules

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestReasonSentences(t *testing.T) {
	language := "yo"
	document := 0
	path := "/translations/yo/body"
	where := Where{Document: &document, Path: &path, Language: &language}
	cases := []struct {
		name   string
		reason Reason
		want   string
	}{
		{"invalid request", Reasons.InvalidRequest(), `{"code":"invalid_request","message":"Clikgate sent a signing request the signing service can't read"}`},
		{"no key", Reasons.NoKeyForMode("live"), `{"code":"no_key_for_mode","message":"Your signing service has no live key","value":"live"}`},
		{"window", Reasons.WindowTooLong(Where{}, 30), `{"code":"window_too_long","message":"Your signing service signs a message for at most 30 days at a time. Clikgate asks again before they are over","value":"30"}`},
		{"blocked word", Reasons.BlockedWord(where, "jackpot"), `{"code":"blocked_word","message":"The Yoruba text has a blocked word: \"jackpot\"","document":0,"path":"/translations/yo/body","language":"yo","value":"jackpot"}`},
		{"contact", Reasons.ContactDetails(Where{}, ContactUSSDCode, "*737#"), `{"code":"contact_details","message":"The text has a dial code: *737#","value":"*737#","kind":"ussd_code"}`},
		{"not https", Reasons.InvalidWebAddress(Where{}, "http://a.com", ProblemNotHTTPS), `{"code":"invalid_address","message":"Only https web addresses can be used: http://a.com","value":"http://a.com"}`},
		{"scheme", Reasons.SchemeNotAllowed(Where{}, "tel"), `{"code":"scheme_not_allowed","message":"Only your own app's links can be used: tel://","value":"tel"}`},
		{"as shown", Reasons.AsShown(Reasons.TextDirection(Where{})), `{"code":"text_direction","message":"The text has hidden marks that change the order it is read in (with a fallback text filled in)"}`},
	}
	for _, item := range cases {
		var out strings.Builder
		encoder := json.NewEncoder(&out)
		encoder.SetEscapeHTML(false)
		if err := encoder.Encode(item.reason); err != nil {
			t.Fatalf("%s: can't encode", item.name)
		}
		if strings.TrimSuffix(out.String(), "\n") != item.want {
			t.Errorf("%s: the reason differs from the reference's", item.name)
		}
	}
}

func TestReasonValueIsCutInCodePoints(t *testing.T) {
	long := strings.Repeat("é", MaxReasonValue+5)
	reason := Reasons.BlockedWord(Where{}, long)
	if reason.Value == nil || codePointLength(*reason.Value) != MaxReasonValue+1 || !strings.HasSuffix(*reason.Value, "…") {
		t.Error("a long value is not cut to MaxReasonValue code points and an ellipsis")
	}
	exact := strings.Repeat("a", MaxReasonValue)
	if value := Reasons.BlockedWord(Where{}, exact).Value; value == nil || *value != exact {
		t.Error("a value of exactly MaxReasonValue code points is cut")
	}
}

func TestLanguageName(t *testing.T) {
	cases := map[string]string{"en": "English", "YO": "Yoruba", "fr-CA": "French", "de": "de", "constructor": "constructor", "": ""}
	for code, want := range cases {
		if got := LanguageName(code); got != want {
			t.Errorf("LanguageName(%q) = %q, want %q", code, got, want)
		}
	}
}

func TestByteHelpers(t *testing.T) {
	if asciiLower("PÍN Ab") != "pÍn ab" {
		t.Error("asciiLower changes more than A to Z")
	}
	if trimSpaces(" \t x  \t") != " x " {
		t.Error("trimSpaces removes more than spaces and tabs")
	}
	if codePointLength("a😀é") != 3 {
		t.Error("codePointLength doesn't count code points")
	}
}
