package clikgate

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"testing"

	"github.com/clikgate/clikgate-go/internal/sendmsg"
)

// wireJSON is a value as JSON read back with plain numbers, for comparing with the vectors.
func wireJSON(t *testing.T, value any) any {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// richWire is message.push.rich in its wire form (SPEC 42.1).
func richWire(r *RichPush) any {
	if r == nil {
		return nil
	}
	var variant, expires any
	if r.Variant != "" {
		variant = r.Variant
	}
	if r.ExpiresAt > 0 {
		expires = r.ExpiresAt
	}
	return map[string]any{"design_id": r.DesignID, "version": r.Version, "variant": variant, "group": r.Group, "template": r.Template,
		"android_data": r.AndroidData, "values": r.Values, "expires_at": expires}
}

func helperWire(p *RichPushPayload) any {
	if p == nil {
		return nil
	}
	var expires any
	if p.ExpiresAt > 0 {
		expires = p.ExpiresAt
	}
	return map[string]any{"data": p.Data, "data_only": p.DataOnly, "apns": map[string]any{"aps": p.APNsAps, "cg": p.APNsCG}, "collapse_id": p.CollapseID, "expires_at": expires}
}

func TestRichPushVectors(t *testing.T) {
	raw, err := os.ReadFile("../conformance/vectors/rich-push-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []struct {
			ID      string          `json:"id"`
			Request json.RawMessage `json:"request"`
			Values  json.RawMessage `json:"values"`
			Rich    any             `json:"rich"`
			Helper  any             `json:"helper"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 30 {
		t.Fatalf("only %d cases", len(file.Cases))
	}
	for _, c := range file.Cases {
		request := sendmsg.ReadRequest(c.Request)
		if request == nil {
			t.Errorf("%s: the request can't be read", c.ID)
			continue
		}
		decoder := json.NewDecoder(bytes.NewReader(c.Values))
		decoder.UseNumber()
		var values map[string]any
		if err := decoder.Decode(&values); err != nil {
			t.Fatal(err)
		}
		filler := sendmsg.NewFiller(request.Variables, values, request.Style)
		message := newMessage(request, filler)
		if missing := filler.Missing(); len(missing) > 0 {
			t.Errorf("%s: missing %v", c.ID, missing)
		}
		if got := wireJSON(t, richWire(message.Push.Rich)); !reflect.DeepEqual(got, c.Rich) {
			t.Errorf("%s: rich\n got %v\nwant %v", c.ID, got, c.Rich)
		}
		if got := wireJSON(t, helperWire(RichPushData(message))); !reflect.DeepEqual(got, c.Helper) {
			t.Errorf("%s: helper\n got %v\nwant %v", c.ID, got, c.Helper)
		}
	}
}

func TestRichPushIsNeverShown(t *testing.T) {
	rich := &RichPush{DesignID: "iam_1", Values: map[string]any{"reward_amount": "secret amount"}}
	message := &Message{ID: "srq_1", Channel: ChannelPush, Push: &PushContent{Title: "Hi", Rich: rich}}
	for _, shown := range []string{fmt.Sprint(rich), fmt.Sprintf("%#v", rich), fmt.Sprintf("%+v", *rich), fmt.Sprint(message.Push), string(must(json.Marshal(rich)))} {
		if bytes.Contains([]byte(shown), []byte("secret")) {
			t.Errorf("shown: %s", shown)
		}
	}
	if RichPushData(&Message{ID: "srq_1", Push: &PushContent{Title: "Hi"}}) != nil || RichPushData(&Message{ID: "srq_1"}) != nil || RichPushData(nil) != nil {
		t.Error("a plain push has no rich data")
	}
}

func must(data []byte, err error) []byte {
	if err != nil {
		panic(err)
	}
	return data
}
