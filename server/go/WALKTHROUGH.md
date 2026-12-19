# A walkthrough of the Clikgate Go SDK

This is a tour of the code in `server/go`, written to be read with the code open beside it. It explains what each
file does, which Go ideas it uses, and why it was written that way. It assumes you can read code in some language,
but not that you know Go: every Go idea is explained in plain words the first time it appears, and again in the
glossary at the end.

## How to read this

- Read "The map" first. It tells you which folder holds what, and why the code is split the way it is.
- Then read the files in the order of this document. The root package comes first, in the order a call travels:
  making a client, sending a request, handling errors, then the features. The signing code comes after, because
  it builds on the rest.
- Each file has its own heading with the file's path, so you can jump to the file you have open.
- Short code snippets are copied from the real code. When a snippet shows a Go idea for the first time, the idea
  is explained right after it.
- "SPEC" means `server/SPEC.md`, the document every Clikgate server SDK follows. "The signing specification" means
  `server/signing/SPEC.md`. Comments in the code cite their section numbers ("SPEC 9.1").
- The Node SDK (`server/node`) is the reference: when two SDKs could behave differently, the Go code does what the
  Node code does. Many Go files say which Node or TypeScript file they port.
- The end of the document has the important flows told end to end, a section on explaining the SDK in a technical
  review, and a glossary of Go terms.

## The map: folders and packages

A Go **package** is a folder of `.go` files that all start with the same `package <name>` line. Code in one
package can use everything in that package, but from outside it can only use names that start with a capital
letter (those are **exported**). A **module** is a tree of packages released together; its name and minimum Go
version are in `go.mod`. This module is `github.com/clikgate/clikgate-go` and needs Go 1.22 or newer.

| Folder | Package | What it is |
|---|---|---|
| `server/go` (the root) | `clikgate` | What applications use: `clikgate.New`, `client.Goal`, the click ID helpers, the middleware, webhooks, identity tokens, and every hand-written API method. |
| `api/` | `api` | The generated layer: one method for every API operation, made from Clikgate's OpenAPI document (`client.API`). Also the `Call` and `Requester` types that every request uses. |
| `signing/` | `signing` | Message signing as the application sees it: `client.Signing`, its options, the signing route and the review page. |
| `signing/internal/sigcore` | `sigcore` | The core of signing: canonical JSON, keys, signatures, the documents that get signed. No network, no settings. |
| `internal/textrules` | `textrules` | The text and address rules a message is checked against (blocked words, contact details, requests for secrets, addresses). |
| `signing/internal/engine` | `engine` | The decision-maker: the settings file, every check, approval, and the `Signer`. |
| `signing/internal/vault` | `vault` | Signing with keys that stay inside Google Cloud KMS, AWS KMS or Azure Key Vault. |
| `signing/internal/transport` | `transport` | How signing requests arrive and answers leave: the outgoing connection, the signing route, the review page. |
| `connectors/` | `connectors` | Ready-made send functions for `client.Messages.OnSend`: push, email and SMS through the business's own account at a provider. |
| `internal/lease` | `lease` | The general "leased-request loop": asks Clikgate for work and hands it to the right handler. Signing and the messages your server sends each have a loop of their own. |
| `internal/sendmsg` | `sendmsg` | Send requests: reading one, filling its variables, reading a lease answer. No network, no settings. |
| `signing/internal/msgrules` | `msgrules` | The text rules of signing, applied to the content of a message your server is about to send. |
| `internal/seam` | `seam` | What packages of this module need from each other and applications must not have: one turn of the messages connection, a connector's note for the log, AWS signatures. |
| `internal/conformance` | `main` (a command) | The Go runner of the shared cross-language conformance suite. |
| `internal/logscan` | `logscan` | Finds secrets and personal data in log lines and test output. |
| `internal/frameworktest` | `frameworktest` | Tests that the middleware works inside chi and gorilla/mux. A separate module, so the SDK itself stays dependency-free. |
| `examples/quickstart`, `examples/nethttp`, `examples/messages/sms`, `examples/messages/smtp`, `examples/messages/connectors` | `main` | Small programs that use the SDK. They compile and run as part of the tests. |

**Why it is split this way.**

- **`internal/` means private to this module.** Go has a rule: a package under a folder named `internal` can only
  be imported by code inside the folder that holds that `internal` folder. So `signing/internal/engine` can be used
  by `signing` and its sub-packages, and nothing outside this module can import it at all. This lets the SDK keep
  a small public surface (what applications may depend on) while the large signing code underneath can change
  freely.
- **The signing code is kept apart so it can be audited alone.** Everything that decides whether a message is
  signed lives under `signing/` and in two small packages it shares with messages: the text rules (`internal/textrules`) and
  the HTML reader (`internal/sendmsg/html.go`). It does not import the root `clikgate` package. The client hands it a few things
  it needs (a request function, a logger, a clock, an HTTP client) through a small struct, `signing.Connection`.
  An auditor can read `signing/` without reading the rest of the SDK.
- **The generated code is kept apart.** Everything in `api/` ending in `_gen.go` is written by a generator from
  the OpenAPI document and must not be edited by hand. Keeping it in its own package keeps it out of the way.
- **Standard library only.** `go.mod` has no `require` lines: the SDK uses nothing but Go's own standard library.
  There is nothing to audit for supply-chain risk beyond Go itself, and nothing an application has to upgrade
  because of us. CI fails if a `require` line appears. Where Go's library lacks something (Unicode NFC
  normalisation, AWS request signing, a strict YAML reader), the SDK writes it out itself.

---

# The root package (`clikgate`), file by file

## `version.go`

```go
const Version = "1.3.0"
```

A **constant** (`const`) is a value fixed when the program is compiled. `Version` starts with a capital letter, so
it is exported: applications can read `clikgate.Version`. It is sent in the User-Agent header and compared with
the minimum version your organisation's config asks for.

## `client.go`

This file defines `Client`, the one object an application makes, and `New`, which makes it.

```go
type Client struct {
	Goals *GoalsService
	Links *LinksService
	...
	mode                 string
	req                  *requester
	log                  *logger
	...
	closeOnce            sync.Once
}
```

- A **struct** is a record type: a list of named fields. `type Client struct { … }` declares a new type.
- `*GoalsService` is a **pointer**: the address of a `GoalsService` value rather than a copy of it. Pointers let
  several parts of the program share one value.
- Capitalised fields (`Goals`, `Links`) are exported: an application writes `client.Links.Create(…)`. Lower-case
  fields (`mode`, `req`) are private to the package, so applications can't touch the client's insides.

`New` reads the options, checks every one, and builds the client:

```go
func New(opts ...Option) (*Client, error) {
	s := &settings{}
	for _, o := range opts {
		if o != nil {
			o(s)
		}
	}
```

- `opts ...Option` is a **variadic** parameter: the caller may pass any number of `Option` values, and inside the
  function `opts` is a list (a **slice**).
- The function returns two values, `(*Client, error)`. This is how Go reports failure: there are no exceptions.
  The caller checks `if err != nil`. When `New` fails it returns `nil` for the client and an error.
- `for _, o := range opts` loops over the slice; `_` throws away the index.

`New` then checks each setting and returns a `ConfigurationError` for anything wrong, so a bad setting fails at
start-up and never later. The API key comes from the option or from `CLIKGATE_API_KEY`; a key of the wrong kind
(a mobile SDK key, a site key) gets a message that names the kind without repeating the key (`keyType`). The
base URL must be `https://`, with `http://` allowed only for this machine (`checkBaseURL`).

`buildHTTPClient` decides how requests reach the network. If the application passed its own `*http.Client` (for
mTLS or tracing), the SDK uses a **copy** with redirects turned off, so the application's client is never changed:

```go
copied := *s.httpClient
copied.CheckRedirect = noRedirects
return &copied, nil
```

`*s.httpClient` follows the pointer and copies the struct; `&copied` takes the address of the copy. The SDK never
follows redirects, so an API key is never sent to another host.

`New` keeps a second copy with `Timeout` set to 0, `longPoll`, for the one call that waits on purpose: the signing
connection's lease call, which can wait 25 seconds for work. A Go `http.Client` with `Timeout: 10 * time.Second`
is common, and it would cut every such wait. The SDK still bounds that call by its own deadline (35 seconds), set
on the request's context, so nothing can wait for ever. Every other call keeps the application's `Timeout`. A
timeout inside the application's transport (`http.Transport.ResponseHeaderTimeout`, or one in its own
`RoundTripper`) can't be lifted this way: under 35 seconds it still cuts the poll, and `WithHTTPClient`'s doc says
so.

The identity secrets and the API key are kept inside **closures**: `identity func() secretSource` on the client,
and `apiKey func() string` on the requester. A closure is a function value that remembers the variables around it;
calling `c.identity()` gives the secrets back. Why not a plain field or a pointer? Because of how `fmt` prints a
struct it has no methods for. With `%v` it shows a pointer field as an address, but with a verb that doesn't suit
a pointer (`%s`, `%q`, `%x`, …) it writes `%!s(*T=` and then prints what the pointer points to. One pointer hop
hides nothing. A func is the one kind of value that every verb, `encoding/json` and `log/slog` show as an address
(or skip), never as its contents.

At the end of `New` every service gets a pointer back to the client (`c.Goals = &GoalsService{c: c}`), the
background queue is made (`newGoalQueue`), the leased-request loop is made (`setUpLeases`), signing is set up and
joins that loop (`setUpSigning`), and the loop starts (`startLeases`). No goroutine is started without a reason:
the goal queue's goroutine starts with the first queued goal, and the loop starts one goroutine per kind of work
that joined it, so none without signing keys. Last comes `setUpMessages`, which opens nothing: the messages loop starts
with `client.Messages.Connect()`.

`Mode()` is a **method**: a function attached to a type. `func (c *Client) Mode() string` means "a method on
`*Client`"; inside it, `c` is the client. Methods with a pointer **receiver** (`*Client`) can change the value
and don't copy it.

## `client_print.go`

How a client looks when it is printed or logged. An application may well write `log.Printf("ready: %v", client)`
or `slog.Info("ready", "clikgate", client)`; whoever reads that log must not get the identity secret, which would
let them make identity tokens for any customer. So `*Client` has the five methods Go's printing looks for:

- `String()` satisfies `fmt.Stringer` (`%v`, `%s`); `GoString()` satisfies `fmt.GoStringer` (`%#v`);
- `Format(state, verb)` satisfies `fmt.Formatter`, which wins over the other two for **every** verb (`%+v`, `%q`,
  …);
- `MarshalJSON()` satisfies `json.Marshaler`; `LogValue()` satisfies `slog.LogValuer`.

Each shows only `{"mode":"test","signing":…}`; the signing part is `client.Signing`'s own status (key IDs, never a
key). `IdentityTokenOptions`, which has a `Secret` field, gets the same five methods and shows `"secret_set":true`
instead. The methods on `IdentityTokenOptions` have **value** receivers, so they work on the struct and on a
pointer to it; the ones on `Client` have pointer receivers, because a `Client` holds a `sync.Once`, which must
never be copied (`go vet` checks this).

Those methods only help where `fmt` can call them. It can't on a field that isn't exported, such as an
application's `type config struct{ opts signing.Options }`. So the secrets an application gives in code have their
own type, `Secret` (`clikgate.Secret` and `signing.Secret` are the same type, from `internal/secret`): the key
fields of `signing.Options` and `IdentityTokenOptions.Secret`. A `Secret` keeps its text in a closure and prints
as `Secret(set)`. `clikgate.SecretText(text)` and `signing.SecretText(text)` make one. Reading the text back is
`secret.Reveal`, in an `internal` package, so only the SDK's own code can do it.

`client_print_test.go` prints the client, its value, `client.Signing`, the options and the application's own
structs (with unexported fields) with twelve verbs, slog and JSON, and looks for every secret as text, as its body
without the prefix, and the signing key's bytes as hex and as decimals. A failure names the form, never what it
showed.

## `options.go`

This file holds the options of `New`. It uses the **functional options** pattern, which you will see often in Go:

```go
type Option func(*settings)

func WithAPIKey(key string) Option { return func(s *settings) { s.apiKey = &key } }
```

- `type Option func(*settings)` declares a type whose values are **functions** that take a `*settings`.
- `WithAPIKey` returns such a function. The returned function is a **closure**: it remembers `key` from the call
  that made it.
- `New` calls each option on one `settings` struct, then checks the result.

Why this pattern: options can be added later without breaking anyone's code, a caller passes only the options it
needs, and `settings` stays private, so the only way to set something is through a `With…` function with its own
documentation.

The file also declares `SendMode` (`Background` or `Sync`) and `PrivateMode` (`PrivateAuto`, `PrivateOn`,
`PrivateOff`). Each is `type SendMode string`: a new **named type** whose underlying form is a string. A named
type stops mixing things up by accident (you can't pass a `PrivateMode` where a `SendMode` is expected) while
still being a plain string on the inside.

Some settings use a pointer (`apiKey *string`) or a pair (`timeout` plus `timeoutSet`) because "not given" must be
told apart from the zero value. In Go every type has a **zero value** (`""` for strings, `0` for numbers, `nil`
for pointers), and a field that was never set holds it.

## `clock.go`

```go
type Clock interface {
	Now() time.Time
	Sleep(ctx context.Context, d time.Duration) error
}
```

An **interface** is a list of methods. Any type that has those methods **satisfies** the interface automatically;
there is no `implements` keyword. `systemClock` is the real one. Tests pass their own `Clock` (with `WithClock`), so
a test of retries runs at once instead of really waiting.

`systemClock.Sleep` shows `select`, Go's way of waiting for whichever of several things happens first:

```go
t := time.NewTimer(d)
defer t.Stop()
select {
case <-t.C:
	return nil
case <-ctx.Done():
	return ctx.Err()
}
```

- A **channel** is a pipe goroutines use to pass values or signals. `<-t.C` waits for a value from the timer's
  channel.
- **`select`** waits on several channel operations and runs the first one ready.
- **`ctx`** is a `context.Context`: a value passed down a call chain that carries a deadline and a "cancel"
  signal. `ctx.Done()` is a channel that is closed when the context is cancelled or its deadline passes. Waiting on
  it is how Go code stops early when the caller gives up.
- **`defer`** runs a call when the function returns, whichever way it returns. It is Go's way to clean up.

`lockedRandom` wraps `math/rand` with a **mutex** (`sync.Mutex`), a lock only one goroutine can hold at a time, so
several goroutines can draw random numbers safely. It is only used for the "jitter" of retry waits; idempotency
keys come from `crypto/rand`, which is made for secrets.

## `requestoptions.go`

```go
type RequestOption = api.RequestOption
```

The `=` makes this a **type alias**: `clikgate.RequestOption` and `api.RequestOption` are the same type with two
names. The real type lives in the `api` package (which can't import the root package); the alias lets
applications write `clikgate.WithIdempotencyKey(…)` without importing `api`. The three `With…` functions just call
the `api` package's versions.

## `services.go`

```go
type GoalsService struct{ c *Client }
```

Each service is a tiny struct holding a pointer back to its client. Grouping methods this way gives the API its
shape (`client.Links.Create`, `client.Referrals.Get`). The methods of each service live in the file named after
it.

## `errors.go`

Every error the SDK returns for a Clikgate call is one concrete type, `*Error`:

```go
type Error struct {
	Kind       Kind
	Code       string
	Message    string
	HTTPStatus int
	RequestID  string
	...
	cause error
}
```

In Go, an **error** is any value with an `Error() string` method (the built-in `error` interface). `*Error` has
one, so it is an error.

The class of an error is a `Kind`, a named string type (`KindRateLimit = "RateLimitError"`). The trick of this
file is that `Kind` is **itself an error**:

```go
func (k Kind) Error() string { return "clikgate: " + string(k) }

var (
	ErrRateLimit error = KindRateLimit
	ErrConflict  error = KindConflict
	...
)
```

This lets applications test the class with `errors.Is`:

```go
if errors.Is(err, clikgate.ErrRateLimit) { … }
```

- **`errors.Is(err, target)`** asks "is this error, or anything it wraps, the same as `target`?". Values like
  `ErrRateLimit` that exist only to be compared against are called **sentinel errors**.
- `*Error` has its own `Is` method, which `errors.Is` calls. It walks up a small tree of classes, so
  `errors.Is(err, ErrConflict)` is also true for a `LinkLockedError`, and every error is an `ErrClikgate`:

```go
case Kind:
	for k := e.Kind; k != ""; k = k.parent() {
		if k == t {
			return true
		}
	}
```

- `switch t := target.(type)` is a **type switch**: it looks at which concrete type an interface value holds.
- A second kind of sentinel, `codeSentinel`, matches by code: `errors.Is(err, ErrQueueFull)`.
- **`errors.As(err, &e)`** is the other half: "if this error (or one it wraps) is a `*clikgate.Error`, put it in
  `e`". Applications use it to read the fields (`e.Code`, `e.RequestID`).
- **Wrapping**: `Unwrap()` returns the error inside. `*Error` wraps the context error of a cancelled call, so
  `errors.Is(err, context.Canceled)` works too.

`errorFromResponse` maps an HTTP answer that wasn't 2xx to an `*Error` (SPEC section 5): it reads the API's error
envelope (`{"error": {"code", "message", "param", "type", "request_id"}}`), falls back to the `X-Request-Id`
header and to `http_<status>`, reads `Retry-After`, and picks the class from the status (429 is RateLimit, 5xx is
Server, 401 Authentication, 403 Permission, 404 NotFound, 409 Conflict / Idempotency / LinkLocked, other 4xx
InvalidRequest). When the body isn't an envelope, the message holds at most 200 characters of it with control
characters replaced (`stripControl`), so a proxy's HTML page can't break a log line.

`localError`, `configError` and `privateFieldError` make the errors for local checks (nothing was sent,
`HTTPStatus` is 0), bad options, and private-mode refusals. `asError` turns any error into an `*Error`.

## `request.go`

This is the one HTTP pipeline. Every call, hand-written or generated, and the signing connection too, goes
through `requester.Do`. It adds the headers, sends the request, retries, and maps errors.

```go
type requester struct {
	apiKey     func() string
	baseURL    string
	timeout    time.Duration
	maxRetries int
	userAgent  string
	http       *http.Client
	clock      Clock
	random     func() float64
}

func (r *requester) Do(ctx context.Context, call *api.Call) (*api.Result, error) {
```

`requester` satisfies the `api.Requester` interface simply by having a `Do` method with the right signature. That
is how the generated `api` package can send requests without knowing about the root package.

What `Do` does, in order:

1. Builds the URL from the base URL, `call.Path` and `call.RawQuery`.
2. Writes the body as JSON (`encodeJSON`), unless it is already raw JSON (`json.RawMessage`).
3. Sets `Authorization: Bearer <key>`, `User-Agent`, `Accept`, and `Content-Type` when there is a body.
4. On POST and PATCH, sets an `Idempotency-Key`: the caller's, or a new random UUID from `crypto/rand`. The same key
   is reused for every retry of this call, so the server can tell a retry from a new request. A call marked
   `NoIdempotencyKey` sends none: the signing connection's calls, which are never retried, and whose routes must
   not store their answers for a day (a lease answer holds message documents and the publisher's email). The other
   SDKs send none on these calls either.
5. Picks the HTTP client: the application's (or the built-in one), or for a call marked `LongPoll` the copy without
   a `Timeout` (`httpFor`).
6. Loops over attempts. Each attempt (`attempt`) has its own deadline:

```go
ctx, cancel := context.WithTimeout(parent, timeout)
defer cancel()
```

   `context.WithTimeout` makes a child context that ends after `timeout`, or earlier when the parent ends.
   `cancel` frees its timer; `defer cancel()` makes sure that happens.
6. A network failure or timeout is retried, unless it was the last attempt, the caller's context ended, or the
   answer was too large. A status of 429, 500, 502, 503 or 504 is retried; any other status is returned as an
   error at once.
7. The wait before retry `n` is "full jitter": a random part of `min(20 s, 500 ms × 2^n)`:

```go
func (r *requester) backoff(n int) time.Duration {
	if n > 16 {
		n = 16
	}
	ceiling := math.Min(float64(backoffCap), float64(backoffBase)*math.Pow(2, float64(n)))
	ms := math.Floor(r.random() * ceiling / float64(time.Millisecond))
	return time.Duration(ms) * time.Millisecond
}
```

   For a 429 or 503 with `Retry-After`, the server's wait is used instead; a wait over 60 seconds is not waited
   for: the error is returned at once.
8. Waits through `r.clock.Sleep(ctx, …)`, so a cancelled context stops the wait, and tests skip it.

`contextError` and `transportError` turn low-level failures into `*Error` values. `transportError` uses
`errors.As` to recognise a DNS failure (`*net.DNSError`) or a refused connection (`*net.OpError`) and writes its
own short message. It never repeats the underlying error's text, which can hold a proxy's address or password.

The second half of the file builds paths and queries. `pathSegment` percent-encodes one path parameter.
`query.add` is a long type switch that turns any Go value into query text (lists repeat the key, maps become
`key[sub]=value`, times become RFC 3339 in UTC). `sortedKeys` is the first **generic** function you meet:

```go
func sortedKeys[V any](m map[string]V) []string {
```

`[V any]` is a **type parameter**: the function works for a map with string keys and values of any type `V`.
Generics let one function serve many types without giving up type checking. (Go has had them since 1.18.)

`DateTime` and `Time(t)` are how callers give a date: `DateTime` is a string type, and `Time` formats a `time.Time`
as RFC 3339 UTC with milliseconds only when they aren't zero.

## `json.go`

```go
func decodeJSON(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
```

- `any` is Go's name for "a value of any type" (it is the empty interface).
- `UseNumber` makes numbers that land in an `any` become `json.Number` (the number's text) instead of `float64`.
  A `float64` can't hold every amount or every large integer exactly, so the SDK never lets one appear.
- After the value, only white space may follow; extra data is an error.

`encodeJSON` writes compact JSON with HTML escaping off, so `<` stays `<` as the other SDKs send it.

`Params` is `map[string]any`: raw wire fields for the calls that take them. A `nil` value is sent as JSON `null`
(that is how a PATCH clears a field).

`rawObject` is how every model keeps the JSON the API sent:

```go
type rawObject struct {
	raw json.RawMessage
}

func (r rawObject) RawJSON() json.RawMessage { return r.raw }
```

Models **embed** it: a struct lists `rawObject` as a field with no name, and its methods are **promoted**, so
`link.RawJSON()` works on every model. Fields a newer API version adds are kept in `raw` and come back out of
`json.Marshal` unchanged (forward compatibility).

`readModel` and `writeModel` are generic helpers every model's `UnmarshalJSON` and `MarshalJSON` call. The models
use a small trick you will see many times:

```go
func (m *PersonIdentified) UnmarshalJSON(b []byte) error {
	type plain PersonIdentified
	return readModel(b, (*plain)(m), &m.rawObject)
}
```

`type plain PersonIdentified` makes a new type with the same fields but **without the methods**. Decoding into a
`*plain` therefore doesn't call `UnmarshalJSON` again (which would loop for ever).

`String`, `Bool`, `Int`, `Int64` and the generic `Ptr[T]` return a pointer to a value, for optional fields where
"not given" (nil) differs from the zero value: `clikgate.Bool(false)` is "false", nil is "not given".

## `money.go`

```go
type Money string
```

Money is a string type so it can't be made from a `float64` by mistake: `Value: 1500.5` doesn't compile, and
`Value: "1500.50"` does. `MoneyInt` and `MoneyBig` make one from whole numbers. `FormatValue` accepts `Money`,
strings, every integer type and `*big.Int`, checks that the text is a plain non-negative decimal, and refuses
floats with a message that says why. `formatMoney` is the internal version that sets the error's `Param` to the
field's name.

## `logging.go`

The SDK logs through `log/slog`, Go's standard structured logger. Warnings have stable codes
(`WarnQueueFullDropped`, `WarnConfigUnavailable`, …) carried as the attribute `code`.

```go
type minLevelHandler struct {
	min   slog.Level
	inner slog.Handler
}
```

`minLevelHandler` satisfies the `slog.Handler` interface by having its four methods. It wraps the default handler
so that, when the application passes no logger, only warnings and errors are shown.

`logger` is the SDK's own small wrapper. Every call goes through `safely`:

```go
func safely(f func()) {
	defer func() { _ = recover() }()
	f()
}
```

A **panic** is Go's crash: it unwinds the call stack and ends the program unless a deferred function calls
**`recover()`**, which stops it. Here a logger that panics can never break the caller. `WarnOnce` uses a mutex and
a map so each (code, key) warning appears once per client.

## `report.go`

When a goal can't be sent and there is nobody to return an error to (a background batch), the SDK **reports**
it: one error log line plus a call to the application's `OnError` function. What it reports is a `*SendFailure`:

```go
type SendFailure struct {
	Err       *Error
	Operation string
	Events    []EventRef
	Dropped   bool
}
```

`SendFailure` is an error too (it has `Error()`), and it wraps the `*Error` (`Unwrap`), so `errors.Is(err,
ErrQueueFull)` and `errors.As(err, &e)` work on it. `EventRef` names each goal by its key and reference only; the
reference becomes `"[redacted]"` while private mode is or may be on. A `SendFailure` never holds values, metadata,
consent or hashed identifiers.

`callOnError` runs the application's `OnError` inside a deferred `recover()`, so a panic in the application's code
is logged and the SDK carries on.

`noteRefusedGoal` writes one debug line when the API says a goal name isn't set up (`unknown_goal`), with the
goal's name only.

## `config.go`

Your organisation's server SDK settings (`GET /v1/server-sdk/config`): whether private mode is on, the click ID
parameter, and the goals that are set up.

`configCache` loads the config once, keeps it 10 minutes, and after a failure waits 60 seconds before asking
again. One attempt, never retried, at most 5 seconds. When several goroutines ask at once, only one request is
made:

```go
if c.inflight != nil {
	wait := c.inflight
	c.mu.Unlock()
	select {
	case <-wait:
		continue
	case <-ctx.Done():
		return c.peek()
	}
}
done := make(chan struct{})
c.inflight = done
```

The first goroutine makes a channel and stores it; the others wait on that channel. When the request is done,
the first goroutine **closes** the channel (`close(done)`), which wakes every waiter at once, and they read the
fresh value. `chan struct{}` carries no data: it is used only as a signal.

`guardState` decides whether the private-mode guard applies now. In `PrivateOn` it always does, in `PrivateOff`
never, and in `PrivateAuto` it follows the config, **failing closed**: while the config can't be loaded, the guard
is on. `shownReference` redacts references in logs on the same rule.

`semverLess` compares versions so the SDK can warn once when it is below the minimum version the organisation asks
for.

## `guard.go`

The private-mode guard. `privateAllowed` lists, per kind of payload (goal, conversion, identify, reversal, payment
confirmation), the wire fields that may be sent while private mode is on. `guardPayload` refuses the first field
that isn't allowed, in a fixed order (metadata first, then consent, then alphabetical), and the error names the
field, never its value. Nothing is sent.

`set(names ...string) map[string]bool` builds a lookup set: Go has no set type, so a map to `true` is used.

## `goals.go`

The goal API, the heart of the SDK.

`GoalOptions` describes one event. Only `Reference` is required; a field left at its zero value is not sent.

`buildGoalWire` checks the options (SPEC 9.1, step 1) and builds the wire object, a `map[string]any` holding only
the fields that are set. A small closure keeps it short:

```go
setString := func(name, v string) {
	if v != "" {
		wire[name] = v
	}
}
```

Fields in `Extra` are merged last, so a newer API field can be sent before the SDK knows it.

`Client.Goal` is what most code calls:

```go
func (c *Client) Goal(ctx context.Context, key string, opts GoalOptions) error {
	...
	wire, err := buildGoalWire(key, opts)
	if err != nil {
		return c.report(asError(err), OperationGoal, shown, true)
	}
	if c.sendMode == Sync {
		return c.sendGoalNow(ctx, wire, shown)
	}
	return c.queue.enqueue(wire)
}
```

In Background mode it checks the goal, queues it and returns at once, never waiting on the network. In Sync mode
it sends it now. Either way, a failure is reported (`OnError`, log) and also returned, so the caller may look at it
or ignore it.

`GoalsService.Send`, `SendBatch` and `Reverse` are the synchronous calls that return the API's answer.
`SendBatch` checks every event before sending anything and returns the first problem with its `Index` set
(`withIndex` copies the error and sets the index, so the original isn't changed).

`decodeResult[T]` is a generic helper that reads a JSON answer into any model type.

## `queue.go`

The background sender of `Client.Goal`. The long comment at the top of the file explains it; in short:

- `Goal` puts each checked event at the back of a queue and returns.
- **One goroutine** sends them in batches with `POST /v1/goals/events/batch`: when the queue holds a full batch,
  when the flush timer ticks, or when `Flush` or `Close` asks.
- Because there is one goroutine, at most one batch is in flight, so batches leave in queue order.

A **goroutine** is a function running at the same time as the rest of the program, started with the `go` keyword.
Goroutines are cheap (thousands are fine). The queue starts its goroutine with the first goal:

```go
if !q.started {
	q.started = true
	go q.run()
}
```

The goroutine and the rest of the client talk through channels:

```go
wake    chan struct{}      // "a full batch is waiting" (holds at most one signal)
flushes chan chan struct{} // Flush requests; the goroutine closes the channel it receives when done
closing chan struct{}      // closed by Close
done    chan struct{}      // closed when the goroutine has ended
```

- `wake` is a **buffered channel** of size 1 (`make(chan struct{}, 1)`). A send into a full buffered channel would
  block, so `enqueue` uses `select` with a `default` case, which makes the send non-blocking: if a signal is
  already waiting, there is no need for another.

```go
select {
case q.wake <- struct{}{}:
default: // a signal is already waiting
}
```

- `flushes` is a **channel of channels**. `Flush` makes a reply channel, sends it to the goroutine, and waits for
  the goroutine to close it. This is a common Go way to ask a goroutine to do something and wait for the answer.

The goroutine itself is one loop with one `select`:

```go
for {
	select {
	case <-q.closing:
		ticker.Stop()
		q.drain(true)
		return
	case <-ticker.C:
		if q.size() > 0 {
			q.drain(false)
		}
	case <-q.wake:
		q.sendFullBatches()
	case reply := <-q.flushes:
		q.drain(false)
		close(reply)
	}
}
```

The queue's slice of goals is shared between `Goal` callers and the goroutine, so every access holds `q.mu`
(a mutex). The lock is never held during a network call.

`sendBatch` sends one batch and decides what happens on failure:

- a failure worth retrying (network, timeout, 429, a retryable 5xx): each goal's `rounds` count goes up; goals with
  fewer than 3 failed rounds go back to the **front** of the queue, the others are dropped and reported;
- any other failure, or the final drain at `Close`: the whole batch is reported as dropped;
- success: `readBatchAnswer` looks at each item, and reports the ones the API refused. Single items are never
  retried on their own.

`Flush(ctx)` asks the goroutine to try everything queued now and waits, or returns `ctx.Err()` when the context
ends first (the goals stay queued). `Close(ctx)` does two things at the same time, under the one deadline of `ctx`:
it tells the queue's goroutine to send what is left, and it runs the client's other closers (stopping the
signing loop, stopping the messages loop), each in a goroutine of its own. It waits for all of them. When `ctx` ends first it cancels the running
request, the goals that couldn't be sent are reported as dropped, and `Close` returns `ctx.Err()`. A signing
request that is stuck in an application callback can no longer hold the goals back: they are sent while it waits.
`closeOnce` (a `sync.Once`) makes sure the closers start only once; a second `Close` waits for the same
`closersDone` channel.

`nil` from `Close` means everything stopped. When an application's signing callback (`Approve`, `OnDecision`) is
still running past the deadline, the first `Close` returns `ctx.Err()`, and any later `Close` returns an error that
matches `ErrStillRunning` until the callback returns. A messages function that passed its time limit counts too.
`Close` asks `c.stillRunning`, which asks the messages service and the signing loop's `Busy`: an `atomic.Int32` counting the loop's goroutines, read without a lock. (`sync/atomic` types change a number
safely from several goroutines at once.)

`inflight` counts Sync-mode sends in progress, so `Flush` and `Close` wait for them too. It uses a mutex and a
channel that is closed when the count reaches zero, which lets a waiter also watch `ctx.Done()` in a `select`.
(`sync.WaitGroup` can't be waited on with a deadline, which is why this small type exists.)

## `clickids.go`

Click IDs: when someone clicks a Clikgate link, the landing page URL carries `?cgid=clk_…`. This file reads it,
keeps it in a cookie, and finds it again.

`clickIDHelpers` does the work for one parameter name. Its field `param` is a **function**, asked each time, so a
client's helpers follow the organisation's config once it loads:

```go
type clickIDHelpers struct {
	param func() string
}
```

The client passes a **method value**: `clickIDHelpers{param: client.clickIDParam}`. Writing `client.clickIDParam`
without calling it gives a function bound to that client.

`locate` looks in the query string, then the `_cg_<param>` cookie, then the `Clikgate-Click-Id` header; the first
valid ID wins. `cookieValues` reads the Cookie header by hand (instead of `r.Cookie`) so values are decoded exactly
as the web script and the other SDKs do. `cookieLine` writes a `Set-Cookie` value with the attributes in the order
SPEC fixes (not HttpOnly, because the web script reads it). `Context` returns a `VisitorContext`: the click ID, how
it was kept, and the browser engine and platform read from the User-Agent.

`fromPaymentMetadata` finds a click ID inside a payment gateway's webhook (Paystack metadata and custom fields,
Flutterwave meta, Shopify note attributes, …) without reading anything else.

The file ends with the `ClickIDsService` methods (which use the client's parameter) and package-level functions
(`ClickIDFromRequest`, `PersistClickID`, …) that use the default `cgid` and need no client.

## `middleware.go`

```go
func Middleware(client *Client, opts ...MiddlewareOption) func(http.Handler) http.Handler {
```

In Go's `net/http`, an **`http.Handler`** is anything with `ServeHTTP(w, r)`: it answers one request.
**Middleware** is a function that takes a handler and returns a new handler that does something before (or
after) calling the original. Because the signature `func(http.Handler) http.Handler` is the standard one, the
same middleware works with `http.ServeMux`, chi (`r.Use(…)`) and gorilla/mux.

For each request the middleware finds the click ID, writes the cookie when the ID came in the query string, and
stores the ID and the app installation in the request's **context**:

```go
ctx := r.Context()
if id != "" {
	ctx = context.WithValue(ctx, clickIDKey, id)
}
...
next.ServeHTTP(w, r.WithContext(ctx))
```

`context.WithValue` attaches a value to a context. The key has a private type (`type contextKey int`), so no other
package can read or overwrite it by accident. Handlers read the values back with `ClickIDFromContext` and
`InstallationFromContext`.

In `PrivateAuto` mode, the first request starts one background goroutine that loads the config (`warm.Do(func() {
go client.config.get(…) })`), so the organisation's click ID parameter is learned without making any request wait.

`WithPersist` and `WithCookieOptions` are functional options again, this time for the middleware.

## `keep.go`

The `/cg/keep` route: the web script posts the click ID to your own server, which sets a first-party cookie that
lasts longer than one a script sets in Safari. The handler is a `http.HandlerFunc`, an adapter type that turns an
ordinary function into an `http.Handler`.

`keep` decides one request: POST only; the same site only (`Sec-Fetch-Site`, else `Origin` compared with the host);
a body of at most 1024 bytes whose `click_id` and `page_click_id` are the same valid ID; then two cookies (the ID
and the `_cg_kept` marker). Every answer has an empty body, and the input is never logged or echoed.
`io.LimitReader` stops reading after the limit, so a large body can't use memory.

## `installation.go`

The `Clikgate-Installation` header (`<app_id>:<installation_id>`) that the mobile SDKs give your app to send to
your server. `ParseInstallationHeader` returns `nil` for anything that isn't exactly that shape (checked with a
regular expression, at most 128 characters) and never logs the value. `InstallationFromRequest` also refuses a
header sent more than once.

## `identify.go`

`Client.IdentifyUser` tells Clikgate who a person is (`POST /v1/people/identify`): a click, an app installation or
your customer ID. It builds the body from the fields that are set, checks the combinations locally, runs the
private-mode guard, then sends. `Label` is a `*string` because sending `""` on purpose clears a label, which is
different from not sending it.

`PersonIdentified` is the answer model, with the `rawObject` pattern from `json.go`.

## `identity_token.go` and `identity_secrets.go`

Identity tokens prove to Clikgate that a customer ID belongs to the person signed in to your app. They are made on
your server with an HMAC (a keyed hash) and no network call:

```go
func signToken(secret, message string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(message))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
```

Version 1 signs `customerID + "." + issuedAt`; version 2 (when `CustomerSince` is given) signs a longer message
that includes the canonical customer ID and the account date. The comment at the top of the file writes out both
formats.

`createIdentityToken` refuses to run when the program was built for a browser or a phone (`runtime.GOOS` is `js`,
`wasip1`, `android` or `ios`), because an identity secret must never be in an app. `currentGOOS` is a package
variable rather than a direct read of `runtime.GOOS` so tests can change it.

`resolveSecret` picks the secret: the call's `Secret`, else the app's secret from `WithIdentitySecrets` or
`CLIKGATE_IDENTITY_SECRETS`, else `CLIKGATE_IDENTITY_SECRET`. `identity_secrets.go` reads that JSON environment
variable only when a token is made, so a malformed value fails `CreateIdentityToken`, never `New`. The secret,
the token and the customer ID never appear in an error.

## `webhooks.go`

Webhook verification (SPEC 14). Clikgate signs each delivery:

```
Clikgate-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]
hex = HMAC-SHA256(key = the whole secret "whsec_…", message = "<t>." + the raw body)
```

`verifyWebhook` runs the checks in order: the header is present and well formed (`parseSignature`); the time in it
is within the tolerance (5 minutes by default, in either direction), which stops replays of old deliveries; a
`v1` signature matches; the body is a JSON object. The check is in whole seconds: a tolerance with a part of a
second is rounded **up** (500 ms allows 1 s), and a negative tolerance is refused as `invalid_argument` rather than
read as "off" (only 0 turns the check off, for tests).

The signature comparison is **constant-time**:

```go
for _, secret := range secrets {
	expected := []byte(expectedSignature(secret, sig.tText, body))
	for _, candidate := range sig.signatures {
		if hmac.Equal(expected, []byte(candidate)) {
			matched = true
		}
	}
}
```

`hmac.Equal` takes the same time whatever the bytes are, so an attacker can't learn the right signature by
measuring how long a wrong guess takes. The loop also doesn't stop early. Several secrets are accepted while you
rotate your endpoint's secret.

`VerifyWebhook` (package level, real clock), `VerifyWebhookWithOptions` (any tolerance, clock and secrets) and
`client.Webhooks.Verify` (the client's clock) all call the same `verifyWebhook`.

## `webhook_event.go`, `webhook_typed.go`, `event_types.go`

`WebhookEvent` is a verified event. `Type` stays a plain string, so an event type added after this release is never
an error. `event_types.go` lists every type the API sends as string constants (`EventTypeReferralQualified`), plus
`EventTypes()` to get them all.

`webhook_typed.go` adds `AsReferral()`, `AsGoalEvent()`, `AsInstall()` and the other `As…` methods: each reads the
event's `data.object` into a typed model, or returns `nil` for an event of another type. They read the kept raw
JSON, so every digit of every number is exactly as sent.

## `customer_id.go`, `nfc.go`, `nfc_tables.go`, `nfc_gen.go`

Customer IDs have one canonical form everywhere (SPEC 27): Unicode NFC, then trimmed. NFC ("Normalization Form C")
makes the two ways of writing "é" (one code point, or "e" plus a combining accent) the same text.

- `customer_id.go`: `CanonicalCustomerID`, and `CustomerIDWarning`, which says why an ID looks like an email, a
  phone number or a national ID (the SDK only warns; the API decides). The list of white-space characters is
  written out by hand so it never depends on the Go version.
- `nfc.go`: the NFC algorithm (Unicode Standard Annex #15) written out, because Go's standard library has no NFC and
  the module takes no dependencies.
- `nfc_tables.go`: the Unicode data NFC needs, **generated** (its first line says "DO NOT EDIT").
- `nfc_gen.go`: the generator. Its first line is a **build constraint**:

```go
//go:build ignore
```

  which keeps the file out of the package: it is a separate program you run by hand (`go run nfc_gen.go
  -download`). `nfc.go` has a `//go:generate` line, so `go generate` runs it too.

## `ads_hashing.go`

`HashForAds` hashes an email and a phone with SHA-256 on your own server, for ad network matching. The email is
trimmed and lowercased; the phone must carry its country code (the SDK never guesses one).

Lowercasing must give the same bytes as JavaScript's `toLowerCase()` and Python's `lower()`, or the same customer
hashes differently from a Go service and a Node one. Go's `strings.ToLower` differs on two characters, so
`lowerEmail` handles them: `İ` becomes `i` + a combining dot (two characters), and a capital sigma `Σ` becomes
the final form `ς` at the end of a word and `σ` elsewhere. "End of a word" is Unicode's `Final_Sigma` rule
(`finalSigma`): a cased letter before it and none after it, skipping "case-ignorable" characters such as `.` and
accents (`cased`, `caseIgnorable`, built from the `unicode` package's tables). So `ΟΔΟΣ@EXAMPLE.COM` hashes as
`οδος@example.com` in every SDK; the shared case `ads_matching.hash_for_ads.final_sigma` holds every SDK to it. `HashedIdentifiers` has
an `ApplyTo` method that copies the hashes into `GoalOptions`. The input is never in an error message.

## `conversions.go`

The older conversions API (`Create`, `Reverse`). It takes `Params` (raw wire fields), formats `value` as money,
runs the private-mode guard and sends. New integrations use goals.

## `payments.go`, `payment_helpers.go`, `currency.go`

Your server confirms payments it has verified with the gateway (SPEC 22). `PaymentConfirmParams` holds the
confirmation; `buildConfirmWire` checks it in SPEC's order and builds the body. `FromPaystack`, `FromFlutterwave`,
`FromMonnify` and `FromStripe` read the few fields they need from a gateway's verified response
(`payment_helpers.go`) and confirm. The helpers read only the reference, status, amount, currency, time, test flag
and click ID, never the customer's email, phone or card. Amounts are handled as decimal text: dividing by 100 is
done by moving the decimal point, never with floating-point numbers.

`currency.go` turns whole minor units (kobo, cents) into normal units with the currency's ISO 4217 number of
digits (`MinorToAmount(150000, "NGN")` is `"1500.00"`), again on the digits only.

## `links.go`

The link methods (`Create`, `Get`, `Update`, `List`, `Archive`, `Pause`, `Resume`, `QR`, …) and `Clicks.Get`.
They all follow the same shape, through two small helpers:

```go
func callModel[T any](ctx context.Context, c *Client, call *api.Call, reqOpts []RequestOption) (*T, error) {
	res, err := c.do(ctx, call, reqOpts)
	if err != nil {
		return nil, err
	}
	return decodeResult[T](res)
}
```

`requireID` refuses an empty ID before anything is sent. `paramsQuery` turns `Params` into a query string with
keys in alphabetical order, so the same call always makes the same URL.

## `lookups.go`, `known_customers.go`, `referrals.go`, `customers.go`

These are the remaining resources, all built from the same pieces (`api.Call`, `c.req.Do` or `callModel`,
`decodeResult`, `requireID`):

- `lookups.go`: privacy requests, people (search, labels), installs and codes.
- `known_customers.go`: importing the customers you had before Clikgate. `Import` splits a long list into batches of
  the API's size and sums the answers.
- `referrals.go`: referrers, referrals, qualification steps, imports (in batches) and programmes.
- `customers.go`: the Customer Trail and segments. Customer IDs go in request bodies only, never in a URL, so they
  never reach access logs or proxies.

List calls return an `*Iter` (see `pager.go`).

## `pager.go`

Auto-paging lists. A generic type:

```go
type Iter[T any] struct {
	fetch   pageFetcher[T]
	cursor  string
	items   []T
	pos     int
	current T
	done    bool
	err     error
}
```

`Iter[T]` works for any item type: `*Iter[*Link]`, `*Iter[*Referral]`. You use it like this:

```go
it := client.Links.List(clikgate.Params{"status": "active", "limit": 100})
for it.Next(ctx) {
	link := it.Current()
	...
}
if err := it.Err(); err != nil { … }
```

`Next` fetches the next page only when the items already fetched are used up, one request at a time. Go 1.22 has
no "range over a function" loops, so this Next/Current/Err shape is used. `All` returns a function in the shape
newer Go versions can `range` over, for applications on Go 1.23 or newer. `ListPage[T]` is one page, for callers
who page by hand.

## `models_core.go`, `models_links.go`, `models_people.go`, `models_referrals.go`, `models_customers.go`

The answer types: `GoalEvent`, `Link`, `Click`, `Person`, `Referral`, `Customer`, `Segment` and others. Each is a
struct that embeds `rawObject` and has `UnmarshalJSON`/`MarshalJSON` built on `readModel`/`writeModel`. Fields use
**struct tags** like `` `json:"person_id"` ``, which tell `encoding/json` the wire name of each field.

Amounts are `*string` (decimal text) or `int64`/`*int64` (whole minor units), never floats. Where SPEC adds a
field the API doesn't send (a reward side's `amount`, a get-or-create referrer's `created`), the model's
`MarshalJSON` decodes the raw JSON into a map, adds the field and encodes it again. `LinkPage = ListPage[*Link]` is
a type alias for a generic type with its parameter filled in.

## `enums.go` and `enums_gen.go`

`GoalKind`, `GoalStatus` and `Provider` are string types. Their constants (`ProviderPaystack`, …) are generated from
the OpenAPI document into `enums_gen.go`. A value the SDK doesn't know is kept as is: `Provider("newgateway")`
works for a gateway added later.

## `useragent.go`

`userAgent()` builds `clikgate-go/<version> (go <go version>; <os> <arch>)` from `runtime.Version()`,
`runtime.GOOS` and `runtime.GOARCH`. This header is the only thing the SDK tells Clikgate about where it runs: no
telemetry.

## `signing_client.go`

How the client sets up its leased work and message signing.

The client owns a leased-request loop (`internal/lease`) for signing. `setUpLeases` makes it;
`startLeases` starts it once every kind has joined and adds a closer that `Close` runs:

```go
c.closers = append(c.closers, func(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, leaseStopTimeout)
	defer cancel()
	if c.leases.Stop(ctx) != nil {
		c.log.Warn(WarnLeaseStopTimeout, "…")
	}
})
```

A closer gets `Close`'s own `ctx`, so the loop stops within `Close`'s deadline, and at most `leaseStopTimeout`
(5 seconds) after it. `context.WithTimeout(ctx, …)` makes a child context that ends at whichever comes first: the
parent's deadline or its own.

`setUpSigning` fills a `signing.Connection` with the client's request function, API key mode, loggers, clock and
HTTP client, and calls `signing.New`. Without keys, signing is off and joins nothing. With keys, it calls
`made.Join(c.leases)`: signing registers its worker as the kind "signing" on the client's loop. Messages don't
join this loop, whose requests are handled one at a time: they have one of their own (below).

`ConfigError: func(code, message string) error { return configError(code, message, "signing") }` is how signing's
problems come back as `*clikgate.Error` values of kind ConfigurationError, without the `signing` package importing
the root package.

`signingOrganization` reads the organisation ID from the cached config, for a revocation notice.

## `messages.go` and the `messages_*.go` files

`client.Messages`: the messages a business's own server sends for a flow. The rule behind all of it: a contact, a
filled value and a customer's name never leave this server, and never stand in a log line or an error.

- **`messages.go`**: `MessagesService`, the options' checks, and the public methods. `Connect` makes a second
  `lease.Loop`: a slow email provider must not hold up a signature. `close` is the closer `Close` runs.
- **`messages_types.go`**: what an application gives and gets. `Message` and its contents have the methods that make
  every way of printing them show an ID and a channel only.
- **`messages_outcome.go`**: `SendOutcome` and its wire form. A status or code that isn't in the table has none.
- **`messages_tally.go`**: `tally` counts the requests in hand, the places of the connection and the functions left
  running, and lets a goroutine wait for a change with a context. `callApp` runs a function of the application in a
  goroutine of its own with a time limit. Go can't stop a goroutine from outside, so one that doesn't return is left
  behind and counted, and what it returns later is dropped. `context.WithoutCancel` keeps the caller's values but not
  its cancellation: a webhook caller that hangs up must not cut off a send half way.
- **`messages_handle.go`**: one request, step by step: read it, check the mode and the time, take it (once per process),
  the text rules, the values, the contact, then `start`, then the send function. `start` comes last before sending: it is
  the moment Clikgate gives the message to this attempt. Each handling makes a random `attempt_id`; the retries inside
  that one call send the same, another process sends another, so one delivery to two processes is one message. Whatever
  goes wrong after `start` is `failed`, never `retry`, unless the function itself says that nothing was sent.
- **`messages_connection.go`**: the `lease.Kind` of messages. `Lease` is one turn: declare when it is due, wait for a free
  place, ask for as many requests as there are free places. `Handle` starts a goroutine and returns at once. `Refused`
  (the optional `lease.Refuser`) tells a switched-off organisation from a refused API key.
- **`messages_route.go`**: the webhook route. Everything that can be said without the body is said before a byte of it is
  read; the signature is checked over the raw bytes; then the same `handle` as above.

The connectors for providers are functions that return a `SendFunc`; nothing else of this code has to know about them.

---

# Provider connectors (`connectors`)

Each connector checks its options once and returns a `clikgate.SendFunc`. The rule behind all of it: one call for one
message, and `retry` only when it is certain that nothing was sent.

- **`options.go`**: the checks every connector shares. A wrong option is a `ConfigurationError` with the option's name,
  never its value.
- **`contact.go`**: what `OnContact` returned, read as an address, a number or device tokens. Nothing is guessed.
- **`answers.go`**: what an answer means: the shared table, and the note for the log.
- **`http.go`**: the call. `net/http` sends some requests again by itself when a kept connection was lost, which a
  message must never be. So each call has a connection of its own (`DisableKeepAlives`), the request has no `GetBody` (without it
  `net/http` can't send a body twice) and goes straight to the transport, which follows no redirect. `httptrace` tells whether
  a connection was made: before that nothing can have been sent, after it nobody knows.
- **`http2.go`**: Apple's one HTTP/2 connection, kept and dropped after 5 minutes without use. A stream that Apple
  says it never worked on is a `retry`. `net/http` has no error type for it, so its text is read; one that isn't known
  counts as lost, the safe side.
- **`push.go`**: several devices one after another and the one outcome of all; the tokens that are gone; the access
  token that calls share.
- **`fcm.go`, `apns.go`, `email.go` (SendGrid and Brevo), `ses.go`, `sms.go`**: what each provider is sent and
  its own answers.
- **`smtp.go` and `mime.go`**: the conversation with a mail server, step by step, because the outcome depends on the step it
  stopped at (`net/smtp` doesn't say); and the email itself.

---

# The generated layer (`api`)

## `api/call.go`

The contract between "a method that describes a call" and "the code that sends it":

```go
type Call struct {
	Method           string
	Path             string
	RawQuery         string
	Body             any
	IdempotencyKey   string
	Timeout          time.Duration
	MaxRetries       *int
	MaxResponseBytes int64
	AnyStatus        bool
}

type Requester interface {
	Do(ctx context.Context, call *Call) (*Result, error)
}
```

The root package's `requester` satisfies `Requester`. This is **dependency inversion**: the `api` package (and
signing) define the small interface they need, and the client supplies the implementation. That is why there is
one HTTP stack: same headers, retries, idempotency keys and error types whichever layer makes the call.

`MaxResponseBytes` and `AnyStatus` are used by the signing connection: it bounds the size of answers and reads
statuses itself.

`RequestOption` is `func(*Call)`, applied by `Apply`.

## `api/encoding.go`

The hand-written helpers the generated methods share: `Ptr`, `String`, `Int64`, `Bool` (pointers for optional
fields), `pathSegment`, a typed `query` builder (`addString`, `addInt`, `addBool`, …), and the functions that read
answers (`decodeAs[T]`) and write bodies with explicit nulls. They are hand-written so they can be read and tested
on their own.

## The generated files: `api/*_gen.go`

62 files, one per tag of the OpenAPI document (`links_gen.go`, `referrals_gen.go`, …), plus `client_gen.go`
(the `Client` struct with one field per tag) and `models_gen.go` (every request and answer type, by far the largest
file). Each starts with:

```go
// Code generated by server/codegen/generate.mjs from openapi.json. DO NOT EDIT.
```

Go tools recognise this line and treat the file as generated (linters skip it). Every method has the same shape:

```go
func (a *GoalsAPI) CampaignEndGoal(ctx context.Context, campaignID string, opts ...RequestOption) (*EndGoalInfoResponse, error) {
	call := &Call{Method: "GET", Path: "/v1/campaigns/" + pathSegment(campaignID) + "/end-goal"}
	Apply(call, opts)
	res, err := a.r.Do(ctx, call)
	if err != nil {
		return nil, err
	}
	return decodeAs[*EndGoalInfoResponse](res)
}
```

The source hash at the top lets CI check that the files match the OpenAPI document.

---

# Message signing as the application sees it (`signing`)

What message signing is: your own server signs every in-app message before it can be published, and your app shows
only messages your server signed. Clikgate never holds the signing key, so even someone in control of Clikgate
can't publish a message to your users. The SDK turns signing on by itself when signing keys are set.

## `signing/doc.go`

The package comment: what signing is, the four lines an application writes, where the specification is, and a map
of the files. A comment directly above `package signing` becomes the package's documentation (`go doc`).

## `signing/options.go`

`Options` are the options of `clikgate.WithSigning`: the keys (as text or as typed lists), the settings file
(`Rules`) or settings in code (`RulesSettings`), the approval callback, the signing route's request key and allowed
addresses, and test seams.

Many public names here are type aliases of internal types:

```go
type SigningKey = sigcore.SigningKey
type ApprovalCallback = engine.ApprovalCallback
```

This is how a public package hands out types that live in `internal/` packages: the application can use
`signing.SigningKey`, but can't import `sigcore` itself.

`Options` can never print a key. It has every method Go's printing and encoding use, and each one prints only the
names of the options that are set:

```go
func (o Options) String() string {
	return "signing.Options{set: " + strings.Join(o.setNames(), ", ") + "}"
}
func (o Options) GoString() string { return o.String() }
func (o Options) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(o.String())) }
func (o Options) MarshalJSON() ([]byte, error) { … }
func (o Options) LogValue() slog.Value { return slog.StringValue(o.String()) }
```

Each method satisfies one standard interface: `fmt.Stringer` (`%v`), `fmt.GoStringer` (`%#v`), `fmt.Formatter`
(every verb), `json.Marshaler` (`json.Marshal`) and `slog.LogValuer` (log lines). So `fmt.Println(opts)`,
`json.Marshal(opts)` and `slog.Info("x", "opts", opts)` all show `signing.Options{set: Key, Rules}`.

## `signing/signing.go`

`Signing` is `client.Signing`. Its fields are all private, so nothing outside can reach the signer or its keys.

- `New(ctx, options, conn)` checks the options without the network first (`engine.CheckOptions`), then makes the
  signer (`engine.NewSigner`), which reads keys and, for a key in a key vault, reads its public half from the vault
  now. A set-up that can't work is an error here, never later.
- `Join(loop)` is how the client runs signing: it logs the start-up line once per process, makes the signing
  worker and registers it as a kind of work on a loop the client owns. Signing joins one loop at most: a second
  `Join`, or one after `Start` or `Stop`, returns an error. `internal/lease` can only be imported inside this
  module, so code outside it can't make a loop to pass in: only the client calls `Join`.

```go
s.worker = transport.NewWorker(s.signer, s.api, transport.WorkerOptions{SDK: s.conn.SDK})
// …
return loop.Register(s.worker)
```

- `Start` is for signing used without the client: it makes a loop of its own, joins it and starts it, once
  (`startOnce`). After a `Join` it does nothing, so signing never polls twice. `Join` first "uses up" `startOnce`
  with an empty function; `Start` calls the private `join` from inside `startOnce`, because calling `Do` on a
  `sync.Once` from inside that same `Do` would wait for ever (a **deadlock**).
- `Stop(ctx)` stops the loop `Start` made and waits for it, or for `ctx`. The client's loop is the client's to stop.
- `Handler()` is the signing route for serverless backends; `ApprovalsHandler()` is the review page.
- `Revoke` makes a revocation notice signed with the backup key, switches this process to the backup key and sends
  the notice; `SubmitRevocation` sends it again if that failed.
- `String`, `GoString`, `Format`, `MarshalJSON` and `LogValue` show the status (key IDs), never a key.

`mapError` uses `errors.As` to turn the engine's `*engine.ConfigError` into the client's error type; anything else
becomes `signing_unavailable`.

---

# The leased-request loop (`internal/lease`)

## `internal/lease/lease.go`

A **lease** works like this: the SDK asks Clikgate "is there work for me?" with a long poll (the request waits up
to 25 seconds for work). Clikgate answers with a few requests, each lent ("leased") to this process for a short
time. The process decides each one and sends the result back. If it doesn't answer in time, the lease runs out and
Clikgate offers the request to another process. **Every connection goes out from this process: no port is opened.**

The loop knows nothing about what the work is. Each kind of work implements one interface:

```go
type Kind interface {
	Name() string
	Lease(ctx context.Context) ([]Item, error)
	Handle(ctx context.Context, item Item)
	Notices() Notices
}
```

`Loop` owns the pacing, the same for every kind:

- an answer with requests: handle each, then ask again at once;
- an empty answer that came back in under a second: wait a second (no busy loop);
- a failed ask: wait `floor(random × min(30000, 500 × 2^failures))` ms and ask again, for ever; after the third
  failure in a row log one warning. When the asks timed out (the error has a `Timeout() bool` method that says
  so, as `*clikgate.Error` and `net.Error` do), the warning is the kind's `TimedOut` notice ("calls time out")
  rather than `Unreachable` ("can't be reached"), so a timeout is not blamed on the network;
- Clikgate refused the API key (401 or 403): log an error once and ask again once a minute;
- `ErrIdle` (nothing to ask for): ask again in a minute.

`Start` starts one goroutine per registered kind and tracks them with a **`sync.WaitGroup`** (a counter of running
goroutines that you can wait on until it reaches zero):

```go
for _, kind := range l.kinds {
	l.running.Add(1)
	go func(kind Kind) {
		defer l.running.Done()
		l.run(ctx, handling, kind)
	}(kind)
}
```

There are two contexts. `ctx` is for **asking**: the long poll and the waits. `handling` is for **requests in
hand**: `dispatch` passes it to `Handle`. They end at different times (see `Stop`).

`kind` is passed as an argument to the goroutine's function so each goroutine gets its own copy (before Go 1.22 a
loop variable was shared between iterations, and this style is safe on every version).

`Stop` works in two steps. It cancels the asking context at once (a waiting poll ends, a wait ends, and requests
of the last answer not yet started are left for Clikgate to offer again). A request already in hand keeps its
`handling` context, so a signature already made is still sent. Then `Stop` waits for the WaitGroup in a helper
goroutine, so that it can also give up when the caller's `ctx` ends; only then, or when everything returned, does
it end `handling`:

```go
done := make(chan struct{})
go func() {
	l.running.Wait()
	close(done)
}()
select {
case <-done:
	endHandling()
	return nil
case <-ctx.Done():
	endHandling()
	return ctx.Err()
}
```

Before this, `Stop` ended both at once: a request decided a moment before shutdown lost its result, and Clikgate
had the request signed again after the lease ran out.

`dispatch` hands one item to the handler registered for its kind, under the `handling` mutex so requests of every
kind run one after another, and inside a deferred `recover()` so a handler that panics is logged and the loop goes
on. `ask` wraps `Lease` the same way: a panic there counts as a failed ask, and is logged once per run of failures
at error level as `lease_ask_failed` with the panic's type (`%T`, never its value, which could hold part of an
answer), with the stack (`runtime/debug.Stack`) at debug level; it is not blamed on the network. `dispatch` logs a
handler's panic the same way (`lease_handler_failed`). `log` wraps every log line, so a
logging handler of the application's that panics can't end the program from the loop's goroutine either. `StatusError` carries an HTTP status and code so the loop can tell a refused API key from other failures
(`refused` uses `errors.As`).

**Adding a second kind of leased work** means writing a type with `Name`, `Lease`, `Handle` and `Notices`, and
calling `Register` with it before `Start`, on signing's loop, or on a loop of its own when the two must not wait for each
other (as messages do). A kind that also has `Refused(*StatusError)` logs refusals itself. Neither the loop nor the
signing package changes. `TestSigningJoinsALoopNextToAnotherKind` shows it: a made-up second kind and
signing share one loop, and both are asked for work.

## `internal/lease/defaults.go`

The real clock and a locked random source for when no seams are given. The random source shows struct
**embedding** of a mutex:

```go
var source = struct {
	sync.Mutex
	rnd *rand.Rand
}{rnd: rand.New(rand.NewSource(time.Now().UnixNano()))}
```

Because `sync.Mutex` is embedded, `source.Lock()` and `source.Unlock()` work directly on the struct.

---

# Text rules and messages (`internal/textrules`, `internal/sendmsg`, `internal/seam`)

## `internal/textrules`

The text and address rules: what makes a message refused. Every file names the part of the reference it ports.

### `internal/textrules/doc.go`

The package map.

### `internal/textrules/data.go`

The fixed tables (scripts, marks, word lists, top-level domains, …). They are read from `data.json`
and `fold.json`, copies of the vector files built into the program with **`//go:embed`**:

```go
//go:embed data.json
var dataJSON []byte
```

The `//go:embed` line tells the compiler to put the file's bytes into the variable. The program carries the data
inside it, and no file needs to be found at run time. A test fails if a copy differs from the vector file by one
byte, so the tables can only change together with the vectors.

### `internal/textrules/bytes.go`

ASCII lowercase, trimming spaces and tabs, counting code points, spelt out so they never depend on
Go's idea of Unicode.

### `internal/textrules/fold.go`

Folding a text for matching (invisible characters dropped, look-alikes read as the Latin letter or
digit they stand for, lowercased, the digits of every script turned into 0 to 9), setting glued words apart at
their capitals, and a text's direction.

### `internal/textrules/display.go`

The order in which a screen shows a text with right-to-left characters, so every rule reads the
text the way a reader's eye meets it.

### `internal/textrules/words.go`

How a folded text is cut into words, the "readings" of one text, and how word list entries are
prepared and matched. Uses a generic index type with a constraint (`index[T listItem]`): `T` may be any type
that has the methods `listItem` asks for.

### `internal/textrules/blocked.go`

Blocked words and the allowed phrases that excuse them.

### `internal/textrules/requests.go`

Requests for secrets ("send us your PIN"), unless negated, reported, or inside an allowed phrase.

### `internal/textrules/contacts.go`

Phone and account numbers, email and web addresses, social media names written in a text, while
telling dates, times and amounts apart from phone numbers.

### `internal/textrules/placeholders.go`

Placeholders (`{name}`) and the value word lists.

### `internal/textrules/values.go`

Whether an app may put a value it got at delivery into a signed text.

### `internal/textrules/address.go`

One strict reader for web addresses, app paths and app links, and domain patterns. Only a narrow,
unambiguous form is accepted; anything else is refused, never repaired. Results use a small generic type
`Read[T]` (`OK`, `Value`, `Problem`).

### `internal/textrules/reasons.go`

Why a request isn't signed: each reason has a fixed code and one plain sentence. The sentences are
part of the contract and the vectors check them word for word.

## `internal/sendmsg`

Everything about a send request that needs no network: reading one, filling it, reading a lease answer.

- **`fill.go`** fills variables in one pass over the content; a value is never read as a variable. A value that holds a
  link counts as missing, and so do values that make one together or with the text beside them. To find those, the
  filled content is read again after each value that was taken away, at most 20 times. Still not settled then: every text
  value counts as missing. In HTML two more things come first: a `<` or `&` that the team wrote right before a variable is
  escaped, so that no value finishes it, and a text that stands anywhere but between tags, in a comment or in a quoted `alt` or
  `title` counts as missing, as does a value in a comment that could end it (`--`, or a `-` at one of its ends).
- **`html.go`** reads HTML the way a mail program does, far enough to know which text a reader sees as one piece. The
  signing rules use it too.

## `internal/seam`

What packages of this module need from each other and applications must not have. Each is a variable or a context value
that one package sets and another uses, so that neither has to import the other.

- **`seam.go`**: one turn of the messages connection, for the conformance runner.
- **`note.go`**: the note a connector leaves about its outcome (`twilio: 400 21610`), for the log. It travels with the
  context of the send function, so that `SendOutcome` stays a plain value that `==` compares. A note that doesn't have the
  fixed shape is dropped, so a provider's text can't reach the log by this way.
- **`aws.go`**: AWS signatures and credentials, which the key vaults already have, for the Amazon SES connector.

---

# The signing internals (`signing/internal/...`)

These packages are a port of the signing reference implementation in TypeScript (`server/signing/src`). They
behave exactly as it does, and the shared vector files in `server/conformance/vectors/signing` are run against them
in their tests. Each package's `doc.go` maps its files to the TypeScript files they port.

Two rules run through all of them:

- **Nothing asks Go about Unicode or JSON where Go's answer could differ from the reference.** The text rules use
  tables (no `unicode` package, no `strings.ToLower`); JSON is read with a reader written for the purpose.
- **Nothing prints a key.** Every type that holds a key or a secret keeps it inside a closure in a private field
  (a pointer is not enough: `fmt` follows one pointer for `%s`, `%x` and similar verbs) and shows only key IDs when
  printed, logged or encoded.

## `signing/internal/sigcore`

The parts every signer and every check share; no network, no settings.

### `signing/internal/sigcore/doc.go`

The package map.

### `signing/internal/sigcore/bytes.go`

Base32 (keys), base64url (signatures), hex, strict UTF-8 checks, SHA-256, HMAC, and
`ConstantTimeEqual`. Also text helpers the specification defines itself (length in code points, ASCII-only
lowercasing). The comment explains how Go's UTF-8 strings map to the reference's UTF-16 strings.

### `signing/internal/sigcore/canonical.go`

Canonical JSON, the one byte form of every signed document. `Canonicalize` writes it;
`ParseCanonical` accepts exactly what `Canonicalize` can produce and nothing else, so the text the rules checked
is byte for byte the text that is signed and that the phone reads. Object keys are sorted by UTF-16 code units
(`compareUTF16`), as the reference sorts them.

### `signing/internal/sigcore/json.go`

`ParseJSON`, a JSON reader "by value" for signing requests and lease answers. Go's `encoding/json`
answers differently from the reference on a few points (duplicate keys, `1.0` versus `1`, a byte order mark,
invalid UTF-8), so it isn't used here. Numbers read by this reader are `float64`, as in JavaScript;
`JSONInteger` turns them into whole numbers within a checked range.

### `signing/internal/sigcore/keys.go`

Keys as text (`cgsk_<role>_…` secret, `cgpk_<role>_…` public) with a checksum, key IDs, and
`SigningKey`, the interface every key implements (`PublicKey`, `Source`, `Sign`). A `SecretKey` keeps its bytes
in a closure behind a pointer (`material *secretMaterial`, whose `get` returns them; `sealMaterial` makes it) and has `String`, `GoString`, `Format` and `MarshalJSON` that show
only role, algorithm and key ID. Only Go's own crypto is used (`crypto/ed25519`, `crypto/ecdsa`, `crypto/ecdh`).

### `signing/internal/sigcore/signature.go`

What a key signs. A key never signs a document directly: it signs a short "signing input" naming
the purpose, the key ID and the document's SHA-256. The input is about 120 bytes, so a key vault only ever sees a
digest, never message content. `SignDocument` checks every signature against the public key before it is used.
It also converts ECDSA signatures between DER (as vaults answer) and R‖S (as signatures travel).

### `signing/internal/sigcore/document.go`

The documents that get signed (message documents, revocation notices, setup checks), read from
canonical text with their exact shape.

### `signing/internal/sigcore/vault.go`

The parts of key vault support that need no network: reading `gcp-kms://`, `aws-kms://` and
`azure-kv://` references, reading a public key in SubjectPublicKeyInfo form, and `NewVaultSigningKey`, which turns
a vault's sign call into a `SigningKey`.

## `signing/internal/engine`

The decision-maker. It does no networking of its own: approval's HTTP calls go through a `Fetcher` interface it is
handed, and vault keys come from a `VaultLoader` it is handed.

### `signing/internal/engine/doc.go`

The package map.

### `signing/internal/engine/errors.go`

`ConfigError` (a set-up problem, with a code) and `UnavailableError` (a key that can't sign right
now, such as a vault that is down).

### `signing/internal/engine/logger.go`

The `Logger` interface the signer writes to (`Info`, `Warn`, `Error`, `Debug` with `Fields`), and a
`log/slog` implementation. Fields always carry a `code`; never a key or message text.

### `signing/internal/engine/redact.go`

`Redact` and `RedactKeys` take anything that looks like a key out of a message before it is raised
or logged.

### `signing/internal/engine/keys.go`

`KeyInput` (a key option as text or as an own `SigningKey`) and `Secret` (the request key). Both keep
their value in `hidden`, whose text sits in a closure (`get`), and print as `Secret(…)` or key IDs only. `SplitKeyList` splits a text of several
keys. The "slots" (live, backup, test) and which roles fit which slot are here, and `vaultKey` loads a key vault
reference through the `VaultLoader`.

### `signing/internal/engine/yaml.go`

A strict reader for the subset of YAML the settings file uses. YAML libraries disagree with each other
(`no`, `on`, `010`), so nothing is left to a library: anything outside the subset stops the load with the line
number. Inside this file, a failure **panics** with a `*RulesError` and `parseYAML` **recovers** it and returns
it as an error. This keeps each check one line long, like the reference's `throw`; no panic leaves the file.

### `signing/internal/engine/rules_file.go`

The schema of the settings (`Rules`, `WebRules`, `ApprovalRules`, `Limits`, …), read from the
YAML file or from settings given in code. An unknown setting stops the load. `readList[T]` and `listOr[T]` are
generic helpers that read a list of any element type.

### `signing/internal/engine/rules.go`

`CheckMessage`, the checks a message document goes through before it is signed. A document is always
walked in canonical key order, never in Go's map order (Go deliberately randomises map order), so every port
finds the same reasons in the same order. A check stops when it holds as many reasons as an answer carries, by
panicking with `enough{}`, which `CheckMessage` recovers.

### `signing/internal/engine/request.go`

Signing requests and answers (`Request`, `Response`, `ReadRequest`), the signing route's request key
signature (`CheckRequestSignature`, an HMAC with a 5-minute window), and IP address ranges for the route's
allow-list (`ReadAddressRange`, `ClientAddress`, which reads `X-Forwarded-For` behind a known number of proxies).

### `signing/internal/engine/verify.go`

What an app does with a signed message, written out as the reference check (`VerifyMessage`,
`AcceptRevocation`). Nothing here signs; the vectors hold the mobile SDKs and this code to the same answers.

### `signing/internal/engine/approval.go`

Approval mode. A request waits until a person in the organisation's own system says yes. The
signer keeps nothing between requests: what it must remember travels in tokens it signs with its own key
(`MakeToken`, `ReadToken`), which Clikgate stores and sends back but can't make or change. Every decision names
the exact documents it is for (`documents_sha256`), so an approval can't be reused for other documents. Also the
approval webhook signature, review links and chat text.

### `signing/internal/engine/fetch.go`

The `Fetcher` interface (one HTTP call with a whole-call deadline and an answer size limit, never
following redirects) and a small standard-library implementation. `FetcherFunc` lets a plain function act as a
`Fetcher`, the same adapter idea as `http.HandlerFunc`.

### `signing/internal/engine/engine.go`

The `Signer`. `NewSigner` loads keys, rules and settings; `Handle` is the one decision every request
goes through, whichever way it arrived:

```go
func (s *Signer) Handle(ctx context.Context, value any, options HandleOptions) (*Response, error) {
	read := ReadRequest(value)
	if !read.OK {
		response := refuse(s, read.ID, read.Reason)
		s.record(nil, response)
		return response, nil
	}
	response, err := s.decide(ctx, read.Request, options)
	...
```

`decide` checks, in order: the request hasn't expired, the organisation matches, the mode is one this server
serves, the publisher is allowed, the hourly limit, then every document (`checkDocuments`), then that a key for
the mode is loaded (or was revoked), then approval when the settings ask for it, and finally signs. `record`
calls the application's `OnDecision` with a `DecisionRecord` (never message text). The signer's small memories
(revoked key IDs, the hourly limit, approval links sent) are guarded by one mutex. `Revoke` makes a revocation
notice. The keys come from one place only, the first that has any: the options in code, the settings file's
`keys`, then the environment (`KeysFrom` says which).

## `signing/internal/vault`

Signing with keys that never leave a key vault. Each vault is called through its REST API with the standard
library only, no cloud client libraries.

### `signing/internal/vault/doc.go`

What every adapter does (read the public half once, send only the signing input or its SHA-256, HTTPS
only, one deadline per call, a size limit on answers, tokens never in a URL).

### `signing/internal/vault/options.go`

`Options`, the seams (HTTP, environment, clock, file reading) and your own credentials if you want
to pass them. `Doer` is a one-method interface that `*http.Client` already satisfies.

### `signing/internal/vault/resolver.go`

`Resolver` turns a reference into a `SigningKey`, sharing one sign-in per vault (and per AWS region
or Azure resource) among all its keys.

### `signing/internal/vault/cache.go`

`tokenCache[T]`, a generic cache for an access token or AWS credentials, renewed shortly before it
expires. Its lock is a channel with one slot, not a mutex:

```go
select {
case c.lock <- struct{}{}:
case <-ctx.Done():
	return zero, vaultError("the sign-in for the key vault was stopped")
}
defer func() { <-c.lock }()
```

Sending into the one-slot channel takes the lock; receiving gives it back. Unlike `sync.Mutex`, waiting for it can
be abandoned when the context ends.

### `signing/internal/vault/gcp.go`

Google Cloud KMS. Signs in with a service account file (making a signed JWT itself) or the metadata
server.

### `signing/internal/vault/aws.go`

AWS KMS. Requests are signed with AWS Signature Version 4, written by hand. Credentials come from the
environment, a web identity token, the container credentials address or the instance metadata service.

### `signing/internal/vault/azure.go`

Azure Key Vault and Managed HSM (P-256 keys only), with a managed identity, a workload identity token
or a client secret.

### `signing/internal/vault/connectors.go`

Lends the AWS signature and the search for credentials to the Amazon SES connector, through `internal/seam`.

### `signing/internal/vault/shared.go`

What every call does (one deadline, a bounded answer) and a few JavaScript behaviours the adapters
need and Go lacks (`encodeURIComponent`, form encoding, `trim`, `Number(text)`).

## `signing/internal/transport`

How requests reach the signer and how answers leave.

### `signing/internal/transport/doc.go`

The package map.

### `signing/internal/transport/api.go`

The calls to Clikgate's signing API (lease, result, get request, approval, revocation), defined as an
`API` interface so tests can stand in for it. The real one sends through the SDK's own request function with no
retries (the loop decides when to ask again), one deadline per call and a size bound on every answer. The lease
call may wait as long as it asked to plus 10 seconds, and is marked `LongPoll`, so an application's own
`http.Client.Timeout` doesn't cut it. No call sends an `Idempotency-Key` (`NoIdempotencyKey`). `ReadLeaseAnswer`
reads a lease answer strictly; an answer nobody can read counts as a failed poll, so the loop backs off.

### `signing/internal/transport/worker.go`

`Worker`, signing's kind of leased work. It satisfies `lease.Kind`: `Lease` asks for up to 4
requests (waiting up to 25 s) for the modes it has keys for; `Handle` has the signer decide and sends the answer
with the lease ID. A key that can't sign sends nothing: Clikgate offers the request again when the lease runs
out. When the request's ctx ended before the answer was sent (the client's `Close` ran out of time), `Handle` logs
the warning `signing_result_not_sent`; any other failure to send is `signing_result_failed`. `Notices` gives the
loop its lines, including `signing_connection_timeout` for asks that timed out. It never takes Clikgate's word about which modes this server serves: with a test API key it only signs Test
requests.

### `signing/internal/transport/route.go`

The signing route, for backends that can't keep a connection open. In order: POST only; signing on
(else 503 `signing_off`); a request key set; the caller's address on the allow-list when there is one; a
`Clikgate-Signature` header; a body of at most 4 MiB; the header is the request key's signature of the body,
made within 5 minutes; the body is JSON. `ServeRoute` answers everything it can **before reading a byte of the
body**, so nobody without the request key can make the server read four megabytes. `handleSafely` turns a panic
in the signer into a 500 answer with named results and a deferred `recover()`:

```go
func handleSafely(ctx context.Context, signer *engine.Signer, value any) (response *engine.Response, err error) {
	defer func() {
		if recover() != nil {
			response, err = nil, errInternal
		}
	}()
	return signer.Handle(ctx, value, engine.HandleOptions{})
}
```

Because the results are **named** (`response`, `err`), the deferred function can change what the function
returns after a panic.

### `signing/internal/transport/page.go`

The review page an approver opens from an approval link. It is served by your own server, shows
everything that would be signed, and turns the decision into a token. Opening the link never decides anything:
only the form's POST does, so link previews and scanners are harmless. If something can't be shown (an image that
can't be fetched), the page offers no approval. HTML is escaped with a `strings.NewReplacer`.

### `signing/internal/transport/sdk.go`

What the SDK hands the signer from the client: a logger over the client's `slog` loggers, a `Fetcher`
over the client's `*http.Client` (a copy that never follows redirects), and `AnnounceOnce`, which logs the
start-up line once per process.

---

# Test helpers and tools (`internal/...`)

## `internal/conformance` (`main.go`, `mock.go`, `runcase.go`, `steps.go`, `resources.go`, `args.go`, `scan.go`)

The Go runner of the shared conformance suite. Every Clikgate server SDK runs the same cases
(`server/conformance/cases/*.json`, 660 cases in 20 files) against the same mock server, and the mock's judge
(`server/conformance/mock-server/judge.mjs`) decides pass or fail. That is how the SDKs in every language are held
to one behaviour.

- `main.go`: the command (`go run ./internal/conformance`). It starts the mock (a Node script) as a child process,
  runs every case listed for Go, and scans everything for secrets.
- `mock.go`: starting the mock and talking to its control API.
- `runcase.go`: one case: a client built with test seams (a `fakeClock` whose `Sleep` records the wait and returns
  at once, the random numbers the case lists, a log handler that captures every line), the steps, and the outcome sent to the
  judge.
- `steps.go` and `resources.go`: the step vocabulary: each step name ("goals.send", "links.create", …) calls the
  matching SDK method.
- `args.go`: reading step arguments into Go values (`{"$decimal": …}` becomes `clikgate.Money`, and so on).
- `scan.go`: the secret scan of everything the SDK logged, reported or returned during the run, plus the personal
  values each case sent (customer IDs, emails). `-scan-file` scans saved test output instead.

## `internal/logscan/logscan.go`

`Scan` looks through text line by line for API keys (including ones with `_` right after the prefix), mobile SDK,
site and setup keys (`cg_sdk_`, `cg_site_`, `cg_cli_`), webhook secrets, signing and request keys, a key body
parted from its prefix, identity secrets, key vault credentials (AWS access key IDs, Vault tokens, Azure client
secrets, PEM private keys, bearer tokens and `Authorization` headers, secret settings with a value), customer IDs
written as a field, email addresses, click IDs, hashed identifiers and identity tokens (regular expressions in
`Rules`), and for exact values a test used. More rules catch an `Authorization` header with any scheme (`Basic`
too), a URL with a password (`scheme://user:password@host`), an AWS secret key named in any spelling, a JSON Web
Token, and `password=`, `token=`, `secret=` and similar settings with a value. A finding names the rule and the line, never the value, so the report
itself can't leak.

`Collector` and `Main` take it into the tests of the signing, transport, engine and lease packages and the root
package's signing tests. Each of those packages has a `logscan_main_test.go` with a **`TestMain`**: a function Go
runs instead of running the tests directly. It runs them (`m.Run()`), then scans everything the package's test
loggers wrote (each test logger also writes to `collected`), and fails the package on any finding. So signing's
log lines are held to the scanner too, not only to a few hand-written checks.

## `internal/frameworktest` (`doc.go`, `routers_test.go`, its own `go.mod`)

Checks that the middleware works inside chi and gorilla/mux: the click ID and installation reach the handler, and
the router's own path parameters still work. It is a **separate module** (its own `go.mod` with a `replace` line
pointing at `../..`), so the routers are dependencies of this test module only and never of the SDK.

---

# The examples (`examples/`)

## `examples/quickstart/main.go`

The README's quick start: make a client from `CLIKGATE_API_KEY`, `defer client.Close(ctx)`, send one goal.
`package main` with a `func main()` makes a program rather than a library.

## `examples/nethttp/main.go` and `main_test.go`

A small web server that shows the whole flow with `net/http`: capture (middleware), save (the click ID with your
record), goal (`client.Goal` in Background mode), webhook (verified over the raw bytes), plus `/cg/keep`. It stops
cleanly on Ctrl-C:

```go
ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
defer stop()
go func() {
	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
	_ = client.Close(shutdownCtx)
}()
```

`signal.NotifyContext` gives a context that ends when the process receives one of the signals. The routes are built
in `newHandler`, separate from `main`, so `main_test.go` can run the whole flow against a fake Clikgate API made
with `httptest.NewServer`.

## `examples/messages/sms`, `examples/messages/smtp` and `examples/messages/connectors`

Servers that send a flow's messages: one through an SMS gateway with a small JSON API, one through a mail server, with an
unsubscribe page, and one through ready-made connectors. The first two show the one decision a send function has to get right: `OutcomeRetry` only when the
connection was never made or the provider itself said no, an error (so `failed`) when a connection was lost after that.

---

# The test files, grouped

Tests in Go live next to the code in files ending in `_test.go`, in functions named `TestXxx(t *testing.T)`.
`go test ./...` finds and runs them. A test file in `package clikgate` can test private functions; one in
`package clikgate_test` sees only the public API, like an application would.

- **Root package**: `queue_test.go` (batching, ordering, re-queueing, three rounds, queue full, Flush and Close with
  deadlines), `resources_test.go`, `payments_test.go`, `identity_token_test.go`, `customer_id_test.go`,
  `messages_test.go` (messages against a stand-in for Clikgate: the connection, the route, every way a function can end),
  `webhook_typed_test.go`, `optional_fields_test.go`, `helpers_test.go` and `helpers_more_test.go` (small helpers
  and shared fakes), `api_client_test.go` (the generated layer through `clikgate.New`), `signing_client_test.go`
  (signing set up through the client).
- **`conformance_harness_test.go` and `conformance_resources_test.go`**: a small in-package runner for the shared
  conformance cases. It serves each case's scripted answers from an `httptest` server and checks expectations the
  way the judge does, for the cases whose steps it knows (not those of messages), without Node. The full runner is `internal/conformance`.
- **Vector tests** (`signing/internal/*/vectors_test.go`, and the root tests for customer IDs, identity tokens and
  payment helpers): read the shared vector files from `server/conformance/vectors/` and check every entry. The same
  files are checked by every other SDK.
- **`api/api_test.go`**: the generated layer with a fake `Requester`.
- **Signing packages**: `engine_test.go`, `approval_test.go`, `fetch_test.go`, `core_test.go`, `reasons_test.go`,
  `page_test.go`, `worker_test.go`, `adapters_test.go` (each vault against a fake server), `shared_test.go`,
  `signing/signing_test.go`, plus `helpers_test.go` files with shared fakes.
- **`connectors/vectors_test.go`** reads the shared cases for connectors: what is sent, and what each answer means.
  **`connectors/transport_test.go`** has what cases can't say: lost and kept connections, HTTP/2, TLS, mail server conversations,
  all against servers on this machine.
- **`internal/lease/lease_test.go`**: the pacing rules with a fake clock: backoff, the one-second floor, the
  refused-key wait, Stop with a deadline, a handler that panics.
- **`internal/logscan/logscan_test.go`** and **`internal/conformance/conformance_test.go`**.
- **`examples/nethttp/main_test.go`**: the example run end to end.

Failure messages in these tests name the case, never the value, because the test data holds secrets on purpose.

---

# The important flows, end to end

## A goal in Background mode

1. The application calls `client.Goal(ctx, "account_opened", clikgate.GoalOptions{Reference: "APP-55231", …})`.
2. `Goal` (`goals.go`) checks the client isn't closed and builds the wire object with `buildGoalWire`. A bad key,
   reference, provider or hash fails here: the failure is reported (`report.go`: one error log line, `OnError`)
   and returned. Nothing is sent.
3. `queue.enqueue` (`queue.go`) takes the lock, appends the goal, starts the sender goroutine if this is the first
   goal, and releases the lock. If the queue now holds a full batch it sends a non-blocking signal on `wake`.
   `Goal` returns `nil`. The application's request was never slowed by the network.
4. The goroutine wakes on `wake` (a full batch), on the ticker (every flush interval, default 1 second), or on a
   Flush request. It takes up to `batchSize` goals (default 100) from the front of the queue.
5. `sendBatch` resolves the private-mode guard (in `PrivateAuto` this may load the config, from the goroutine, so
   `Goal` itself never waits for it), logs config warnings, and runs the guard on each goal. A refused goal is
   reported and left out.
6. It sends `POST /v1/goals/events/batch` through `requester.Do`: headers, a new Idempotency-Key, and up to
   `maxRetries` retries (default 3) with full-jitter backoff or `Retry-After`.
7. On success, `readBatchAnswer` reports each item the API refused. Items are never retried alone; a duplicate is a
   success.
8. On a failure worth retrying, the whole batch goes back to the front of the queue (order kept) and each goal's
   round count goes up. After its third failed round a goal is dropped and reported with `Dropped: true`. Any
   other failure drops and reports the batch at once.
9. `OnError` receives a `*SendFailure` naming the goals (key and reference, the reference redacted while private
   mode may be on), the error's class, code and request ID, and whether they were dropped.

## Flush and Close with deadlines

- `Flush(ctx)` sends the goroutine a reply channel on `flushes` and waits for it to be closed, then waits for
  Sync-mode sends in flight. The goroutine tries every goal queued at that moment once; goals that fail with a
  retryable error go back in the queue. If `ctx` ends first, `Flush` returns `ctx.Err()` and the goals stay queued.
  Call it before a serverless function returns.
- `Close(ctx)` starts the closers once, in their own goroutine (stopping the signing connection, which lets a
  request in hand send its result), and at the same time marks the queue closed (later `Goal` calls fail with
  `client_closed`) and closes `closing`. It waits for both under the one deadline of `ctx`. The goroutine does a final drain in which nothing goes back in the queue:
  what can't be sent is reported as dropped. If `ctx` ends first, `Close` cancels the goroutine's context (`q.cancel()`),
  which stops the request in flight; the drain then reports everything left as dropped, and `Close` returns
  `ctx.Err()`. Calling `Close` again is safe.

## A full queue

The queue holds at most `maxQueueSize` goals (default 10,000, the figure of SPEC section 3; `WithMaxQueueSize`
changes it). The queue lives in memory, so a bigger queue means more goals are at risk if the server crashes
before they're sent; a normal stop calls `Close`, which sends them. When a new goal arrives and the queue is full, the
**oldest** goal is dropped to make room and the new one is queued. The SDK logs the warning `queue_full_dropped`,
reports the dropped goal to `OnError` with code `queue_full`, and `Goal` returns that failure, so
`errors.Is(err, clikgate.ErrQueueFull)` is true. Nothing is dropped silently. The error is about the **oldest**
goal, and its message says so: "the oldest queued goal was dropped to make room. The goal you passed was queued;
don't send it again." Otherwise a caller might send the goal it passed again, and never the one that was lost. The
README and SPEC say it in one sentence: "Don't retry Goal on queue_full. The goal you passed is already queued; an older one was dropped." An accidental retry is still safe: Clikgate counts a goal once per
organisation, goal and reference, so sending the same `Reference` again never counts it twice. The
default is the constant `defaultMaxQueueSize` in `client.go`, one line to change.

Dropping the oldest, the warning and the `OnError` report are what every Clikgate server SDK does (the shared case
`goals.background.queue_full` checks all three). Returning the same failure from `Goal` is the one Go-only part,
written down in SPEC section 9: Go reports failures as return values, so `Goal` says what `OnError` says.
`TestQueueFullDropsOldest` checks the return value, the warning and the `OnError` report together, then retries the
passed goal with the same `Reference`: it is sent, and the server's duplicate `200` answer (the shared case
`goals.send.duplicate_200`) is a success, never an error or an `OnError` report.

## A synchronous call through the request pipeline

Take `client.Links.Get(ctx, "lnk_…")`:

1. `links.go` checks the ID is not empty (`requireID`), builds `&api.Call{Method: "GET", Path: "/v1/links/" +
   pathSegment(id)}` and calls `callModel[Link]`.
2. `callModel` applies the per-call options (`WithRequestTimeout`, `WithRequestMaxRetries`) and calls
   `c.req.Do(ctx, call)`.
3. `requester.Do` sends the request with its own per-attempt deadline. A network failure, a timeout, or a 429, 500,
   502, 503 or 504 is retried after a backoff; anything else is final.
4. A 2xx answer is read into a `*Link` by `decodeResult` (numbers as `json.Number`, the raw JSON kept). Any other
   answer becomes an `*Error` through `errorFromResponse`: the class from the status, the code, message and param
   from the error envelope, the request ID, and `RetryAfter` on 429 and 5xx.
5. The caller checks `err`, and uses `errors.Is(err, clikgate.ErrNotFound)` or `errors.As(err, &e)` to look closer.
   A cancelled context gives a `NetworkError` with code `cancelled`; a passed deadline a `TimeoutError`; both still
   match `errors.Is(err, context.Canceled)` or `context.DeadlineExceeded`.

The generated `client.API.…` methods take exactly the same path from step 2.

## The private-mode guard

Private mode is an organisation setting: Clikgate stores no personal data beyond what is needed. The SDK enforces it
**before sending**, so personal data never leaves your server.

1. `guardState(ctx)` (`config.go`): `PrivateOn` means the guard applies; `PrivateOff` means it doesn't (Clikgate
   still enforces the setting itself); `PrivateAuto` asks the config cache. If the config can't be loaded, the guard
   applies (fail closed).
2. `guardPayload(kind, wire)` (`guard.go`) compares the wire fields with the allowed list for that kind of payload
   and refuses the first field that isn't allowed, with a `PrivateModeFieldRejectedError` that names the field, never
   the value.
3. While private mode is or may be on, references are shown as `"[redacted]"` in logs and in `OnError`.

## The click ID middleware and cookie

1. A visitor arrives at `https://shop.example/?cgid=clk_…`.
2. `clikgate.Middleware(client)` finds the ID (query, then cookie `_cg_cgid`, then the `Clikgate-Click-Id` header;
   invalid values are skipped).
3. Because it came in the query string, it writes `_cg_cgid=clk_…; Path=/; Max-Age=…; SameSite=Lax; Secure` (Secure
   when the request came over HTTPS) and the `_cg_kept=s` marker. Last click wins.
4. It stores the ID in the request's context. Your handler reads it with `clikgate.ClickIDFromContext(r.Context())`
   and saves it with your own record.
5. Later, the goal carries the saved click ID. `client.ClickIDs.Context(r).ApplyTo(&opts)` also adds how the ID
   was kept and the browser engine and platform.
6. For Safari, the web script can post the ID to `/cg/keep` (`keep.go`), which checks the origin and sets the
   same cookie from your server.

## Webhook verification

1. Read the raw body (`io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))`). The bytes must be exactly as
   received: re-encoding parsed JSON would change them. `http.MaxBytesReader` fails a body over 1 MiB (answer 413)
   instead of cutting it short the way `io.LimitReader` does; a cut body would fail as `no_matching_signature`
   and Clikgate would send it again and again. The examples take POST only (`"POST /webhooks/clikgate"`).
2. `clikgate.VerifyWebhook(body, r.Header.Get(clikgate.SignatureHeader), secret)`.
3. The SDK parses `t=` and every `v1=`, checks `t` is within 5 minutes of now in either direction (replay
   protection; the time is inside the signed message, so it can't be changed), computes
   `HMAC-SHA256(secret, t + "." + body)` and compares it in constant time with every `v1`.
4. Then it checks the body is a JSON object and returns the event. Each failure is a
   `SignatureVerificationError` with a code (`missing_signature`, `malformed_signature`,
   `timestamp_outside_tolerance`, `no_matching_signature`, `invalid_payload`).
5. Delivery is at least once: dedupe on `event.ID`.

## Identity tokens

1. After your own sign-in check, your server calls `client.CreateIdentityToken(user.ID, opts)`.
2. The SDK refuses if the program was built for a browser or phone, checks the customer ID (1 to 255 characters),
   picks the secret (option, app's secret, single secret, environment), and computes the HMAC.
3. With `CustomerSince` it makes a version 2 token that also signs the canonical customer ID and the account date,
   so Clikgate can tell an existing customer from a new one.
4. Your sign-in response returns the token; the app passes it to the mobile SDK. No network call is made, and the
   secret, token and customer ID never appear in a message.

## Message signing

1. **Keys.** `clikgate.New` calls `setUpSigning`. Keys come from one place, the first that has any: the
   `signing.Options` in code, the settings file's `keys`, or the environment (`CLIKGATE_SIGNING_KEY`,
   `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY`). With none, signing is off: no goroutine, no
   connection. A key that can't be used (wrong slot, not listed, vault unreachable) is a ConfigurationError of `New`.
2. **Start.** `Signing.Join` logs the start-up line once per process, makes a `transport.Worker` and registers it
   as the kind "signing" on the client's `lease.Loop`; the client then starts the loop: one goroutine.
3. **Leasing.** The goroutine calls `Worker.Lease`, which posts to `/v1/signing/requests/lease` through the
   client's own `requester.Do` (the same API key, base URL, proxy and User-Agent), with no retries, a timeout of
   the wait plus 10 seconds, and a bound on the answer's size. The request waits up to 25 seconds for work. The
   answer brings up to 4 requests and any revoked key IDs.
4. **Deciding.** For each request the loop calls `Worker.Handle` (one at a time). The worker has
   `engine.Signer.Handle` decide: read the request strictly, check expiry, organisation, mode, publisher, hourly
   limit, every document against the rules, then approval if the settings ask for it, then sign with the mode's
   keys. Signing makes the short signing input and signs it in memory or in the vault.
5. **Answering.** The worker posts the answer to `/v1/signing/requests/<id>/result` with the lease ID. If the
   answer can't be sent, Clikgate offers the request again when the lease runs out.
6. **Pacing.** The loop asks again at once after work, waits at least a second after an empty quick answer, backs
   off with full jitter (up to 30 s) after failures, and waits a minute after a refused API key.
7. **Stopping.** `client.Close` runs the loop's closer while the goal queue drains, under `Close`'s deadline:
   `Loop.Stop` cancels the asking (a waiting poll ends at once), lets a request in hand finish and send its result,
   and waits up to 5 seconds (or less, if `Close`'s deadline comes first). A loop that didn't stop in time is logged
   as `lease_stop_timeout`.
8. **No port is opened.** Every connection goes out from your server. Backends that can't keep a connection (such
   as serverless functions) mount `client.Signing.Handler()` instead: the signing route, where Clikgate posts each
   request signed with your request key.
9. **The other kind of leased work**, the messages your server sends, has a loop of its own, so neither waits for the
   other.

---

# How to explain this in a technical review

## What it is

- "A server SDK for Go, standard library only: no third-party dependencies, so the supply chain is Go itself."
- "Minimum Go 1.22, tested on 1.22 and the two newest Go releases, on Linux and Windows."
- "One HTTP pipeline for everything: the hand-written methods, the generated API layer and message signing all send
  through the same function, with the same headers, retries, idempotency keys, error types and logging."
- "It behaves the same as our other server SDKs (Node, Python, PHP, Java, .NET), because they all run one shared
  conformance suite against one mock server and one judge."

## How it is tested

- **Unit tests** next to every file, with a fake clock so retry and backoff tests run instantly: `go test ./...`
  runs 202 top-level tests, all passing (2 are skipped unless an environment variable is set: the full Unicode NFC
  test and the conformance suite, which needs Node).
- **Coverage** from `go test -cover ./...`: root package 87.1%, signing 89.9%, signing engine 91.4%, sigcore 89.6%,
  textrules 95.8%, transport 81.3%, vault 90.7%, lease 87.7%, logscan 100%. (The generated `api` package shows 2.9%
  because its methods are a single repeated shape; it is exercised through a fake requester and through the
  conformance suite.)
- **The shared conformance suite**: 660 cases in 20 files, the same for every SDK. The Go runner starts the mock
  server, drives a real client through each case, and the judge compares what the SDK sent and returned with the
  expected behaviour. A second, in-package runner runs the cases it can without Node.
- **Shared vector files**: customer IDs, identity tokens, payment helpers, and every part of signing (canonical
  JSON, keys, signatures, documents, rules, text, addresses, requests, transport, vaults, verification). The same
  files are checked by the other SDKs and by the TypeScript reference, so one input gets one answer everywhere.
- **Race detector**: CI runs the tests with `-race` on Linux, which catches two goroutines touching the same memory
  without a lock.
- **Static checks**: `gofmt`, `go vet`, `staticcheck` and `govulncheck` (known vulnerabilities in what the code
  actually calls) on every change; `go mod verify`; a check that `go.mod` has no `require` line.
- **Secret scanning**: the unit test output, and everything the SDK logged or reported during the conformance run,
  is scanned for API keys, secrets, signing keys, click IDs, hashed identifiers, tokens and the personal values the
  cases used. Any finding fails CI.
- **Framework tests**: the middleware inside chi and gorilla/mux, in a separate module.
- **Examples run as tests**: the examples compile with the module, and the web server example runs end to end
  against a fake API.
- **Release scan** of the module's files for internal notes, debug code and internal URLs.

## How it keeps secrets out of logs

- "Never logged, never in an error message: API keys, webhook secrets, signing keys, request keys, identity
  secrets, tokens, request and response bodies, money values, metadata, consent, customer IDs, click IDs, hashed
  identifiers, and references while private mode may be on."
- "Errors name the field, never the value." (`invalid_customer_id`, `Param: "customer_id"`.)
- "Network errors use our own short messages, never the underlying error's text, which could contain a proxy's
  credentials."
- "Background failures reach the application as a `SendFailure` with only goal keys, references (redacted in
  private mode), the error class, code and request ID."
- "Every type that holds a signing key prints only its key ID, in every form: `fmt`, `%#v`, JSON and structured
  logs. The key material sits behind a private pointer, so even reflection shows an address, not bytes."
- "Signing never logs message text; the decision record for audit logs carries no text either."
- "The client itself prints as its mode and signing status in every form (`%v`, `%+v`, `%#v`, JSON, slog): the API
  key and identity secrets sit behind private pointers. A test prints a client every way Go can."
- "Every package whose tests log runs a log scan after its tests, and CI scans the whole test output."
- "Webhook signatures and identity tokens are compared in constant time."

## How it handles retries and failures

- "Retried: network failures, timeouts, and HTTP 429, 500, 502, 503, 504. Nothing else."
- "Backoff is full jitter: a random wait between zero and min(20 s, 500 ms × 2^attempt). Three retries by default,
  configurable from 0 to 10."
- "On 429 and 503 we honour `Retry-After`; if the server asks for more than 60 seconds we return the error instead of
  blocking."
- "Every POST and PATCH carries an idempotency key, reused across its retries, so a retry never creates a second
  object. Goals are also deduplicated by goal and reference on the server, so a resend never counts twice."
- "Background goals never block the request that made them. A failed batch goes back to the front of the queue as a
  whole, in order; after three failed rounds a goal is dropped and reported."
- "When the queue is full, the oldest goal is dropped and reported. Nothing is ever dropped silently: every drop
  reaches `OnError` and the log."
- "`Flush` and `Close` take a context with a deadline, so shutdown is bounded."
- "Config loading fails closed: if we can't read the organisation's settings, the private-mode guard stays on."
- "Message signing opens no port: it polls out over HTTPS with the same API key, backs off up to 30 seconds when
  Clikgate can't be reached, and a key that can't sign sends nothing, so Clikgate gives the request to another
  server."

---

# Glossary of Go terms

- **any**: a value of any type (another name for `interface{}`).
- **blank identifier (`_`)**: a name that throws a value away: `_, err := f()`.
- **build constraint**: a `//go:build …` line at the top of a file that decides when it is compiled.
  `//go:build ignore` keeps a file out of the package.
- **buffered channel**: a channel with room for some values (`make(chan T, n)`); a send only waits when it is full.
- **channel**: a typed pipe between goroutines. `ch <- v` sends, `<-ch` receives, `close(ch)` wakes every receiver.
- **closure**: a function that uses variables from the code around it and keeps them alive.
- **context (`context.Context`)**: a value passed down a call chain carrying a deadline, a cancel signal and
  request-scoped values. `ctx.Done()` is closed when it ends; `ctx.Err()` says why.
- **defer**: runs a call when the surrounding function returns, however it returns.
- **embedding**: listing a type inside a struct without a field name; its fields and methods are promoted to the
  outer struct.
- **error**: any value with an `Error() string` method. Functions return it as their last result; `nil` means
  success.
- **`errors.Is` / `errors.As`**: test whether an error (or one it wraps) equals a value / is of a type, and get it.
- **exported**: a name starting with a capital letter, visible outside its package.
- **functional options**: configuring something by passing functions (`WithTimeout(…)`) that each change one
  setting.
- **generics / type parameter**: `func F[T any](…)` or `type Iter[T any] struct`, code written once for many types.
- **`//go:embed`**: a comment that puts a file's contents into a variable at compile time.
- **`//go:generate`**: a comment naming a command that `go generate` runs.
- **goroutine**: a function running concurrently, started with `go f()`.
- **handler (`http.Handler`)**: anything with `ServeHTTP(w, r)`. `http.HandlerFunc` turns a plain function into one.
- **interface**: a set of method signatures; any type with those methods satisfies it, with no declaration.
- **internal package**: a package under an `internal/` folder, importable only from inside the folder that holds it.
- **method / receiver**: a function attached to a type. In `func (c *Client) Mode()`, `c` is the receiver.
- **method value**: `client.clickIDParam` without the call: a function bound to that client.
- **middleware**: `func(http.Handler) http.Handler`, wrapping a handler to do work around it.
- **module**: a tree of packages released together, described by `go.mod`.
- **mutex (`sync.Mutex`)**: a lock; `Lock` waits until no other goroutine holds it.
- **named results**: result variables with names, which a deferred function can change.
- **named type**: `type Money string`, a new type with an existing underlying type.
- **nil**: the zero value of pointers, maps, slices, channels, functions and interfaces.
- **package**: a folder of `.go` files with the same `package` line; the unit of code organisation.
- **panic / recover**: a panic unwinds the stack; `recover()` in a deferred function stops it.
- **pointer**: `*T` is the address of a `T`; `&v` takes an address, `*p` follows one.
- **race detector**: `go test -race`, which reports goroutines touching the same memory without synchronisation.
- **select**: waits on several channel operations and runs the first ready; `default` makes it non-blocking.
- **sentinel error**: a fixed error value compared with `errors.Is` (`ErrNotFound`).
- **slice**: a growable list, `[]T`.
- **`sync.Once`**: runs a function exactly once, however many goroutines call it.
- **`sync.WaitGroup`**: counts running goroutines; `Wait` blocks until the count is zero.
- **struct**: a record type with named fields.
- **struct tag**: the text in backticks after a field (`` `json:"name"` ``) that libraries read.
- **type alias**: `type A = B`, two names for the same type.
- **type switch**: `switch x := v.(type)`, branching on the concrete type an interface holds.
- **variadic**: a last parameter `...T` that accepts any number of values.
- **wrapping**: an error holding another error, reachable through `Unwrap()`.
- **zero value**: the value a variable has before it is set: `0`, `""`, `false`, `nil`.
