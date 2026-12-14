package transport

// Runs the vector sections of server/conformance/vectors/signing that belong to this package, the way the
// reference's runner (server/signing/test/vectors.test.ts) does: transport.json, every section; and the `route`
// section of requests.json (the rest of requests.json runs in the engine's tests).

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// threeKeys is a signer with a main, a backup and a test key, as the lease_bodies and polls sections ask.
func threeKeys(t *testing.T, now func() time.Time) *engine.Signer {
	t.Helper()
	return newSigner(t, engine.Options{
		Key:       []engine.KeyInput{engine.OwnKey(key(t, "ed25519 live key 1").signing)},
		BackupKey: []engine.KeyInput{engine.OwnKey(key(t, "ed25519 backup key 1").signing)},
		TestKey:   []engine.KeyInput{engine.OwnKey(key(t, "ed25519 test key 1").signing)},
		SDK:       "vectors",
		Now:       now,
	})
}

// leaseAnswerAs is a read lease answer in the vectors' form: a missing request is left out.
func leaseAnswerAs(answer *LeaseAnswer) map[string]any {
	requests := []any{}
	for _, leased := range answer.Requests {
		entry := map[string]any{"lease_id": leased.LeaseID, "lease_seconds": leased.LeaseSeconds}
		if leased.HasRequest {
			entry["request"] = leased.Request
		}
		requests = append(requests, entry)
	}
	return map[string]any{"requests": requests, "revoked_key_ids": answer.RevokedKeyIDs}
}

func TestVectorsTransportBackoff(t *testing.T) {
	file := loadVectors(t, "transport.json")
	cases := section(t, file, "backoff")
	for _, item := range cases {
		failures := int(item["failures_in_a_row"].(float64))
		want := time.Duration(item["wait_ms"].(float64)) * time.Millisecond
		if got := lease.Backoff(failures, item["random"].(float64)); got != want {
			t.Errorf("backoff for %d failures: got %v, want %v", failures, got, want)
		}
	}
	if len(cases) != 7 {
		t.Errorf("backoff: %d cases", len(cases))
	}
}

func TestVectorsTransportLeaseAnswers(t *testing.T) {
	file := loadVectors(t, "transport.json")
	for _, item := range section(t, file, "lease_answers") {
		name := str(item["name"])
		answer, ok := ReadLeaseAnswer([]byte(str(item["body"])), int(item["max_requests"].(float64)))
		if item["read"] == nil {
			if ok {
				t.Errorf("lease_answers %s: read, want unreadable", name)
			}
			continue
		}
		if !ok || !same(t, leaseAnswerAs(answer), item["read"]) {
			t.Errorf("lease_answers %s: mismatch", name)
		}
	}
	// The example answer reads as itself, and its request is one the signer signs
	example, _ := json.Marshal(file["lease_answer"])
	answer, ok := ReadLeaseAnswer(example, 4)
	if !ok || !same(t, leaseAnswerAs(answer), file["lease_answer"]) || len(answer.Requests) != 1 {
		t.Fatalf("lease_answer: mismatch")
	}
	signer := threeKeys(t, fixedNow)
	response, err := signer.Handle(context.Background(), answer.Requests[0].Request, engine.HandleOptions{Modes: []sigcore.Mode{sigcore.ModeLive, sigcore.ModeTest}})
	if err != nil || response.Status != engine.StatusSigned {
		t.Errorf("lease_answer: the leased request was not signed")
	}
}

func TestVectorsTransportLeaseBodies(t *testing.T) {
	file := loadVectors(t, "transport.json")
	signer := threeKeys(t, nil)
	workerID := regexp.MustCompile(`^[0-9a-f]{32}$`)
	for _, item := range section(t, file, "lease_bodies") {
		mode := sigcore.Mode(str(item["api_key_mode"]))
		var sent *LeaseBody
		fake := &fakeAPI{mode: mode, lease: func(body LeaseBody) (*LeaseAnswer, error) {
			sent = &body
			return &LeaseAnswer{}, nil
		}}
		worker := NewWorker(signer, fake, WorkerOptions{SDK: "vectors"})
		if _, err := worker.PollOnce(context.Background()); err != nil || sent == nil {
			t.Fatalf("lease_bodies %s: no lease call", mode)
		}
		if !workerID.MatchString(sent.WorkerID) {
			t.Errorf("lease_bodies %s: the worker ID is not 32 hex characters", mode)
		}
		want, _ := item["body"].(map[string]any)
		got := plain(t, sent).(map[string]any)
		got["worker_id"] = want["worker_id"]
		if !same(t, got, want) {
			t.Errorf("lease_bodies %s: mismatch", mode)
		}
	}
}

func TestVectorsTransportPolls(t *testing.T) {
	file := loadVectors(t, "transport.json")
	now := loadVectors(t, "requests.json")["now"].(float64)
	signer := threeKeys(t, func() time.Time { return time.Unix(int64(now), 0) })
	zero := 0
	for _, item := range section(t, file, "polls") {
		name := str(item["name"])
		offered, _ := item["offered"].([]any)
		answers := []map[string]any{}
		fake := &fakeAPI{
			mode: sigcore.Mode(str(item["api_key_mode"])),
			lease: func(LeaseBody) (*LeaseAnswer, error) {
				out := &LeaseAnswer{}
				for index, request := range offered {
					out.Requests = append(out.Requests, LeasedRequest{LeaseID: "lse_" + string(rune('0'+index)), LeaseSeconds: 30, Request: request, HasRequest: true})
				}
				return out, nil
			},
			result: func(id, _ string, response *engine.Response) (ResultAnswer, error) {
				var reason any
				if response.Status == engine.StatusRefused && len(response.Reasons) > 0 {
					reason = response.Reasons[0].Code
				}
				answers = append(answers, map[string]any{"id": id, "status": response.Status, "reason": reason})
				return ResultAccepted, nil
			},
		}
		worker := NewWorker(signer, fake, WorkerOptions{SDK: "vectors", WaitSeconds: &zero, MaxRequests: int(item["max_requests"].(float64))})
		if _, err := worker.PollOnce(context.Background()); err != nil {
			t.Fatalf("polls %s: the poll failed", name)
		}
		if !same(t, answers, item["answers"]) {
			t.Errorf("polls %s: mismatch", name)
		}
	}
}

// recordingRequester stands in for the SDK's request function: it records each call and answers from a function.
type recordingRequester struct {
	calls  []*api.Call
	bodies []map[string]any
	answer func(call *api.Call) (*api.Result, error)
}

func (r *recordingRequester) Do(_ context.Context, call *api.Call) (*api.Result, error) {
	r.calls = append(r.calls, call)
	var body map[string]any
	if raw, ok := call.Body.(json.RawMessage); ok {
		_ = json.Unmarshal(raw, &body)
	}
	r.bodies = append(r.bodies, body)
	return r.answer(call)
}

func TestVectorsTransportEndpointsAndResults(t *testing.T) {
	file := loadVectors(t, "transport.json")
	endpoints, _ := file["endpoints"].(map[string]any)
	requester := &recordingRequester{answer: func(*api.Call) (*api.Result, error) {
		return &api.Result{Status: 200, Body: []byte(`{"requests":[],"revoked_key_ids":[]}`)}, nil
	}}
	signingAPI := NewAPI(requester, sigcore.ModeLive)
	ctx := context.Background()
	_, _ = signingAPI.Lease(ctx, LeaseBody{WaitSeconds: 25, MaxRequests: 4})
	_, _ = signingAPI.Result(ctx, "sgr_1", "lse_1", &engine.Response{ID: "sgr_1"})
	_, _ = signingAPI.GetRequest(ctx, "sgr_1")
	_ = signingAPI.SubmitApproval(ctx, "sgr_1", "token")
	_ = signingAPI.SubmitRevocation(ctx, Notice{Signed: "{}", Signatures: []sigcore.Signature{}})
	names := []string{"lease", "result", "request", "approval", "revocation"}
	for i, name := range names {
		call := requester.calls[i]
		want := strings.ReplaceAll(str(endpoints[name]), "{id}", "sgr_1")
		if call.Method+" "+call.Path != want {
			t.Errorf("endpoint %s: %s %s", name, call.Method, call.Path)
		}
		// Never retried here, always a deadline and a bound on the answer
		if call.MaxRetries == nil || *call.MaxRetries != 0 || call.Timeout <= 0 || call.MaxResponseBytes <= 0 {
			t.Errorf("endpoint %s: the call is not bounded", name)
		}
	}
	// The bounds of SPEC 14
	bounds := map[string][2]int64{"lease": {35, 4*4_194_304 + 65_536}, "result": {10, 1_048_576}, "request": {10, 4_259_840}, "approval": {10, 1_048_576}, "revocation": {10, 1_048_576}}
	for i, name := range names {
		call := requester.calls[i]
		if call.Timeout != time.Duration(bounds[name][0])*time.Second || call.MaxResponseBytes != bounds[name][1] {
			t.Errorf("endpoint %s: deadline %v, bound %d", name, call.Timeout, call.MaxResponseBytes)
		}
	}
	// result_body: the lease ID and the response
	resultBody, _ := file["result_body"].(map[string]any)
	if len(requester.bodies[1]) != len(resultBody) || requester.bodies[1]["lease_id"] != "lse_1" || requester.bodies[1]["response"] == nil {
		t.Errorf("result_body: mismatch")
	}

	for _, item := range section(t, file, "result_answers") {
		status := int(item["status"].(float64))
		body := ""
		if code, ok := item["code"].(string); ok {
			body = `{"error":{"code":"` + code + `","message":"x"}}`
		}
		answering := NewAPI(&recordingRequester{answer: func(*api.Call) (*api.Result, error) {
			return &api.Result{Status: status, Body: []byte(body)}, nil
		}}, sigcore.ModeLive)
		got, err := answering.Result(ctx, "sgr_1", "lse_1", &engine.Response{ID: "sgr_1"})
		want := "accepted"
		if code, ok := item["code"].(string); ok {
			want = code
		}
		if err != nil || string(got) != want {
			t.Errorf("result_answers %d %s: mismatch", status, want)
		}
	}
	// Any other answer is a failure of the call
	failing := NewAPI(&recordingRequester{answer: func(*api.Call) (*api.Result, error) {
		return &api.Result{Status: 500, Body: []byte(`{"error":{"code":"internal"}}`)}, nil
	}}, sigcore.ModeLive)
	if _, err := failing.Result(ctx, "sgr_1", "lse_1", &engine.Response{}); err == nil {
		t.Errorf("a 500 answer to a result was taken")
	}
}

func TestLeaseAnswersThatAreNotSuccessesAreFailedPolls(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		status int
		body   string
		code   string
	}{
		{401, `{"error":{"code":"unauthorized"}}`, "unauthorized"},
		{503, "Service Unavailable", "http_503"},
		{200, "Bad Gateway", "invalid_response"},
	} {
		answering := NewAPI(&recordingRequester{answer: func(*api.Call) (*api.Result, error) {
			return &api.Result{Status: c.status, Body: []byte(c.body)}, nil
		}}, sigcore.ModeLive)
		_, err := answering.Lease(ctx, LeaseBody{MaxRequests: 1})
		status, ok := err.(*lease.StatusError)
		if !ok || status.Status != c.status || status.Code != c.code {
			t.Errorf("lease answer %d: wrong error", c.status)
		}
	}
}

// routeHeaders turns the vectors' headers into the form net/http uses.
func routeHeaders(value any) map[string][]string {
	out := map[string][]string{}
	given, _ := value.(map[string]any)
	for name, item := range given {
		out[name] = []string{str(item)}
	}
	return out
}

func routeBody(t *testing.T, request map[string]any) []byte {
	t.Helper()
	if filler, ok := request["body_filler"].(map[string]any); ok {
		return bytes.Repeat([]byte{byte(filler["byte"].(float64))}, int(filler["times"].(float64)))
	}
	if encoded, ok := request["body_base64"].(string); ok {
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			t.Fatalf("a route body doesn't decode")
		}
		return data
	}
	return []byte(str(request["body"]))
}

func TestVectorsRequestsRoute(t *testing.T) {
	file := loadVectors(t, "requests.json")
	now := int64(file["now"].(float64))
	requestKey := str(file["route_request_key"])
	proxies := 1
	base := func(extra func(*engine.Options)) *engine.Signer {
		options := engine.Options{Key: []engine.KeyInput{engine.OwnKey(key(t, "ed25519 live key 1").signing)}, Now: func() time.Time { return time.Unix(now, 0) }, SDK: "vectors"}
		extra(&options)
		return newSigner(t, options)
	}
	routes := map[string]*engine.Signer{
		"open": base(func(o *engine.Options) { o.RequestKey = engine.NewSecret(requestKey) }),
		"address_list": base(func(o *engine.Options) {
			o.RequestKey = engine.NewSecret(requestKey)
			o.AllowedIPs = []string{"203.0.113.0/24", "2001:db8::/32"}
			o.TrustedProxies = &proxies
		}),
		"no_request_key": base(func(*engine.Options) {}),
		// Signing is off: no keys anywhere
		"off": nil,
	}
	off, err := engine.NewSigner(context.Background(), engine.Options{Env: noEnv, Logger: &memoryLogger{}})
	if err != nil || off != nil {
		t.Fatalf("a signer without keys is not off")
	}
	cases := section(t, file, "route")
	for _, item := range cases {
		name := str(item["name"])
		signer, known := routes[str(item["route"])]
		if !known {
			t.Fatalf("route %s: unknown route", name)
		}
		request, _ := item["request"].(map[string]any)
		body := routeBody(t, request)
		check := func(form string, answer RouteResponse) {
			var read struct {
				Status string `json:"status"`
				Error  *struct {
					Code string `json:"code"`
				} `json:"error"`
			}
			_ = json.Unmarshal(answer.Body, &read)
			var code, status any
			if read.Error != nil {
				code = read.Error.Code
			}
			if answer.Status == 200 {
				status = read.Status
			}
			if answer.Status != int(item["status"].(float64)) || code != item["error"] || status != item["response_status"] {
				t.Errorf("route %s (%s): got %d %v %v", name, form, answer.Status, code, status)
			}
			if answer.Header["Cache-Control"] != "no-store" {
				t.Errorf("route %s (%s): no Cache-Control: no-store", name, form)
			}
		}
		check("handler", Route(context.Background(), signer, RouteRequest{Method: str(request["method"]), Header: routeHeaders(request["headers"]), Body: body, RemoteAddress: str(request["remote_address"])}))

		// The same request through net/http, which says what it can before it reads the body
		httpRequest := httptest.NewRequest("POST", "/clikgate/sign", bytes.NewReader(body))
		httpRequest.Method = str(request["method"])
		httpRequest.Header = http.Header{}
		for header, values := range routeHeaders(request["headers"]) {
			httpRequest.Header[header] = values
		}
		httpRequest.RemoteAddr = str(request["remote_address"]) + ":51234"
		if strings.Contains(str(request["remote_address"]), ":") {
			httpRequest.RemoteAddr = "[" + str(request["remote_address"]) + "]:51234"
		}
		recorder := httptest.NewRecorder()
		ServeRoute(recorder, httpRequest, signer)
		result := recorder.Result()
		served, _ := io.ReadAll(result.Body)
		headers := map[string]string{}
		for header := range result.Header {
			headers[header] = result.Header.Get(header)
		}
		check("net/http", RouteResponse{Status: result.StatusCode, Header: headers, Body: served})
	}
	if len(cases) != 27 {
		t.Errorf("route: %d cases", len(cases))
	}
}
