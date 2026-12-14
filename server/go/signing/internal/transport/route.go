package transport

// Port of signing/src/handler.ts: the signing route (SPEC 15), for backends that can't keep an outgoing
// connection. Clikgate posts a signing request; the route answers only when the request carries the
// organisation's request key signature (and, when a list is set, comes from an allowed address).
//
// Route is the handler itself, on a request already in memory, as the reference's routeHandler; ServeRoute is
// the same for net/http, which says everything it can before it reads a byte of the body, and never reads a body
// past the limit.

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"

	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// RouteRequest is a request to the route, whatever received it.
type RouteRequest struct {
	Method string
	// Header holds the headers; names are compared with A to Z read as a to z only.
	Header map[string][]string
	// Body is the exact bytes of the body.
	Body []byte
	// RemoteAddress is the address of the connection, without its port.
	RemoteAddress string
}

// RouteResponse is the route's answer.
type RouteResponse struct {
	Status int
	Header map[string]string
	Body   []byte
}

// header gives a header's values joined with ", ", and whether it was sent at all. Names are compared with A to Z
// read as a to z and no other letter changed.
func header(headers map[string][]string, name string) (string, bool) {
	for key, values := range headers {
		if sigcore.ASCIILower(key) == name {
			out := ""
			for i, value := range values {
				if i > 0 {
					out += ", "
				}
				out += value
			}
			return out, true
		}
	}
	return "", false
}

// jsonHeaders are the headers of every answer of the route.
func jsonHeaders(extra map[string]string) map[string]string {
	out := map[string]string{"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}
	for name, value := range extra {
		out[name] = value
	}
	return out
}

// Refuse is an answer of the route that says no: `{"error": {"code", "message"}}`, with Cache-Control: no-store.
//
//	answer := Refuse(503, "signing_off", "Signing is off on this server: no signing keys are set", nil)
func Refuse(status int, code, message string, extra map[string]string) RouteResponse {
	body, _ := marshalJSON(map[string]any{"error": map[string]string{"code": code, "message": message}})
	return RouteResponse{Status: status, Header: jsonHeaders(extra), Body: body}
}

func tooLarge() RouteResponse {
	return Refuse(413, "request_too_large", "The request is too large", nil)
}

const notSigned = "The request is not signed with this organisation’s request key"

// RoutePrecheck is what the route can say before it has read a body: the method, whether signing is on (signer
// nil: off) and whether a request key is set. ok is false when it answers.
//
// TypeScript: routePrecheck.
//
//	if answer, ok := RoutePrecheck(signer, "POST"); !ok { … send answer … }
func RoutePrecheck(signer *engine.Signer, method string) (RouteResponse, bool) {
	if sigcore.ASCIILower(method) != "post" {
		return Refuse(405, "method_not_allowed", "Use POST", map[string]string{"Allow": "POST"}), false
	}
	// The route exists wherever the application mounted it. With signing off it says so, to every caller
	if signer == nil {
		return Refuse(503, "signing_off", "Signing is off on this server: no signing keys are set", nil), false
	}
	// Without a request key nobody can prove they are Clikgate, so nobody is answered
	if !signer.HasRequestKey() {
		return Refuse(401, "request_key_not_set", "This signing route has no request key set", nil), false
	}
	return RouteResponse{}, true
}

// callerProblem: the request comes from an allowed address and carries a signature at all.
func callerProblem(signer *engine.Signer, request RouteRequest) (RouteResponse, bool) {
	if signer.AllowedRanges() != nil {
		forwarded, _ := header(request.Header, "x-forwarded-for")
		address, ok := engine.ClientAddress(request.RemoteAddress, forwarded, signer.TrustedProxies())
		if !ok || !engine.AddressAllowed(address, signer.AllowedRanges()) {
			return Refuse(403, "address_not_allowed", "Requests from this address are not accepted", nil), false
		}
	}
	signature, sent := header(request.Header, "clikgate-signature")
	if !sent || sigcore.TrimSpaces(signature) == "" {
		return Refuse(401, "missing_signature", notSigned, nil), false
	}
	return RouteResponse{}, true
}

// beforeBody is everything that can be checked before a body is read, in the route's own order: the precheck, the
// address list, that a signature was sent at all, and the length the request says it has (-1: not said).
func beforeBody(signer *engine.Signer, request RouteRequest, declaredLength int64) (RouteResponse, bool) {
	if answer, ok := RoutePrecheck(signer, request.Method); !ok {
		return answer, false
	}
	if answer, ok := callerProblem(signer, request); !ok {
		return answer, false
	}
	if declaredLength > engine.MaxRequestBytes {
		return tooLarge(), false
	}
	return RouteResponse{}, true
}

// requestID is the ID of a request for a log line, when it has one of the right shape.
var requestID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Route is the route's handler (SPEC 15). In order: only POST; signing is on (503 signing_off otherwise); a
// request key is set; the address is on the list (when there is one); a Clikgate-Signature header was sent; the
// body is at most 4 MiB; the header is the request key's signature of the body, made within 5 minutes; the body is
// JSON. Then the signer decides, and the answer is 200 with its JSON, whether it signed, refused or is holding the
// request. The body is never echoed or logged.
//
// TypeScript: routeHandler.
//
//	answer := Route(ctx, signer, RouteRequest{Method: "POST", Header: r.Header, Body: body, RemoteAddress: "198.51.100.7"})
func Route(ctx context.Context, signer *engine.Signer, request RouteRequest) RouteResponse {
	if answer, ok := RoutePrecheck(signer, request.Method); !ok {
		return answer
	}
	if answer, ok := callerProblem(signer, request); !ok {
		return answer
	}
	if len(request.Body) > engine.MaxRequestBytes {
		return tooLarge()
	}
	signature, _ := header(request.Header, "clikgate-signature")
	if problem := signer.RouteSignatureProblem(request.Body, signature); problem != "" {
		return Refuse(401, problem, notSigned, nil)
	}
	// Strict UTF-8, with a byte order mark kept: a body that starts with one is not JSON. NaN, Infinity and an
	// escape for half of a pair are refused too: they are not JSON that every reader accepts
	value, err := sigcore.ParseJSON(request.Body)
	if err != nil || !engine.IsUnicodeJSON(value) {
		return Refuse(400, "invalid_json", "The request body is not JSON", nil)
	}
	response, err := handleSafely(ctx, signer, value)
	if err != nil {
		// The key couldn't sign (a key vault is down): say so, and Clikgate tries again
		var unavailable *engine.UnavailableError
		if errors.As(err, &unavailable) {
			return Refuse(503, "signing_unavailable", "The signing service cannot sign right now", map[string]string{"Retry-After": "30"})
		}
		// Anything else is a fault of this server, and is reported as one: nothing here is a reason to try for ever
		id := ""
		if object, ok := value.(map[string]any); ok {
			if text, ok := object["id"].(string); ok && requestID.MatchString(text) {
				id = text
			}
		}
		signer.Logger().Error("Clikgate signing: a request could not be decided because of an internal error", engine.Fields{"code": "signing_internal_error", "request_id": id})
		return Refuse(500, "internal_error", "The signing service could not answer", nil)
	}
	body, err := marshalJSON(response)
	if err != nil {
		return Refuse(500, "internal_error", "The signing service could not answer", nil)
	}
	return RouteResponse{Status: 200, Header: jsonHeaders(nil), Body: body}
}

// errInternal stands for a panic inside the signer.
var errInternal = errors.New("internal error")

// handleSafely runs the signer, turning a panic into an error: a fault of this server is an answer, never a crash.
func handleSafely(ctx context.Context, signer *engine.Signer, value any) (response *engine.Response, err error) {
	defer func() {
		if recover() != nil {
			response, err = nil, errInternal
		}
	}()
	return signer.Handle(ctx, value, engine.HandleOptions{})
}

// RemoteHost is the address of a connection without its port (net/http's RemoteAddr is "host:port").
//
//	RemoteHost("198.51.100.7:51234") // "198.51.100.7"
func RemoteHost(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return remoteAddr
	}
	return host
}

// Write sends an answer of the route.
//
//	Write(w, answer)
func Write(w http.ResponseWriter, answer RouteResponse) {
	for name, value := range answer.Header {
		w.Header().Set(name, value)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(answer.Body)))
	w.WriteHeader(answer.Status)
	_, _ = w.Write(answer.Body)
}

// ServeRoute serves the route on net/http. Everything that can be said without the body is said before a byte of
// it is read, and a body is never read past 4 MiB: nobody without the request key can make the server read four
// megabytes. A request answered without its body being read has its connection closed.
//
// TypeScript: nodeRoute.
//
//	http.HandleFunc("/clikgate/sign", func(w http.ResponseWriter, r *http.Request) { ServeRoute(w, r, signer) })
func ServeRoute(w http.ResponseWriter, r *http.Request, signer *engine.Signer) {
	head := RouteRequest{Method: r.Method, Header: r.Header, RemoteAddress: RemoteHost(r.RemoteAddr)}
	if answer, ok := beforeBody(signer, head, r.ContentLength); !ok {
		w.Header().Set("Connection", "close")
		Write(w, answer)
		return
	}
	body, ok := readBody(r.Body, engine.MaxRequestBytes)
	if !ok {
		w.Header().Set("Connection", "close")
		Write(w, tooLarge())
		return
	}
	head.Body = body
	Write(w, Route(r.Context(), signer, head))
}

// readBody reads a body up to limit bytes: false as soon as it is larger (or can't be read), without reading the
// rest.
func readBody(body io.Reader, limit int64) ([]byte, bool) {
	if body == nil {
		return []byte{}, true
	}
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, false
	}
	return data, true
}
