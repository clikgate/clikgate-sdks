package transport

// Port of the review page's tests in server/signing/test/approval.test.ts: approval links decided on the page, who
// is signed in, keys of the wrong mode, everything that would be signed shown (and no approval for what couldn't
// be), the layout block by block, what each button opens, the methods, and the links the page refuses.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

var (
	image        = []byte("fake image bytes")
	checksum     = sigcore.HexEncode(sigcore.SHA256(image))
	otherImage   = []byte("another picture, with other words in it")
	otherSum     = sigcore.HexEncode(sigcore.SHA256(otherImage))
	imageHost    = "assets.clikgate.example"
	slackAddress = "https://hooks.slack.example/T1/B1/x"
)

// pageDocument is the reference's document(): a dialog with an image and a button, with changes.
func pageDocument(t *testing.T, title string, change map[string]any, messageChange map[string]any) string {
	t.Helper()
	message := map[string]any{
		"schema_version": 1,
		"format":         "dialog",
		"content": map[string]any{"schema_version": 1, "root": map[string]any{"id": "r", "type": "container", "children": []any{
			map[string]any{"id": "i", "type": "image", "asset_id": "ias_1", "alt": "alt"},
			map[string]any{"id": "b", "type": "button", "text": "cta", "action": map[string]any{"type": "deep_link", "path": "/wallet/fund"}},
		}}},
		"translations": map[string]any{"en": map[string]any{"title": title, "cta": "Add money", "alt": "A wallet"}},
		"assets":       map[string]any{"ias_1": map[string]any{"width": 10, "height": 10, "variants": map[string]any{"1x": map[string]any{"sha256": checksum, "bytes": len(image), "content_type": "image/png"}}}},
		"links":        map[string]any{},
	}
	for name, value := range messageChange {
		message[name] = value
	}
	document := map[string]any{
		"v": 1, "type": "inapp_message", "org": testOrg, "mode": "live",
		"apps":       []any{map[string]any{"id": "app_1", "platform": "ios", "identifier": "com.payease.app"}},
		"message_id": "iam_1", "version": 3, "variant": nil, "preview": false, "not_before": nil, "not_after": testNow + 86400,
	}
	for name, value := range change {
		document[name] = value
	}
	document["message"] = message
	text, err := sigcore.Canonicalize(document)
	if err != nil {
		t.Fatal("the document can't be written")
	}
	return text
}

// pageRequest is the reference's request(): a request as Clikgate sends it, read as the signer reads JSON.
func pageRequest(t *testing.T, documents []string, change map[string]any) any {
	t.Helper()
	request := map[string]any{
		"protocol": 1, "id": "sgr_1", "purpose": "publish", "organization_id": testOrg, "mode": "live", "created_at": testNow, "expires_at": testNow + 900,
		"publisher": map[string]any{"type": "user", "email": "ada@payease.com", "role": "marketing"}, "approver": nil, "documents": documents,
		"info": map[string]any{"message_name": "Black <Friday>", "asset_urls": map[string]any{checksum: "https://" + imageHost + "/a.png", otherSum: "https://" + imageHost + "/b.png"}},
	}
	for name, value := range change {
		request[name] = value
	}
	data, err := json.Marshal(request)
	if err != nil {
		t.Fatal("the request can't be written")
	}
	return readJSON(t, string(data))
}

type post struct {
	url  string
	body string
}

// linkSetup is a signer in approval mode with links, a chat webhook and an image host, and a fake network.
type linkSetup struct {
	signer  *engine.Signer
	mu      sync.Mutex
	posts   []post
	fetched []string
	maxes   []int64
	fetch   engine.Fetcher
	// extra are more pictures the fake network serves, by the end of their address
	extra map[string][]byte
}

func newLinkSetup(t *testing.T, links map[string]any, keys func(*engine.Options)) *linkSetup {
	t.Helper()
	setup := &linkSetup{}
	setup.fetch = engine.FetcherFunc(func(_ context.Context, request engine.FetchRequest) (engine.FetchResponse, error) {
		setup.mu.Lock()
		defer setup.mu.Unlock()
		if request.Method == "GET" {
			setup.fetched = append(setup.fetched, request.URL)
			setup.maxes = append(setup.maxes, request.MaxBytes)
			for end, data := range setup.extra {
				if strings.HasSuffix(request.URL, end) {
					return engine.FetchResponse{Status: 200, Body: data}, nil
				}
			}
			switch {
			case strings.HasSuffix(request.URL, "/a.png"):
				return engine.FetchResponse{Status: 200, Body: image}, nil
			case strings.HasSuffix(request.URL, "/b.png"):
				return engine.FetchResponse{Status: 200, Body: otherImage}, nil
			}
			return engine.FetchResponse{}, errors.New("not found")
		}
		setup.posts = append(setup.posts, post{url: request.URL, body: string(request.Body)})
		return engine.FetchResponse{Status: 200, Body: []byte("ok")}, nil
	})
	settings := map[string]any{"base_url": "https://admin.payease.example/clikgate/approvals", "slack_webhook_env": "SLACK_HOOK", "image_hosts": []any{imageHost}}
	for name, value := range links {
		settings[name] = value
	}
	data, _ := json.Marshal(map[string]any{"mode": "approval", "approval": map[string]any{"links": settings}})
	options := engine.Options{
		Key:           []engine.KeyInput{engine.KeyText(key(t, "ed25519 live key 1").secretText)},
		RulesSettings: readJSON(t, string(data)).(map[string]any),
		Env: func(name string) (string, bool) {
			if name == "SLACK_HOOK" {
				return slackAddress, true
			}
			return "", false
		},
		Fetch: setup.fetch,
		Now:   fixedNow,
	}
	if keys != nil {
		keys(&options)
	}
	setup.signer = newSigner(t, options)
	return setup
}

// stored is what the stand-in for Clikgate holds for sgr_1, and the decisions handed in.
type stored struct {
	mu      sync.Mutex
	request any
	handed  []string
	refuse  bool
}

func (s *stored) api() API {
	return &fakeAPI{
		mode: sigcore.ModeLive,
		getRequest: func(string) (any, error) {
			s.mu.Lock()
			defer s.mu.Unlock()
			return s.request, nil
		},
		submitApproval: func(_ string, token string) error {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.refuse {
				return errors.New("unreachable")
			}
			s.handed = append(s.handed, token)
			return nil
		},
	}
}

func tokenOf(t *testing.T, link string) string {
	t.Helper()
	token, err := url.QueryUnescape(link[strings.Index(link, "token=")+6:])
	if err != nil {
		t.Fatal("the link doesn't read")
	}
	return token
}

func form(fields map[string]string) []byte {
	values := url.Values{}
	for name, value := range fields {
		values.Set(name, value)
	}
	return []byte(values.Encode())
}

func getPage(signer *engine.Signer, api API, token string) RouteResponse {
	return ApprovalPage(context.Background(), signer, api, PageRequest{Method: "GET", URL: "/approvals?token=" + url.QueryEscape(token)})
}

func postPage(signer *engine.Signer, api API, token, decision string) RouteResponse {
	return ApprovalPage(context.Background(), signer, api, PageRequest{Method: "POST", URL: "/approvals", Body: form(map[string]string{"token": token, "decision": decision, "approver": "x"})})
}

func linkToken(t *testing.T, by sigcore.SigningKey, payload map[string]any) string {
	t.Helper()
	full := map[string]any{"v": 1, "type": "approval_link", "request_id": "sgr_1", "mode": "live", "expires_at": testNow + 3600}
	for name, value := range payload {
		if value == nil {
			delete(full, name)
		} else {
			full[name] = value
		}
	}
	token, err := engine.MakeToken(context.Background(), by, full)
	if err != nil {
		t.Fatal("the token can't be made")
	}
	return token
}

func handle(t *testing.T, signer *engine.Signer, request any) *engine.Response {
	t.Helper()
	response, err := signer.Handle(context.Background(), request, engine.HandleOptions{})
	if err != nil {
		t.Fatal("the request could not be decided")
	}
	return response
}

func contains2(body []byte, parts ...string) bool {
	for _, part := range parts {
		if !strings.Contains(string(body), part) {
			return false
		}
	}
	return true
}

func TestApprovalLinksAreDecidedOnTheReviewPage(t *testing.T) {
	setup := newLinkSetup(t, nil, nil)
	signer := setup.signer
	text := pageDocument(t, "Fund your <b>wallet</b> & win", nil, nil)
	first := handle(t, signer, pageRequest(t, []string{text}, nil))
	if first.Status != engine.StatusHeld || len(setup.posts) != 1 || setup.posts[0].url != slackAddress {
		t.Fatal("the link was not sent to the chat webhook")
	}
	var slack struct{ Text string }
	_ = json.Unmarshal([]byte(setup.posts[0].body), &slack)
	link := regexp.MustCompile(`https://admin\.payease\.example/clikgate/approvals\?token=\S+`).FindString(slack.Text)
	if link == "" {
		t.Fatal("the chat message has no link")
	}

	// The review page, served by the organisation's own server
	held := &stored{request: pageRequest(t, []string{text}, nil)}
	path := strings.TrimPrefix(link, "https://admin.payease.example")
	shown := ApprovalPage(context.Background(), signer, held.api(), PageRequest{Method: "GET", URL: path})
	if shown.Status != 200 || !strings.Contains(shown.Header["Content-Security-Policy"], "default-src 'none'") || shown.Header["Referrer-Policy"] != "no-referrer" || shown.Header["Cache-Control"] != "no-store" {
		t.Fatalf("the page is not served as it must be (%d)", shown.Status)
	}
	// Everything from the request is shown as text, never as markup
	if !contains2(shown.Body, "Fund your &lt;b&gt;wallet&lt;/b&gt; &amp; win", "Black &lt;Friday&gt;", "Opens the app page /wallet/fund") || strings.Contains(string(shown.Body), "<b>wallet</b>") {
		t.Errorf("the page doesn't show the request as text")
	}
	// What the document itself says: which message, which version, which mode, where and until when
	if !contains2(shown.Body, "<code>iam_1</code>", "<th>Version</th><td>3</td>", "<th>Mode</th><td>live</td>", "com.payease.app (ios)", "<th>format</th>") {
		t.Errorf("the page doesn't show what the document says")
	}
	if !contains2(shown.Body, "data:image/png;base64,"+base64.StdEncoding.EncodeToString(image), "Approve and sign") {
		t.Errorf("the image is not shown once its checksum is verified")
	}
	if len(setup.fetched) == 0 || setup.fetched[0] != "https://"+imageHost+"/a.png" || setup.maxes[0] != 1_048_576 {
		t.Errorf("the picture was not fetched with its bound")
	}
	if len(held.handed) != 0 {
		t.Errorf("opening the link decided something")
	}

	token := tokenOf(t, path)
	decided := ApprovalPage(context.Background(), signer, held.api(), PageRequest{Method: "POST", URL: "/clikgate/approvals", Body: form(map[string]string{"token": token, "decision": "approved", "approver": "Ngozi\u0000<admin>"})})
	if decided.Status != 200 || len(held.handed) != 1 {
		t.Fatal("the decision was not handed in")
	}
	decision := engine.ReadToken(held.handed[0], signer.PublicKeys())
	if decision["type"] != "approval" || decision["decision"] != "approved" || decision["request_id"] != "sgr_1" || decision["mode"] != "live" || decision["documents_sha256"] != sigcore.DocumentsDigest([]string{text}) || decision["approver"] != "Ngozi <admin>" {
		t.Errorf("the decision token is wrong")
	}
	// Clikgate offers the request again with the decision: now it is signed
	if handle(t, signer, pageRequest(t, []string{text}, map[string]any{"approvals": held.handed, "signer_state": first.SignerState})).Status != engine.StatusSigned {
		t.Errorf("the approved request was not signed")
	}
	// The same decision does not approve other content
	if handle(t, signer, pageRequest(t, []string{pageDocument(t, "Enjoy 50% off", nil, nil)}, map[string]any{"approvals": held.handed})).Status != engine.StatusHeld {
		t.Errorf("a decision approved other content")
	}
	// And if what Clikgate holds has changed, the page says so and records nothing
	held.request = pageRequest(t, []string{pageDocument(t, "Enjoy 50% off", nil, nil)}, nil)
	if postPage(signer, held.api(), token, "approved").Status != 409 || len(held.handed) != 1 {
		t.Errorf("a changed message was approved")
	}
}

func TestBehindASignInTheDecisionCarriesWhoIsSignedIn(t *testing.T) {
	setup := newLinkSetup(t, nil, nil)
	text := pageDocument(t, "Hello", nil, nil)
	token := linkToken(t, key(t, "ed25519 live key 1").signing, map[string]any{"documents_sha256": sigcore.DocumentsDigest([]string{text})})
	held := &stored{request: pageRequest(t, []string{text}, nil)}
	shown := ApprovalPage(context.Background(), setup.signer, held.api(), PageRequest{Method: "GET", URL: "/approvals?token=" + url.QueryEscape(token), Approver: "ngozi@payease.com <admin>"})
	if shown.Status != 200 || !contains2(shown.Body, "Deciding as ngozi@payease.com &lt;admin&gt;.") || strings.Contains(string(shown.Body), `name="approver"`) {
		t.Errorf("the page asks for a name behind a sign-in")
	}
	// A name typed into the form doesn't replace the one from the sign-in
	decided := ApprovalPage(context.Background(), setup.signer, held.api(), PageRequest{Method: "POST", URL: "/approvals", Body: form(map[string]string{"token": token, "decision": "refused", "approver": "someone else"}), Approver: "ngozi@payease.com <admin>"})
	if decided.Status != 200 || engine.ReadToken(held.handed[0], setup.signer.PublicKeys())["approver"] != "ngozi@payease.com <admin>" {
		t.Errorf("the decision doesn't carry who is signed in")
	}
}

func TestALinkMadeWithTheTestKeyNeverOpensALiveMessage(t *testing.T) {
	setup := newLinkSetup(t, nil, func(o *engine.Options) {
		o.TestKey = []engine.KeyInput{engine.KeyText(key(t, "ed25519 test key 1").secretText)}
	})
	signer := setup.signer
	text := pageDocument(t, "Hello", nil, nil)
	digest := sigcore.DocumentsDigest([]string{text})
	held := &stored{request: pageRequest(t, []string{text}, nil)}
	live, test := key(t, "ed25519 live key 1").signing, key(t, "ed25519 test key 1").signing
	open := func(token string) int { return getPage(signer, held.api(), token).Status }
	approve := func(token string) int { return postPage(signer, held.api(), token, "approved").Status }
	if open(linkToken(t, live, map[string]any{"documents_sha256": digest})) != 200 {
		t.Errorf("the live key's own link doesn't open")
	}
	// The test key is loaded here and is this signer's own key, but it signs Test messages only
	byTestKey := linkToken(t, test, map[string]any{"documents_sha256": digest})
	if open(byTestKey) != 403 || approve(byTestKey) != 403 {
		t.Errorf("a link made with the test key opened a Live message")
	}
	// A link the test key made for "test" can't be used on a Live request either
	forTest := linkToken(t, test, map[string]any{"documents_sha256": digest, "mode": "test"})
	if open(forTest) != 409 || approve(forTest) != 409 {
		t.Errorf("a Test link was used on a Live request")
	}
	// And a link without a mode is no link
	if open(linkToken(t, live, map[string]any{"documents_sha256": digest, "mode": nil})) != 403 {
		t.Errorf("a link without a mode opened")
	}
	if len(held.handed) != 0 {
		t.Errorf("something was decided")
	}
	// A decision signed with the test key is no decision on a Live request
	forged, _ := engine.DecisionToken(context.Background(), test, "sgr_1", sigcore.ModeLive, digest, engine.DecisionApproved, "dev", testNow)
	if handle(t, signer, pageRequest(t, []string{text}, map[string]any{"approvals": []string{forged}})).Status != engine.StatusHeld {
		t.Errorf("a decision made with the test key counted")
	}
}

func TestTheReviewPageShowsEverythingAndNoApprovalForWhatItCouldNotShow(t *testing.T) {
	setup := newLinkSetup(t, nil, nil)
	signer := setup.signer
	// One image with three sizes: two show one picture, the third another. A text that is only a placeholder,
	// with its fallback. An image that differs by language. A text of the app's own
	text := pageDocument(t, "{campaign_name}", nil, map[string]any{
		"content": map[string]any{"schema_version": 1, "root": map[string]any{"id": "r", "type": "container", "children": []any{
			map[string]any{"id": "i", "type": "image", "asset_id": "ias_1", "alt": "alt"},
			map[string]any{"id": "t", "type": "text", "text": "title", "translation_key": "promo.title"},
		}}},
		"assets": map[string]any{"ias_1": map[string]any{"width": 10, "height": 10, "variants": map[string]any{
			"1x": map[string]any{"sha256": checksum, "bytes": len(image), "content_type": "image/png"},
			"2x": map[string]any{"sha256": checksum, "bytes": len(image), "content_type": "image/png"},
			"9x": map[string]any{"sha256": otherSum, "bytes": len(otherImage), "content_type": "image/png"},
		}}},
		"placeholder_fallbacks": map[string]any{"campaign_name": map[string]any{"en": "Your account is at risk. Our agent will phone you shortly"}},
		"image_overrides":       map[string]any{"fr": map[string]any{"i": "ias_1"}},
		"trigger":               map[string]any{"type": "screen", "screen": "home"},
	})
	review, err := engine.ReviewURL(context.Background(), key(t, "ed25519 live key 1").signing, "sgr_1", sigcore.ModeLive, sigcore.DocumentsDigest([]string{text}), testNow, "https://x.example/a")
	if err != nil {
		t.Fatal("the link can't be made")
	}
	token := tokenOf(t, review)
	held := &stored{request: pageRequest(t, []string{text}, nil)}
	shown := getPage(signer, held.api(), token)
	if shown.Status != 200 {
		t.Fatalf("the page answered %d", shown.Status)
	}
	// Both pictures, each once, with the sizes that show it
	if !contains2(shown.Body, "data:image/png;base64,"+base64.StdEncoding.EncodeToString(image), "data:image/png;base64,"+base64.StdEncoding.EncodeToString(otherImage), "Sizes: 1x, 2x", "Sizes: 9x") {
		t.Errorf("the pictures are not shown with their sizes")
	}
	if strings.Join(setup.fetched, " ") != "https://"+imageHost+"/a.png https://"+imageHost+"/b.png" {
		t.Errorf("each picture was not fetched once")
	}
	// The fallback text, the image per language, the app's own text, and the rest of what is signed
	if !contains2(shown.Body, "Your account is at risk. Our agent will phone you shortly", "Images that differ by language", "<code>promo.title</code>", "<th>trigger</th>", "The exact text that would be signed", "Approve and sign") {
		t.Errorf("the page doesn't show everything that would be signed")
	}

	// When a picture can't be shown, the page says so and offers no approval; the form's own POST can't approve either
	cases := []struct {
		name    string
		urls    map[string]any
		message string
	}{
		{"no address", map[string]any{checksum: "https://" + imageHost + "/a.png"}, `Clikgate gave no address for this picture`},
		{"another host", map[string]any{checksum: "https://" + imageHost + "/a.png", otherSum: "https://evil.example/b.png"}, `not on a host listed under approval\.links\.image_hosts.*evil\.example`},
		{"an address inside the network", map[string]any{checksum: "https://" + imageHost + "/a.png", otherSum: "https://10.0.0.5/b.png"}, `not on a host listed`},
		{"another picture", map[string]any{checksum: "https://" + imageHost + "/b.png", otherSum: "https://" + imageHost + "/b.png"}, `does not match the checksum that would be signed`},
		{"cannot be fetched", map[string]any{checksum: "https://" + imageHost + "/a.png", otherSum: "https://" + imageHost + "/missing.png"}, `couldn&#39;t be fetched`},
	}
	for _, c := range cases {
		held.request = pageRequest(t, []string{text}, map[string]any{"info": map[string]any{"message_name": "x", "asset_urls": c.urls}})
		body := getPage(signer, held.api(), token).Body
		if !regexp.MustCompile(c.message).Match(body) || strings.Contains(string(body), "Approve and sign") || !strings.Contains(string(body), `value="refused"`) {
			t.Errorf("%s: the page doesn't say what is missing, or offers an approval", c.name)
		}
		if postPage(signer, held.api(), token, "approved").Status != 409 || len(held.handed) != 0 {
			t.Errorf("%s: an approval was taken", c.name)
		}
	}
	// A refusal is always possible
	if postPage(signer, held.api(), token, "refused").Status != 200 || len(held.handed) != 1 {
		t.Errorf("a refusal was not taken")
	}

	// Without image hosts in the settings no picture is fetched from anywhere
	bare := newLinkSetup(t, map[string]any{"image_hosts": []any{}}, nil)
	nothing := getPage(bare.signer, (&stored{request: pageRequest(t, []string{text}, nil)}).api(), token)
	if !strings.Contains(string(nothing.Body), "not on a host listed") || strings.Contains(string(nothing.Body), "Approve and sign") || len(bare.fetched) != 0 {
		t.Errorf("a picture was fetched without image hosts")
	}
}

func TestTheReviewPageShowsTheLayoutBlockByBlock(t *testing.T) {
	setup := newLinkSetup(t, nil, nil)
	maqaf := "־"
	// Five images in three sizes each, two buttons whose words and actions could be taken for each other, a text
	// with a placeholder, and a text that a phone shows in another order than it was typed in
	picture := func(index int) []byte { return []byte("picture " + strconv.Itoa(index)) }
	sum := func(index int) string { return sigcore.HexEncode(sigcore.SHA256(picture(index))) }
	assets := map[string]any{}
	urls := map[string]any{}
	blocks := []any{}
	for img := 0; img < 5; img++ {
		variants := map[string]any{}
		for at, size := range []string{"1x", "2x", "3x"} {
			index := img*3 + at
			variants[size] = map[string]any{"sha256": sum(index), "bytes": len(picture(index)), "content_type": "image/png"}
			urls[sum(index)] = "https://" + imageHost + "/p" + strconv.Itoa(index) + ".png"
		}
		assets["ias_"+strconv.Itoa(img)] = map[string]any{"width": 10, "height": 10, "variants": variants}
		blocks = append(blocks, map[string]any{"id": "i" + strconv.Itoa(img), "type": "image", "asset_id": "ias_" + strconv.Itoa(img), "alt": "alt"})
	}
	blocks = append(blocks,
		map[string]any{"id": "no", "type": "button", "text": "no", "action": map[string]any{"type": "custom", "key": "enable_autopay"}},
		map[string]any{"id": "yes", "type": "button", "text": "yes", "action": map[string]any{"type": "close"}},
		map[string]any{"id": "body", "type": "text", "text": "body"},
		map[string]any{"id": "note", "type": "text", "text": "note"},
	)
	text := pageDocument(t, "Hello", nil, map[string]any{
		"content": map[string]any{"schema_version": 1, "tap_action": map[string]any{"type": "close"}, "root": map[string]any{"id": "r", "type": "container", "children": blocks}},
		"translations": map[string]any{
			"en": map[string]any{"alt": "A wallet", "no": "No thanks", "yes": "Turn on AutoPay", "body": "Enter your {campaign_name} to continue", "note": maqaf + "PIN" + maqaf + "your" + maqaf + "Enter", "spare": "Not on any block"},
			"fr": map[string]any{"no": "Non merci", "yes": "Activer AutoPay", "body": "Bienvenue chez {campaign_name}"},
		},
		"placeholder_fallbacks": map[string]any{"campaign_name": map[string]any{"en": "PIN"}},
		"default_language":      "en",
		"assets":                assets,
	})
	setup.extra = map[string][]byte{}
	for index := 0; index < 15; index++ {
		setup.extra["/p"+strconv.Itoa(index)+".png"] = picture(index)
	}
	signer := setup.signer
	token := linkToken(t, key(t, "ed25519 live key 1").signing, map[string]any{"documents_sha256": sigcore.DocumentsDigest([]string{text})})
	held := &stored{request: pageRequest(t, []string{text}, map[string]any{"info": map[string]any{"message_name": "x", "asset_urls": urls}})}
	shown := getPage(signer, held.api(), token)
	if shown.Status != 200 {
		t.Fatalf("the page answered %d", shown.Status)
	}
	body := string(shown.Body)
	// Fifteen pictures are no reason to withhold the approval
	for index := 0; index < 15; index++ {
		if !strings.Contains(body, "data:image/png;base64,"+base64.StdEncoding.EncodeToString(picture(index))) {
			t.Errorf("picture %d is not shown", index)
		}
	}
	if !strings.Contains(body, "Approve and sign") {
		t.Errorf("no approval offered")
	}
	// Each button's words stand with what the button does, in the layout's own order
	rowOf := func(label string) string {
		from := strings.Index(body, "<code>"+label+"</code>")
		if from < 0 {
			return ""
		}
		return body[from : from+strings.Index(body[from:], "</tr>")]
	}
	no := rowOf("button no")
	if !strings.Contains(no, "No thanks") || !strings.Contains(no, "Non merci") || !strings.Contains(no, "Runs your app&#39;s own action enable_autopay") || strings.Contains(no, "Turn on AutoPay") || strings.Contains(no, "Closes the message") {
		t.Errorf("the first button's row is wrong")
	}
	yes := rowOf("button yes")
	if !strings.Contains(yes, "Turn on AutoPay") || !strings.Contains(yes, "Activer AutoPay") || !strings.Contains(yes, "Closes the message") {
		t.Errorf("the second button's row is wrong")
	}
	if !(strings.Index(body, "<code>image i0</code>") < strings.Index(body, "<code>button no</code>") && strings.Index(body, "<code>button no</code>") < strings.Index(body, "<code>button yes</code>")) {
		t.Errorf("the layout is not in its own order")
	}
	if !strings.Contains(rowOf("the whole message"), "When the message is tapped") {
		t.Errorf("the message's own tap is not shown")
	}
	// A text is shown as a phone draws it with nothing to fill in, next to the text as it is written
	words := rowOf("text body")
	if !strings.Contains(words, `<div class="t" dir="auto">Enter your PIN to continue</div>`) || !strings.Contains(words, "As it is written: <code>Enter your {campaign_name} to continue</code>") {
		t.Errorf("the text is not shown as a phone draws it")
	}
	// No fallback text for French, and the default language has one: a phone takes that
	if !strings.Contains(words, `<div class="t" dir="auto">Bienvenue chez PIN</div>`) {
		t.Errorf("the default language's fallback is not used")
	}
	// A text that holds both writing directions: the page says so and shows the order a phone shows
	mixed := rowOf("text note")
	if !strings.Contains(mixed, "holds both writing directions") || !strings.Contains(mixed, `<bdo dir="ltr">Enter`+maqaf+"your"+maqaf+"PIN"+maqaf+"</bdo>") || !strings.Contains(mixed, "No text in this language.") {
		t.Errorf("the mixed text's order is not shown")
	}
	// A text that no block names is signed too, and shown
	if !strings.Contains(body, "Texts that no block names") || !strings.Contains(body, "Not on any block") {
		t.Errorf("a text no block names is not shown")
	}
}

func TestTheReviewPageSaysWhatEveryButtonOpens(t *testing.T) {
	setup := newLinkSetup(t, nil, nil)
	show := func(content any, links any) string {
		if links == nil {
			links = map[string]any{}
		}
		text := pageDocument(t, "Hello", nil, map[string]any{"content": content, "links": links})
		token := linkToken(t, key(t, "ed25519 live key 1").signing, map[string]any{"documents_sha256": sigcore.DocumentsDigest([]string{text})})
		shown := getPage(setup.signer, (&stored{request: pageRequest(t, []string{text}, nil)}).api(), token)
		if shown.Status != 200 {
			t.Fatalf("the page answered %d", shown.Status)
		}
		return string(shown.Body)
	}
	button := func(action any) any {
		return map[string]any{"schema_version": 1, "root": map[string]any{"id": "r", "type": "container", "children": []any{map[string]any{"id": "b", "type": "button", "text": "cta", "action": action}}}}
	}
	// An app link in its web form opens the page its path names, whatever its host: the page says so
	appLink := show(button(map[string]any{"type": "deep_link", "path": "https://go.payease.com/offers/black-friday?ref=bf", "fallback": map[string]any{"url": "https://payease.com/offers"}}), nil)
	if !strings.Contains(appLink, "Opens the app page /offers/black-friday?ref=bf (written as the app link https://go.payease.com/offers/black-friday?ref=bf) (if the app doesn&#39;t know it: the web page https://payease.com/offers)") {
		t.Errorf("an app link is not named by its page")
	}
	// A Clikgate link: its page with what it carries, or its web page
	link := show(button(map[string]any{"type": "clikgate_link", "link_id": "lnk_1"}), map[string]any{"lnk_1": map[string]any{"deep_link": map[string]any{"path": "/offers/new", "data": map[string]any{"ref": "bf"}}, "web_url": "https://payease.com/offers"}})
	if !strings.Contains(link, "Opens a Clikgate link: the app page /offers/new with {&quot;ref&quot;:&quot;bf&quot;}, or the web page https://payease.com/offers") {
		t.Errorf("a Clikgate link's destinations are not named")
	}
	bare := show(button(map[string]any{"type": "clikgate_link", "link_id": "lnk_1"}), map[string]any{"lnk_1": map[string]any{"deep_link": map[string]any{"path": "/offers/new", "data": map[string]any{}}, "web_url": nil}})
	if !strings.Contains(bare, "Opens a Clikgate link: the app page /offers/new<") {
		t.Errorf("a Clikgate link without data is not named plainly")
	}
	// Parts that are missing or of the wrong kind are named as missing, never printed as "undefined" or "null"
	details := regexp.MustCompile(`(?s)<details>.*?</details>`)
	words := regexp.MustCompile(`\bundefined\b|\bnull\b|\[object|<nil>|map\[`)
	for index, body := range []string{
		show(button(map[string]any{"type": "clikgate_link", "link_id": "lnk_1"}), map[string]any{"lnk_1": map[string]any{"deep_link": map[string]any{"data": map[string]any{}}, "web_url": nil}}),
		show(button(map[string]any{"type": "clikgate_link", "link_id": "lnk_9"}), nil),
		show(button(map[string]any{"type": "deep_link"}), nil),
		show(button(map[string]any{"type": "deep_link", "path": 7, "fallback": map[string]any{"path": nil}}), nil),
		show(button(map[string]any{"type": "web"}), nil),
		show(button(map[string]any{"type": "custom"}), nil),
		show(button(map[string]any{"type": "message"}), nil),
		show(button(map[string]any{}), nil),
	} {
		if words.MatchString(details.ReplaceAllString(body, "")) {
			t.Errorf("case %d: a missing part is printed as a word", index)
		}
	}
	missing := show(button(map[string]any{"type": "clikgate_link", "link_id": "lnk_1"}), map[string]any{"lnk_1": map[string]any{"deep_link": map[string]any{"data": map[string]any{}}, "web_url": nil}})
	if !strings.Contains(missing, "Opens a Clikgate link: an app page (not given)") {
		t.Errorf("a missing app page is not named as missing")
	}
	if !strings.Contains(show(button(map[string]any{"type": "clikgate_link", "link_id": "lnk_9"}), nil), "Opens a Clikgate link: no destination listed") {
		t.Errorf("a link that isn't listed is not said to have no destination")
	}
}

func TestTheReviewPageTakesGetAndPostInEitherCaseOnly(t *testing.T) {
	setup := newLinkSetup(t, nil, nil)
	text := pageDocument(t, "Hello", nil, nil)
	token := linkToken(t, key(t, "ed25519 live key 1").signing, map[string]any{"documents_sha256": sigcore.DocumentsDigest([]string{text})})
	held := &stored{request: pageRequest(t, []string{text}, nil)}
	call := func(method string) RouteResponse {
		if len(method) == 4 {
			return ApprovalPage(context.Background(), setup.signer, held.api(), PageRequest{Method: method, URL: "/approvals", Body: form(map[string]string{"token": token, "decision": "refused", "approver": "x"})})
		}
		return ApprovalPage(context.Background(), setup.signer, held.api(), PageRequest{Method: method, URL: "/approvals?token=" + url.QueryEscape(token)})
	}
	if call("get").Status != 200 || call("Get").Status != 200 {
		t.Errorf("GET in lower or mixed case is not taken")
	}
	// A long s is not an "s": a runtime's own upper-casing would make this word "POST"
	lookAlike := call("poſt")
	if lookAlike.Status != 405 || lookAlike.Header["Allow"] != "GET, POST" || len(held.handed) != 0 {
		t.Errorf("a word that only looks like POST was taken")
	}
	if call("pOsT").Status != 200 || len(held.handed) != 1 {
		t.Errorf("POST in mixed case is not taken")
	}
	if call("PUT").Status != 405 {
		t.Errorf("PUT is taken")
	}
}

func TestTheReviewPageRefusesLinksItDidNotMakeAndExpiredLinks(t *testing.T) {
	setup := newLinkSetup(t, nil, nil)
	signer := setup.signer
	text := pageDocument(t, "Hello", nil, nil)
	digest := sigcore.DocumentsDigest([]string{text})
	held := &stored{request: pageRequest(t, []string{text}, nil), refuse: true}
	if getPage(signer, held.api(), "nonsense").Status != 403 {
		t.Errorf("a token that isn't one opened")
	}
	if ApprovalPage(context.Background(), signer, held.api(), PageRequest{Method: "GET", URL: "/approvals"}).Status != 403 {
		t.Errorf("no token opened")
	}
	if getPage(signer, held.api(), linkToken(t, key(t, "ed25519 live key 9").signing, map[string]any{"documents_sha256": digest})).Status != 403 {
		t.Errorf("a link made by another key opened")
	}
	if getPage(signer, held.api(), linkToken(t, key(t, "ed25519 live key 1").signing, map[string]any{"documents_sha256": digest, "expires_at": testNow - 1})).Status != 403 {
		t.Errorf("an expired link opened")
	}
	// A link is not a decision
	review, _ := engine.ReviewURL(context.Background(), key(t, "ed25519 live key 1").signing, "sgr_1", sigcore.ModeLive, digest, testNow, "https://x.example/a")
	link := tokenOf(t, review)
	if handle(t, signer, pageRequest(t, []string{text}, map[string]any{"approvals": []string{link}})).Status != engine.StatusHeld {
		t.Errorf("a link counted as a decision")
	}
	// The decision can't be recorded when Clikgate can't be reached: the page says so
	if postPage(signer, held.api(), link, "refused").Status != 502 {
		t.Errorf("a decision that couldn't be handed in was not said to be lost")
	}
	if ApprovalPage(context.Background(), signer, held.api(), PageRequest{Method: "DELETE", URL: "/approvals"}).Status != 405 {
		t.Errorf("DELETE is taken")
	}
	// Clikgate that can't be reached, or a request that can't be read
	gone := &fakeAPI{mode: sigcore.ModeLive, getRequest: func(string) (any, error) { return nil, errors.New("down") }}
	if getPage(signer, gone, link).Status != 502 {
		t.Errorf("a request that couldn't be loaded was shown")
	}
	if getPage(signer, (&stored{request: map[string]any{"id": "sgr_1"}}).api(), link).Status != 502 {
		t.Errorf("a request that can't be read was shown")
	}
}

func TestFormsAreReadAsBrowsersWriteThem(t *testing.T) {
	got := formValues("token=a%2Bb+c&decision=approved&decision=refused&broken=%zz%4&empty=&bare")
	if got["token"] != "a+b c" || got["decision"] != "refused" || got["broken"] != "%zz%4" || got["empty"] != "" || got["bare"] != "" {
		t.Errorf("a form is read wrongly")
	}
	if formDecode("%ff") != "�" {
		t.Errorf("bytes that aren't UTF-8 are not replaced")
	}
}
