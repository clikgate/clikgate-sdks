package secret

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestTextNeverShowsItself(t *testing.T) {
	const text = "cgsk_live_neverprintedneverprinted"
	set, empty := New(text), New("")
	if Reveal(set) != text || Reveal(empty) != "" || Reveal(Text{}) != "" {
		t.Fatal("Reveal doesn't give the text back")
	}
	if !set.IsSet() || empty.IsSet() {
		t.Fatal("IsSet is wrong")
	}
	type holder struct{ key Text } // a field that isn't exported: fmt can't call Text's methods
	for _, verb := range []string{"%s", "%q", "%v", "%+v", "%#v", "%x", "%d"} {
		for _, value := range []any{set, &set, holder{key: set}, &holder{key: set}} {
			if strings.Contains(fmt.Sprintf(verb, value), "neverprinted") {
				t.Errorf("%s shows the text", verb)
			}
		}
	}
	data, _ := json.Marshal(map[string]Text{"k": set, "e": empty})
	if string(data) != `{"e":"","k":"[set]"}` || set.String() != "Secret(set)" || empty.String() != "Secret(not set)" {
		t.Errorf("JSON or String is wrong")
	}
}
