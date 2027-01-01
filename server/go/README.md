# clikgate-go

The official Clikgate server SDK for Go. It:

- sends goals in three lines;
- keeps the click ID;
- verifies webhooks;
- has private mode built in.

It needs Go 1.22 or later and uses the standard library only: the module has no dependencies. The middleware is plain `net/http`, so it works with chi, gorilla/mux and any router built on `http.Handler`.

```bash
go get github.com/clikgate/clikgate-go
```

```go
client, err := clikgate.New() // reads CLIKGATE_API_KEY (cg_live_… or cg_test_…)
defer client.Close(ctx)       // sends the goals still queued
err = client.Goal(ctx, "account_opened", clikgate.GoalOptions{ClickID: clickID, Reference: "APP-55231", Value: "2000000"})
```

Create one client when your program starts and share it everywhere: it is safe to use from many goroutines at once. `Goal` is the one method for every goal, Standard or Payment.

- **`client.Goal`** queues the event and sends it in the background, in batches, with safe retries. It never waits for the network, but unlike the other Clikgate SDKs it **returns an error**: a goal that fails a local check, a full queue (`ErrQueueFull`) or a closed client (`ErrClientClosed`). You may ignore it, because the same failure also goes to your `WithOnError` function and the log. With `WithSendMode(clikgate.Sync)`, `Goal` sends at once and blocks until the API answers (or `ctx` ends).
- **`client.Goals.Send`** waits for the API and returns the result: `Status` is `counted`, `waiting`, `received` or `refused` (the `GoalStatus` constants), with `Reason`, `GoalKind`, `AttributedTo`, … `received` means the name isn't ticked as a goal in the dashboard yet (or the goal is archived): it is stored, not counted, and shows in Measure › Seen from your app and website. Every status is a result, never an error, and none is retried. Goals work on every plan, up to the plan's allowance.

```go
event, err := client.Goals.Send(ctx, "account_opened", clikgate.GoalOptions{ClickID: clickID, Reference: "APP-55231"})
if err == nil && event.Status == clikgate.GoalStatusRefused {
	log.Print("not counted: ", event.Reason) // e.g. rejected_bot
}
```

`GoalStatus`, `GoalKind` and `Provider` are string types with generated constants. `GoalEvent.Status` and `GoalEvent.GoalKind` have those types, so they compare with the constants directly; as string types they still hold a status added after this release, which is never an error.

### Match by hashed email or phone (ad networks)

When the business has turned on matching by hashed email or phone for an ad network destination, a goal can carry your own SHA-256 hashes: `HashedEmail`, `HashedPhoneE164` and `HashedPhoneDigits` (sent as `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`). `clikgate.HashForAds` makes them on your server (offline, no client needed) and returns only the fields for the values you give; `ApplyTo` copies them into the goal:

```go
opts := clikgate.GoalOptions{Reference: "APP-55231", ClickID: clickID}
hashed, err := clikgate.HashForAds("ada.obi@example.com", "+234 803 123 4567") // "" for a value you don't have
if err != nil {
	return err
}
hashed.ApplyTo(&opts)
err = client.Goal(ctx, "account_opened", opts)
```

The email is trimmed and lowercased the way JavaScript and Python lowercase (a Greek capital sigma at the end of a word becomes `ς`), so the same customer hashes the same from every Clikgate SDK. The phone must include its country code (`+234…` or `00234…`); a national number such as `0803 123 4567` is an `InvalidRequestError` (`invalid_argument`), and the SDK never guesses the country. A hashed value that isn't 64 lowercase hex characters is refused before sending (`invalid_hashed_identifier`). `Conversions.Create` takes the same wire fields. Hashed values are never logged.

In private mode, hash on your own server: Clikgate never hashes for you there.

## End to end

One `net/http` server that uses only the typed methods: the identity token, the installation header, goals, payments, a webhook and a referrer. It uses the method patterns of Go 1.22's `http.ServeMux`.

```go
package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/clikgate/clikgate-go"
)

const programID = "rpg_01J…" // your referral programme

func main() {
	client, err := clikgate.New() // CLIKGATE_API_KEY
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()

	// Webhooks need the raw body, exactly as received.
	mux.HandleFunc("POST /webhooks/clikgate", func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil {
			http.Error(w, "body too large or unreadable", http.StatusRequestEntityTooLarge)
			return
		}
		event, err := clikgate.VerifyWebhook(body, r.Header.Get(clikgate.SignatureHeader), os.Getenv("CLIKGATE_WEBHOOK_SECRET"))
		if err != nil {
			http.Error(w, "bad signature", http.StatusBadRequest)
			return
		}
		if referral := event.AsReferral(); referral != nil && event.Type == clikgate.EventTypeReferralQualified {
			if referral.Reward != nil && referral.Reward.Referrer != nil {
				reward := referral.Reward.Referrer // amount_minor 50000 → Amount "500.00"
				creditWallet(referral.Referrer.CustomerID, reward.Amount, reward.Currency)
			}
		}
		w.WriteHeader(http.StatusOK) // deliveries are at-least-once: dedupe on event.ID
	})

	mux.HandleFunc("POST /login", func(w http.ResponseWriter, r *http.Request) {
		user, err := signIn(r) // your own sign-in check first
		if err != nil {
			http.Error(w, "sign-in failed", http.StatusUnauthorized)
			return
		}
		ctx := r.Context()
		// Path B: the app's Clikgate-Installation header; the customer ID is always your signed-in user
		if inst := clikgate.InstallationFromContext(ctx); inst != nil {
			if _, err := client.IdentifyUser(ctx, clikgate.IdentifyOptions{Installation: inst, CustomerID: user.ID}); err != nil {
				log.Print(err)
			}
		}
		// Path A: an identity token the app passes to the mobile SDK
		token, err := client.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{})
		if err != nil {
			http.Error(w, "try again", http.StatusInternalServerError)
			return
		}
		referrer, err := client.Referrals.GetOrCreateReferrer(ctx, programID, clikgate.GetOrCreateReferrerParams{CustomerID: user.ID, DisplayName: user.FirstName})
		if err != nil {
			http.Error(w, "try again", http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"user": user, "clikgateIdentityToken": token, "referralCode": referrer.Code, "referralUrl": referrer.URL})
	})

	mux.HandleFunc("POST /accounts", func(w http.ResponseWriter, r *http.Request) {
		account := openAccount(r)
		opts := clikgate.GoalOptions{ClickID: clikgate.ClickIDFromContext(r.Context()), Reference: account.ID}
		if err := client.Goal(r.Context(), "account_opened", opts); err != nil {
			log.Print(err) // queued anyway, or the queue was full; OnError was told too
		}
		writeJSON(w, account)
	})

	mux.HandleFunc("POST /orders/{ref}/verify", func(w http.ResponseWriter, r *http.Request) {
		verified := verifyWithPaystack(r.PathValue("ref")) // your own verification with the gateway
		if _, err := client.Payments.FromPaystack(r.Context(), verified, clikgate.PaymentHelperOptions{Goal: "order_paid"}); err != nil {
			log.Print(err)
		}
		// or: client.Goals.Send(ctx, "order_paid", clikgate.GoalOptions{Reference: ref, Provider: clikgate.Ptr(clikgate.ProviderPaystack), Value: "7500", Currency: "NGN"})
		w.WriteHeader(http.StatusNoContent)
	})

	server := &http.Server{Addr: ":8080", Handler: clikgate.Middleware(client)(mux), ReadHeaderTimeout: 10 * time.Second}

	// Go has no exit hooks: on Ctrl-C or SIGTERM, stop taking requests, then send the goals still queued.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
		_ = client.Close(shutdown)
	}()
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// Your own code, here as stubs.
type user struct{ ID, FirstName string }
type account struct{ ID string }

func signIn(r *http.Request) (*user, error)            { return &user{ID: "user_42", FirstName: "Ada"}, nil }
func openAccount(r *http.Request) account              { return account{ID: "APP-55231"} }
func verifyWithPaystack(reference string) []byte       { return []byte(`{"status":true,"data":{}}`) }
func creditWallet(customerID, amount, currency string) {}
func writeJSON(w http.ResponseWriter, v any)           { _ = json.NewEncoder(w).Encode(v) }
```

The [`examples/`](examples/) folder has two programs that compile and run in the tests: `quickstart` (one goal) and `nethttp` (capture, save, goal, webhook and `/cg/keep`).

## Identify your users

Two ways to tell Clikgate which of your users is using the app. Full guide: https://clikgate.com/docs/identify-users. The customer ID is your own user ID from your database, never an email, phone number or ID number. Anonymous users don't need either path.

**Path A (default): identity token.** Create the identity secret in Developers › SDKs › your app › Set up identity › Identity secret and store it as `CLIKGATE_IDENTITY_SECRET` on your server only. `clikgate.CreateIdentityToken(customerID, opts)` (also `client.CreateIdentityToken`, with the `WithIdentitySecret` / `WithIdentitySecrets` options) signs a token with no network call; return it in the responses the app already calls, and the app passes it to the mobile SDK's `identifyUser()`. Tokens last 30 days by default and are never force-refreshed. Built for a browser or a phone (`GOOS` `js`, `wasip1`, `android` or `ios`), it returns a `ClikgateServerOnlyError`.

```go
// sign-in and "current user" responses: one extra field
token, err := clikgate.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{})              // reads CLIKGATE_IDENTITY_SECRET
token, err = clikgate.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{AppID: "app_…"}) // several apps: CLIKGATE_IDENTITY_SECRETS
token, err = clikgate.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{Secret: clikgate.SecretText(os.Getenv("MY_IDENTITY_SECRET"))}) // a secret given in code
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `IdentifyUser` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `IdentifyUser` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`nil`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`AppID` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictError` with `Param` `app_id`: send `AppID` too.

```go
handler := clikgate.Middleware(client)(mux) // also reads the Clikgate-Installation header

func login(w http.ResponseWriter, r *http.Request) {
	user, err := signIn(r) // your own sign-in check first
	if err != nil {
		http.Error(w, "sign-in failed", http.StatusUnauthorized)
		return
	}
	if inst := clikgate.InstallationFromContext(r.Context()); inst != nil { // the parsed installation
		_, err = client.IdentifyUser(r.Context(), clikgate.IdentifyOptions{Installation: inst, CustomerID: user.ID})
	}
}

// Without the middleware: pass the raw header value (ignored when missing or invalid)
_, err = client.IdentifyUser(ctx, clikgate.IdentifyOptions{InstallationHeader: r.Header.Get(clikgate.InstallationHeader), CustomerID: user.ID})
// Or parse it yourself: *Installation{AppID, InstallationID} or nil
inst := clikgate.ParseInstallationHeader(r.Header.Get(clikgate.InstallationHeader))
```

## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```go
token, err := clikgate.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{CustomerSince: &user.CreatedAt}) // version 2
_, err = client.IdentifyUser(ctx, clikgate.IdentifyOptions{
	InstallationHeader: r.Header.Get(clikgate.InstallationHeader),
	CustomerID:         user.ID,
	CustomerSince:      clikgate.Time(user.CreatedAt),
})
result, err := client.KnownCustomers.Import(ctx, []clikgate.KnownCustomer{{CustomerID: "u_10482", CustomerSince: "2024-03-02"}}) // batches of 10,000
if err == nil {
	log.Print(result.Accepted, result.RefusedByReason) // refused rows are counted by reason, never returned
}
```

## People: identify a user and label them

Link a click, an app installation or your customer ID to a person, and give them a label your team sees instead of the click ID (1-80 characters; Growth and up). From your server this is always verified. Goals take the same `Label`, and `IsFirst` from your server is what counts a new customer. Don't put information in labels that your customers wouldn't expect you to keep.

```go
_, err := client.IdentifyUser(ctx, clikgate.IdentifyOptions{ClickID: order.ClickID, CustomerID: "user_42", Label: clikgate.String("Ada (VIP)")})
err = client.Goal(ctx, "account_opened", clikgate.GoalOptions{ClickID: clickID, Reference: "APP-55231", IsFirst: clikgate.Bool(true), Label: "Ada (VIP)"})
```

On `IdentifyOptions`, `Label` is a pointer: `nil` sends nothing and `clikgate.String("")` clears the label. On `GoalOptions` it is a plain string, and `""` sends nothing.

## Keep the click ID

The pattern is: capture it on landing, save it with your own record, then send the goal later from any job.

```go
mux := http.NewServeMux()
mux.HandleFunc("POST /signup", func(w http.ResponseWriter, r *http.Request) {
	saveApplication("APP-55231", clikgate.ClickIDFromContext(r.Context())) // your own database
})
handler := clikgate.Middleware(client)(mux) // keeps ?cgid=… in the _cg_cgid cookie (the web script's cookie)

// days later, when the account is approved:
err := client.Goal(ctx, "account_opened", clikgate.GoalOptions{ClickID: application.ClickID, Reference: application.ID, Value: "2000000", Currency: "NGN"})
```

`clikgate.Middleware(client)` is a plain `func(http.Handler) http.Handler`, so it plugs into any router:

```go
// chi
r := chi.NewRouter()
r.Use(clikgate.Middleware(client))

// gorilla/mux
m := mux.NewRouter()
m.Use(clikgate.Middleware(client))
```

- **Options:** `clikgate.Middleware(client, clikgate.WithCookieOptions(clikgate.CookieOptions{Days: 90, Domain: ".example.com"}))`, or `clikgate.WithPersist(false)` to read the click ID without writing the cookie.
- **Without the middleware:** `client.ClickIDs.FromRequest(r)` (the query parameter, then the cookie, then the `Clikgate-Click-Id` header) and `client.ClickIDs.Persist(w, r, clickID, clikgate.CookieOptions{})`.
- **The app's installation** (`Clikgate-Installation` header, for `IdentifyUser`): `clikgate.InstallationFromContext(r.Context())` behind the middleware, else `clikgate.InstallationFromRequest(r)` or `clikgate.ParseInstallationHeader(value)`. Each is an `*Installation` (`AppID`, `InstallationID`) or `nil`, and can be passed to `IdentifyUser` as `Installation`.
- **From payment payloads** (Paystack, Flutterwave, Shopify, WooCommerce): `client.ClickIDs.FromPaymentMetadata(payload)`, with the raw JSON or a decoded `map[string]any`.

### Consent before the click-ID cookie

A website visit without consent never gets credit for a sale. A click ID in a cookie follows a visitor across visits, so the SDK reads or writes the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to. A click ID in the query string or the `Clikgate-Click-Id` header is always available.

- **By default (the edge rule):** the cookie is used when the web script marked it (`_cg_ok=1`, written when the visitor allowed attribution), or when the visitor's country (`CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. Visitors elsewhere are handled as before.
- **Tell the SDK yourself** when your consent banner knows, or when your organisation uses another consent mode:

```go
handler := clikgate.Middleware(client, clikgate.WithConsent(func(r *http.Request) bool {
	c, err := r.Cookie("cookie_consent") // your banner's cookie
	return err == nil && c.Value == "all"
}))(mux)

clickID := client.ClickIDs.FromRequestWithConsent(r, clikgate.Bool(allowed))
client.ClickIDs.ContextWithConsent(r, clikgate.Bool(allowed)).ApplyTo(&opts)
kept, err := client.ClickIDs.PersistWithConsent(w, r, clickID, clikgate.CookieOptions{}, clikgate.Bool(allowed))
```

With consent `true` the cookie is used and kept with the `_cg_ok=1` marker; with `false` it is neither read nor written. `clikgate.EdgeCountry(r)` and `clikgate.CookieAllowed(r, consent)` give the same decision for your own code.

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

Add a `/cg/keep` route to your server and tell the web script about it with `data-server-endpoint="/cg/keep"`. When a click ID arrives in the page URL, the script makes one `POST` to that route, and your server sets the `_cg_<param>` cookie (30 days by default, `Days` up to 400) plus a small `_cg_kept=s` marker, so goals report `KeptBy: "server_cookie"`.

- **Same server:** the route must be served by the same host as the website (the page's own origin, e.g. `https://shop.example.com/cg/keep`), not by another domain or subdomain. A cookie set by another host doesn't get the longer lifetime.
- **Readable by the page on purpose:** both cookies are not `HttpOnly`, because the web script reads them. They are `SameSite=Lax` and `Secure` (default on here; pass `Secure: clikgate.Bool(false)` only for local `http://` development).
- **Locked down:** only a same-origin `POST` (`Sec-Fetch-Site: same-origin`, or an `Origin` equal to the request's host) with a valid click ID that matches the page URL's, is accepted. The web script calls the route only when the visitor allowed attribution or doesn't need to, and says so (`"attribution": "allowed"`); the route then also sets the `_cg_ok=1` consent marker. Without the statement (an older script) the visitor's country decides, as for the cookie; any other value is refused. Every answer is `Cache-Control: no-store, private` with an empty body; it never redirects, and the input is never echoed or logged. The cookie name comes from your configuration (`WithClickIDParam`, else `cgid`), never from the request.

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_live_…" data-server-endpoint="/cg/keep" async></script>
```

```go
keep, err := client.ClickIDs.KeepHandler(clikgate.KeepOptions{Days: 90}) // 0 means 30 days
if err != nil {
	log.Fatal(err)
}
mux.Handle("/cg/keep", keep) // all methods: others get the handler's own 405
```

Without a client, `clikgate.KeepClickIDHandler(clikgate.KeepOptions{})` uses the parameter `cgid`. With chi or gorilla/mux, mount it the same way (`r.Handle("/cg/keep", keep)`).

Then send what you know about how it was kept with the goal. `client.ClickIDs.Context(r)` returns a `VisitorContext` with `ClickID`, `KeptBy`, `BrowserEngine` and `Platform`; the engine and platform are worked out from the `User-Agent` in the SDK (the User-Agent itself is never sent), and all four are allowed in private mode:

```go
opts := clikgate.GoalOptions{Reference: application.ID}
client.ClickIDs.Context(r).ApplyTo(&opts)
err := client.Goal(ctx, "account_opened", opts)
```

`KeptBy` is `server_cookie` (your server set the cookie), `script_cookie` (the web script did), `form` (the `Clikgate-Click-Id` header) or `""`; you can also set `payment_metadata` or `unknown` yourself. `Persist` and the middleware also write the `_cg_kept=s` marker.

## Money

- `Value` is in **normal units** (₦2,000,000 is `"2000000"`, never kobo) and is always sent as a decimal string.
- It is a `clikgate.Money`, a string type, **never a `float64`**: a float can't hold every amount exactly, so `Value: 1500.50` doesn't compile. Write `"1500.50"`, or use `clikgate.MoneyInt(2000000)` for an `int64` and `clikgate.MoneyBig(n)` for a `*big.Int`.
- A value that isn't a plain non-negative decimal (a sign, an exponent, thousands separators) is an `InvalidRequestError` (`invalid_value`) before anything is sent. `clikgate.FormatValue(v)` runs the same check on any string or integer.
- Amounts the SDK returns are strings too (`*string` decimal amounts next to `*int64` minor units); no exported type has a float field.

```go
opts := clikgate.GoalOptions{Reference: "ORD-1001", Value: "1500.50", Currency: "NGN"}
opts.Value = clikgate.MoneyInt(2000000)
```

## Payment goals

A goal is **Standard** or **Payment** (`GoalKindStandard` / `GoalKindPayment`, set in the goal's settings in the dashboard, never in the call). A Payment goal counts only when a trusted source confirms it, with the confirmed amount:

1. Your website or app **reports** it with the same goal call, with `Provider` and `Reference` (never an amount).
   The result is `waiting` until the payment is confirmed.
2. Your server **confirms** it, right after its own verification with the gateway, in one of two ways:
   - send the Payment goal with the confirmed value: it is a trusted confirmation;
   - or pass the gateway's verified response to a helper below.

```go
// after your own verification with Paystack:
event, err := client.Goals.Send(ctx, "order_paid", clikgate.GoalOptions{
	Reference: "T123456",
	Provider:  clikgate.Ptr(clikgate.ProviderPaystack),
	Value:     "7500",
	Currency:  "NGN",
	ClickID:   clickID,
})
```

- `Provider` is a `*Provider` (`nil` means not given). The constants cover every gateway in `GET /v1/payment-gateways`, plus `shopify`, `woocommerce` and `custom`; `clikgate.Ptr(clikgate.Provider("newgateway"))` names a gateway added after your SDK release.
- `Provider` and `Reference` are required on a Payment goal (`422 payment_goal_needs_confirmation`, with `missing`, otherwise): the SDK can't check this itself, because the kind lives only in the goal's settings.
- With a `ClickID` the goal counts at once. Without one, it is `waiting` until the website's or app's report arrives.
- A Payment goal needs a Starter plan or above (`PermissionError` `plan_feature_unavailable` on Free).

The helpers read the gateway's verified response. Call them **right after your own server has verified the payment with the gateway**. Never pass data from the browser or the app. A helper sends only the reference, status, amount, currency, time and `cg_click_id`. It never sends customer details, and it never needs your gateway key. The response may be the JSON bytes, a string or a decoded value.

```go
helper := clikgate.PaymentHelperOptions{Goal: "order_paid"}
// Paystack: after your own GET /transaction/verify/{reference}
conf, err := client.Payments.FromPaystack(ctx, verifyBody, helper)
// Flutterwave: after your own GET /v3/transactions/{id}/verify
conf, err = client.Payments.FromFlutterwave(ctx, verifyBody, clikgate.PaymentHelperOptions{})
// Monnify: after your own GET /api/v2/transactions/{transactionReference}
conf, err = client.Payments.FromMonnify(ctx, statusBody, clikgate.PaymentHelperOptions{})
// Stripe: a PaymentIntent you retrieved, or the Checkout Session from a webhook you verified
conf, err = client.Payments.FromStripe(ctx, paymentIntent, clikgate.PaymentHelperOptions{})

// Any other gateway, or a refund:
conf, err = client.Payments.Confirm(ctx, clikgate.PaymentConfirmParams{
	Provider:  clikgate.ProviderPaystack,
	Reference: "T_ref_001",
	Status:    clikgate.PaymentStatusRefunded,
	Amount:    "2500.00",
	Currency:  "NGN",
})
```

- Amounts are exact decimals, never floats: Paystack's `750000` kobo becomes `"7500"`.
- The helpers return `nil, nil` (and send nothing) when the response has no reference or no known status.
  `BuildFromPaystack(...)` and the other `Build…` methods return the body without sending it.
- **Always send the click ID:** put `cg_click_id` in the gateway's metadata when you start each payment, so the gateway's own confirmation names the click. A report from a website or an app then can't claim someone else's payment. The helpers read it for you; `ClickID` (on `PaymentConfirmParams` and `PaymentHelperOptions`) passes one your server stored, and wins.
- `CustomerID` (on `PaymentConfirmParams` and `PaymentHelperOptions`): your customer ID for the customer who paid, the same ID you send to `IdentifyUser`, so repeat payments from the same customer are recognised and their first payment is counted once. 1-128 characters; refused in private mode (`PrivateModeFieldRejectedError` before sending, `422` from the API).
- Private mode allows every field these send.

## Webhooks

```go
func clikgateWebhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20)) // the raw bytes, exactly as received
	if err != nil {
		http.Error(w, "body too large or unreadable", http.StatusRequestEntityTooLarge)
		return
	}
	event, err := clikgate.VerifyWebhook(body, r.Header.Get(clikgate.SignatureHeader), os.Getenv("CLIKGATE_WEBHOOK_SECRET"))
	if err != nil {
		http.Error(w, "bad signature", http.StatusBadRequest)
		return
	}
	switch event.Type {
	case clikgate.EventTypeGoalCompleted:
		if goal := event.AsGoalEvent(); goal != nil {
			log.Print("goal ", goal.Goal)
		}
	}
	w.WriteHeader(http.StatusOK) // deliveries are at-least-once: dedupe on event.ID
}
```

- Typed accessors read `event.Data["object"]`: `AsReferral()` (`referral.*`), `AsReferrer()` (`referrer.*`),
  `AsGoalEvent()` (`goal.completed`, `goal.reversed`), `AsInstall()` (`install.*`), `AsPayment()` (`payment.*`) and
  `AsConversion()` (`conversion.*`), `AsDeviceChange()` (`person.device_changed`), `AsAlreadyReferred()`
  (`referral.already_referred`: the IDs of the attempt and the `WinningReferralID` and `WinningProgramID` that got
  the credit), `AsCustomerStatusChange()` (`customer.status_changed`), `AsSegmentMembership()` (`segment.entered`,
  `segment.left`), `AsFlowEntry()` (`flow.entered`, `flow.exited`), `AsFlowConversion()` (`flow.converted`),
  `AsFlowStepFailure()` (`flow.step_failed`), `AsFlowAction()` (`flow.action`: what a flow's "Tell your server" step
  sends, with `EventName`, `Details`, `InQuietHours` and `Test`; answer with a 2xx status),
  `AsUninstallCheckRequest()` (`installation.uninstall_check_requested`, see
  [Uninstalls reported by your server](#uninstalls-reported-by-your-server)), `AsPushCredential()`
  (`app.push_credentials_invalid`, see [Push sent by Clikgate](#push-sent-by-clikgate)) and `AsSendRequestFailure()`
  (`send_request.failed`: a message for your own server that wasn't sent, and why). Each returns `nil` for an event of another family, so the same handler can take every event.
  `event.Data` stays the raw payload, and `event.RawJSON()` the whole event as sent.
- The `EventType…` constants hold every event type as a string (`clikgate.EventTypeReferralQualified` is
  `"referral.qualified"`), and `clikgate.EventTypes()` lists them. `event.Type` stays a plain string, so a type added
  later is never an error.
- The error is a `SignatureVerificationError` (`errors.Is(err, clikgate.ErrSignatureVerification)`) with the code
  `missing_signature`, `malformed_signature`, `timestamp_outside_tolerance`, `no_matching_signature` or `invalid_payload`.
- While you rotate your own secrets: `clikgate.VerifyWebhookWithOptions(body, header, []string{newSecret, oldSecret}, clikgate.VerifyOptions{})`,
  or `client.Webhooks.VerifyAny(body, header, []string{newSecret, oldSecret})`.

## Message signing

Your own server signs every in-app message before it can be published, and your apps show only messages your server signed. Not even Clikgate can add or change one. The formats and rules are in the [signing specification](https://github.com/clikgate/clikgate-sdks/blob/main/server/signing/SPEC.md); the signing code is built into this module (package `signing`), with no extra dependency.

**Turn it on** by setting the keys you created in Settings › In-app messages › Signing, where your app already reads `CLIKGATE_API_KEY`:

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

That's all. The client then connects out to Clikgate with your server API key, receives each signing request, applies your rules, signs here and sends the signature back. Nothing is opened for Clikgate to call in, and there is no route to write. Run it on as many servers as you like: each request is signed once. The connection runs on its own goroutine and `client.Close(ctx)` stops it. Without keys, signing stays off and nothing changes.

```go
// reads the keys from the environment
client, err := clikgate.New()
// your own rules
client, err = clikgate.New(clikgate.WithSigning(signing.Options{Rules: "./clikgate-signing.yaml"}))
```

**No Go backend to put it in?** The [Clikgate Signing Service](cmd/clikgate-signing-service) is this signing code as one downloadable program that only connects out.

**Serverless backends** (no long-lived process) use the signing route instead: Clikgate calls it with the request key shown once in Settings › Signing (`CLIKGATE_SIGNING_REQUEST_KEY`, `cgrk_…`), and requests without that key's signature are refused. The handler reads the raw body itself, so mount it before anything that reads the body.

```go
mux.Handle("POST /clikgate/sign", client.Signing.Handler())
```

Options, all in `clikgate.WithSigning(signing.Options{…})` (import `github.com/clikgate/clikgate-go/signing`):

| Field | |
|---|---|
| `Key`, `BackupKey`, `TestKey` | The keys in code, for example from your secrets manager, as a `signing.Secret`: `signing.SecretText(os.Getenv("MY_KEY"))`. One key, or several separated by commas or spaces (during a key change). A `Secret` prints as `Secret(set)` in every form, even inside a struct of yours. `KeyList`, `BackupKeyList` and `TestKeyList` take `signing.KeyText(…)` or `signing.OwnKey(…)` (a key that signs somewhere else). When any is given, none of the `CLIKGATE_SIGNING_*_KEY` variables is read. |
| the same three | Key vault references instead of keys: `gcp-kms://projects/…/cryptoKeys/…`, `aws-kms://arn:aws:kms:…`, `azure-kv://vault/key/version`. The key never leaves the vault; the SDK signs in with what the process runs as (a service account file or the metadata server, AWS's usual credentials, an Azure managed identity or client secret). Vault keys are read when the client is made, so `clikgate.New` returns the error. |
| `Rules`, `RulesSettings` | The path of your settings file (`clikgate-signing.yaml`), or the settings as a `map[string]any`. Default: `CLIKGATE_SIGNING_RULES`, else the built-in rules (no web domain allowed until you list one; app paths without parameters; no requests for a PIN, password or OTP; no phone numbers or other contact details). |
| `RequestKey`, `AllowedIPs`, `TrustedProxies` | For the signing route: the request key (a `signing.Secret`), the only addresses Clikgate may call from (`203.0.113.0/24`), and how many proxies of your own stand in front (for `X-Forwarded-For`). Default: `CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`, `CLIKGATE_SIGNING_TRUSTED_PROXIES`. |
| `Approve` | For `mode: approval`: a function that answers `view.Approve(documentsSHA256)`, `view.Refuse(documentsSHA256)` or a pending answer. Keep each decision in your own tool with the `DocumentsSHA256` the person saw, and answer with that stored hash: it counts only when it is the hash of the documents in front of the signer now. The settings file can name an approval webhook or approval links instead; `client.Signing.ApprovalsHandler()` serves the review page for links; put it behind your own sign-in and set `Approver` to name who is signed in. |
| `OnDecision` | Called with every decision (request ID, status, reason codes, key IDs, publisher), for your own audit log. Never with message text. |
| `Enabled` | `clikgate.Bool(false)` keeps signing off whatever is set. |

`Handler()` can be mounted whether or not keys are set: with signing off it answers every POST `503 signing_off`.

When signing is on, the SDK logs one line once per process at info level, even with the default logger, which otherwise shows warnings only:

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules built-in; mode rules; outgoing connection
```

Keys appear only as key IDs, never as keys, here and in every error, log line, `fmt` verb (`%v`, `%+v`, `%#v`), `slog` attribute and `json.Marshal` of the client and the options. `client.Signing.Status()` returns the same as a value.

**If the main key is lost or exposed**, revoke it with the backup key loaded. Apps stop trusting the main key with no app release, and this server signs with the backup key from then on. It can't be undone: put the backup key in `CLIKGATE_SIGNING_KEY` on your other signing servers.

```go
notice, err := client.Signing.Revoke(ctx, "live", "") // sent to Clikgate
if err == nil && !notice.Sent {
	err = client.Signing.SubmitRevocation(ctx, notice) // it couldn't be sent: try again
}
```

The notice names your organisation: the one you pass (`Revoke(ctx, "live", "org_…")`), else `organization` of your settings, else the organisation of your API key as Clikgate reports it.

- Set-up problems are `ConfigurationError`s from `clikgate.New`, never later: `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`, `signing_rules_invalid`, `signing_approval_not_set_up`, `signing_request_key_invalid`, `signing_allowed_ips_invalid`, `signing_vault_unavailable`. A message never contains a key.
- Rules catch harmful links, actions, requests for secrets and contact details. A misleading message that breaks no rule can still be signed: turn on `mode: approval` so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send, through your own provider. Clikgate says who (your customer ID), what (the content) and when; this SDK fills your variables here, finds the address here, calls your send function and answers with a fixed word. Addresses, phone numbers, names and filled values never go to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`client.Push`); or your own server does, with a send function for `ChannelPush` like the ones below. Choose the second when you don't want Clikgate to hold your push keys.

```go
m := client.Messages

// The variables your team can use: names only, never a value
err := m.SetVariables([]clikgate.MessageVariable{{Name: "first_name", Description: "The customer's first name"}})
if err != nil {
	log.Fatal(err)
}
m.OnValues(func(ctx context.Context, r clikgate.ValuesRequest) (map[string]any, error) { // r.CustomerID, r.Needed, r.Channel
	user, err := db.User(ctx, r.CustomerID)
	if err != nil {
		return nil, err
	}
	return map[string]any{"first_name": user.FirstName, "unsubscribe_url": stopLink(user)}, nil
})
m.OnContact(func(ctx context.Context, r clikgate.ContactRequest) (any, error) {
	return db.Email(ctx, r.CustomerID) // message.Contact in your send function; "" or nil: the message is skipped
})
err = m.OnSend(clikgate.ChannelEmail, func(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
	email := message.Email // filled; the values in HTML are escaped
	status, err := mailer.Send(ctx, message.Contact.(string), email.Subject, email.HTML, email.Headers, message.ID)
	switch {
	case err != nil:
		return clikgate.SendOutcome{}, err // "failed": the provider may have taken it, so it is never sent twice
	case status == 429:
		return clikgate.OutcomeRetry(clikgate.OutcomeRateLimited, 2*time.Minute), nil
	case status >= 400:
		return clikgate.OutcomeFailed(clikgate.OutcomeProviderRejected), nil
	}
	return clikgate.OutcomeAccepted(), nil
})
if err != nil {
	log.Fatal(err)
}

if err := m.Connect(); err != nil { // asks Clikgate for messages; no route, no open port
	log.Fatal(err)
}
```

- **`Connect()`** returns at once and works on its own goroutine, on as many servers as you like: each message goes to one of them. Up to 5 messages are handled at the same time (`Concurrency`), and a slow one holds up nothing else, message signing included. `client.Close(ctx)` stops asking at once and waits, as long as `ctx` allows, until the messages in hand are sent and answered. Give it the time your provider needs.
- **What your send function returns:** `OutcomeAccepted()` (or the zero `SendOutcome`), `OutcomeSkipped(code)` (`OutcomeCustomerNotFound`, `OutcomeNoContact`, `OutcomeOptedOut`), `OutcomeFailed(code)` (`OutcomeProviderRejected`, `OutcomeNotConfigured`, …) or `OutcomeRetry(code, after)` (`OutcomeRateLimited`, `OutcomeProviderUnavailable`; `after` 0 lets Clikgate choose). **Return `OutcomeRetry` only when it is certain that nothing was sent.** An error, a panic, or taking longer than `SendTimeout` is `failed` and never sent again: the provider may have taken the message. An outcome you name, `OutcomeAccepted()` too, counts even next to an error, so return `clikgate.SendOutcome{}, err`.
- **`ctx`** ends after `SendTimeout` (`ValuesTimeout` in `OnValues`, 10 seconds in `OnContact`): pass it to what you call. Go can't stop a function that ignores it. One that goes on is left behind and what it returns is not used; with 50 of them still running, the connection takes no new messages until some end.
- `Message` has `ID` (the same for every try of one message: use it as your provider's idempotency key), `CustomerID`, `Contact`, `FlowID`, `StepID`, `Purpose`, `Livemode`, `ExpiresAt` and the channel's content: `Email` (`Subject`, `FromName`, `HTML`, `Text`, `ProviderTemplateID`, `TemplateData`, `Headers` with `List-Unsubscribe`), `SMS` (`Text`) or `Push` (`Title`, `Body`, `ImageURL`, `DeepLink`, `AppID`). A field that isn't given is `""`. Printed or logged, a message shows its ID and channel only.
- **Values** are texts and whole numbers: a `string`, an integer, a `json.Number`, a `*big.Int`, a type made from one of them, or a pointer to one. A `float64`, a `bool` or a `time.Time` counts as missing: write it as text yourself. `template.HTML` is escaped like any other text. A missing value, one longer than 1,000 characters and one that holds a link (`https://…`, but also a bare `shop.com` or `192.0.2.7`) take the fallback your team wrote; without one the message is skipped. So do values that make a link together, or with the text next to them. In HTML, put a text between tags or in a quoted `alt` or `title`: anywhere else it counts as missing, and so does a value in a comment that could end it. `unsubscribe_url` is an `https` address of your own.

**Provider connectors** are ready-made send functions, so you don't write the call to your provider yourself. They are in the package `github.com/clikgate/clikgate-go/connectors`:

```go
send, err := connectors.SendGrid(connectors.SendGridOptions{
	APIKey:    clikgate.SecretText(os.Getenv("SENDGRID_API_KEY")),
	FromEmail: "hello@shop.example",
	FromName:  "Shop",
})
if err != nil {
	log.Fatal(err) // a wrong option: found here, not with the first message
}
err = client.Messages.OnSend(clikgate.ChannelEmail, send)
```

| Channel | Connector | Options (`?`: can be left out) |
|---|---|---|
| Email | all four | `FromEmail`, `FromName?`, `ReplyTo?` |
| | `SendGrid` | `APIKey`, `Region?` (`"eu"`) |
| | `Brevo` | `APIKey` |
| | `SES` | `Region`, `Credentials?` or `CredentialsFunc?` (default: those of the place your server runs in), `ConfigurationSet?` |
| | `SMTP` | `Host`, `Port?`, `Security?` (`"starttls"`, `"tls"`, `"none"`), `Username?`, `Password?` |
| SMS | `Termii` | `APIKey`, `Sender`, `BaseURL` (from your Termii dashboard), `Channel?` (`"dnd"`) |
| | `Infobip` | `APIKey`, `Sender`, `BaseURL` |
| | `AfricasTalking` | `APIKey`, `Username`, `Sender?` |
| | `Twilio` | `AccountSID`, `AuthToken` (or `APIKey` and `APIKeySecret`), `Sender` or `MessagingServiceSID` |
| Push | `FCM` | `ServiceAccount` (the JSON file's text), `OnInvalidToken?` |
| | `APNs` | `KeyID`, `TeamID`, `P8`, `Topic`, `Environment?` (`"sandbox"`), `OnInvalidToken?` |

- They need `OnContact`: one email address, one phone number **with its country code**, or one device token (or a `[]string` of up to 20).
- Each takes `Timeout` (10 seconds, at most 15). Wrong options are a `ConfigurationError` (`invalid_option`, `Param` the option) when the connector is made. Keys and passwords are a `clikgate.Secret`, which never prints.
- A message is handed over once. `retry` is only answered when it is certain that nothing was sent; a connection lost after that is `failed`, so nobody gets a message twice.
- When a message isn't accepted, your log has one warning with the provider's status and code (`twilio: 400 21610`), never its text: that often repeats the recipient.
- `FCM` and `APNs` are for push from your own server: the push keys stay with you. Your app finds the link to open in the data field `deep_link`, and the message's ID in `clikgate_message_id`. `OnInvalidToken` is called when a token is gone for good: delete it.
- Delivery news: point your provider's webhook at your own server and call `ReportDelivery`. SendGrid and SES return the message's ID as `clikgate_message_id`, Brevo as `X-Mailin-custom`, Infobip as `messageId`.
- A connector is a plain `SendFunc`, so you can wrap it: call one for Nigerian numbers and another for the rest. Writing your own with `net/http`? Set `request.GetBody = nil` on a request with an `Idempotency-Key` header, or Go may send it again by itself on a new connection.

**Rich push.** When a flow's push step uses a rich push design (a countdown, a big picture, a progress bar, a carousel, buttons), `message.Push.Rich` holds the design's IDs and the values your server filled for it; it is nil for a plain push. `FCM` and `APNs` send it as a rich push by themselves: Android gets a data message for the app's rich push add-on when every Android device of the person can draw it (else the plain alert), and an iPhone gets the alert with the add-on's keys. With a send function of your own, `clikgate.RichPushData(message)` gives what the push carries:

```go
err = client.Messages.OnSend(clikgate.ChannelPush, func(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
	data := map[string]string{"clikgate_message_id": message.ID}
	if rich := clikgate.RichPushData(message); rich != nil { // nil for a plain push
		for key, value := range rich.Data { // the add-on's fields; send Android a data message only when rich.DataOnly
			data[key] = value
		}
		// APNs: add rich.APNsAps to "aps", put rich.APNsCG in "cg", apns-collapse-id rich.CollapseID
	}
	if err := myPushService.Send(ctx, message.Contact, message.Push.Title, message.Push.Body, data); err != nil {
		return clikgate.SendOutcome{}, err
	}
	return clikgate.OutcomeAccepted(), nil
})
```

`message.Push.Title` and `Body` stay the plain push, which every phone without the add-on shows. The values are the person's own: don't log them.


**Serverless backends** use the webhook route instead. Add a webhook endpoint for `send_request.created` only, and put its secret in `CLIKGATE_WEBHOOK_SECRET` (or pass it: `Handler(secret)`, or two during a rotation). Call `client.Messages.Declare(ctx)` once per deployment. Clikgate waits 10 seconds for the answer. The handler reads the raw body itself, so mount it before anything that reads the body:

```go
http.Handle("POST /clikgate/messages", client.Messages.Handler())
```

If that endpoint gets other events too, verify them yourself and pass these on: `client.Messages.HandleEvent(r.Context(), event).ServeHTTP(w, r)`. Never give it an event you didn't verify.

**Opt-outs and delivery news:**

```go
err := client.Messages.OptOut(ctx, user.ID, clikgate.ChannelEmail, clikgate.OptOutParams{}) // your unsubscribe page, a "STOP" text; OptIn undoes it
status, err := client.Messages.GetOptOuts(ctx, user.ID)                                     // status.Email, status.SMS, status.Push
result, err := client.Messages.ReportOptOuts(ctx, []clikgate.OptOutItem{                    // up to 500; result.Accepted, result.Rejected
	{CustomerID: user.ID, Channel: clikgate.ChannelSMS, At: clikgate.Time(stoppedAt)},
})
result, err = client.Messages.ReportDelivery(ctx, []clikgate.DeliveryReport{{ID: messageID, Status: clikgate.DeliveryDelivered}}) // up to 500
// DeliverySent, DeliveryDelivered, DeliveryOpened, DeliveryClicked, DeliveryBounced, DeliveryFailed, DeliveryUnsubscribed
```

**`Fill`** is what messages are filled with, for your own use:

```go
html, err := client.Messages.Fill("<p>Hi {{first_name}}</p>", map[string]any{"first_name": "Ada"}, clikgate.FillOptions{Format: clikgate.FormatHTML})
```

`Format` is required: `FormatHTML` escapes the values; `FormatText` and `FormatLine` (a subject) don't, so never put their result into HTML. Names without a value or a fallback are a `MissingVariablesError` (`errors.Is(err, clikgate.ErrMissingVariables)`, with `Names`).

Options, all in `clikgate.WithMessages(clikgate.MessagesOptions{…})`: `VariableStyle` (`StyleDoubleBraces` `{{name}}`, `StyleBraces` `{name}`, `StyleStarPipes` `*|name|*` or `StylePercents` `%name%`: how variables are written in what your server gets; default `StyleDoubleBraces`), `ValuesTimeout` (2 s), `SendTimeout` (60 s) and `Concurrency` (5).

- With [message signing](#message-signing) on, its rules also look at what is to be sent: content that asks for a PIN, password or OTP, or that leads to a web address that isn't one of your `web.domains` or `web.link_domains` (or a Clikgate link), is not sent (`content_refused`, `link_not_allowed`).
- The `send_request.failed` webhook says which message wasn't sent, and why (`event.AsSendRequestFailure()`). It isn't tried again.
- A webhook delivery that comes twice, to one server or to two, is one message: Clikgate lets one attempt start it.
- The SDK never logs customer IDs, contacts, values or content, and it logs an error of your functions by its type only.
- Examples: [your own send function](https://github.com/clikgate/clikgate-sdks/blob/main/server/go/examples/messages/sms/main.go), [provider connectors](https://github.com/clikgate/clikgate-sdks/blob/main/server/go/examples/messages/connectors/main.go) and [SMTP](https://github.com/clikgate/clikgate-sdks/blob/main/server/go/examples/messages/smtp/mail.go), with an unsubscribe page.

## Serverless

Go has no exit hooks, so nothing sends the queue for you when a function returns or a process stops. In a serverless function (AWS Lambda, Google Cloud Functions, Cloud Run with CPU only during requests), make the client once, outside the handler, and either:

- use `WithSendMode(clikgate.Sync)`, so `Goal` sends at once and returns when the API has answered; or
- keep the default background mode and call `client.Flush(ctx)` before the handler returns.

```go
var client, clientErr = clikgate.New() // once per process, reused by every invocation

func handle(ctx context.Context, order Order) error {
	if clientErr != nil {
		return clientErr
	}
	if err := client.Goal(ctx, "order_paid", clikgate.GoalOptions{Reference: order.ID, ClickID: order.ClickID}); err != nil {
		log.Print(err)
	}
	return client.Flush(ctx) // sends what is queued before the function is frozen
}
```

In a long-running server, call `client.Close(ctx)` when it stops (see the end-to-end example: `signal.NotifyContext`, then `server.Shutdown`, then `client.Close`). `Close` sends what is queued and stops the signing and the messages connection at the same time, within the one deadline of `ctx`: a signing request already in hand still gets its answer sent, a message in hand is still sent and its result reported, and a slow approval callback of yours can't hold the queued goals back. Goals it couldn't send go to `OnError`, never dropped silently.

## Private mode

- With `WithPrivateMode(clikgate.PrivateAuto)` (the default), the SDK reads your organisation's setting from `GET /v1/server-sdk/config` and caches it for 10 minutes. `PrivateOn` always checks; `PrivateOff` never checks locally (Clikgate still enforces your setting).
- When private mode is on, only `goal`, `click_id`, `code`, `reference`, `value`, `currency`, `provider`, `is_first`, `occurred_at`, `consent`, `kept_by`, `browser_engine` and `platform` are sent, plus `label` (the API accepts it only when an Owner allows labels in private mode) and the three hashed identifiers (accepted only while an ad network destination matches by hashed email or phone). Anything else (`Metadata`, emails, customer IDs, …) is refused **before sending** with a `PrivateModeFieldRejectedError`, whose `Field` names the field, never its value.
- References are redacted in logs and in `SendFailure` (`[redacted]`).
- If the setting can't be loaded, the SDK assumes private mode is on.

## Links

```go
link, err := client.Links.Create(ctx, clikgate.Params{
	"destination_url": "https://example.com/spring",
	"og_title":        "Spring sale",
	"og_image_url":    "https://example.com/og.png",
})
if err == nil {
	log.Print(link.Warnings, link.DomainBadge) // e.g. [{no_preview …}], "premium" on ciz.to links
}

result, err := client.Links.Update(ctx, link.ID, clikgate.Params{"destination_url": "https://example.com/summer"})
if err == nil && !result.Applied {
	log.Print("waiting for a second approver: ", result.ChangeRequest.ID)
}

it := client.Links.List(clikgate.Params{"status": "active"}) // pages are fetched as you go
for it.Next(ctx) {
	log.Print(it.Current().ShortURL)
}
if err := it.Err(); err != nil {
	return err
}

// Filter by your own link metadata (sent as metadata[seller_id]=sel_ada); analytics take it too.
it = client.Links.List(clikgate.Params{"metadata": map[string]string{"seller_id": "sel_ada"}})
ada, err := client.API.Analytics.AnalyticsSummary(ctx, &api.AnalyticsSummaryParams{
	From:     time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC),
	To:       time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC),
	Metadata: map[string]string{"seller_id": "sel_ada"},
})
```

- Lists return an `*Iter[T]`: call `Next(ctx)` until it returns `false`, then check `Err()`. Go 1.22 has no range-over-function loops; on Go 1.23 and newer you can also write `for link, err := range it.All(ctx)`. `Collect(ctx, max)` gathers items into a slice, and `ListPage` fetches one page.
- With a `cg_test_` key, links use `dev.ciz.to`. Their destination may be one of Clikgate's test pages: `clikgate-test:inspect`, `clikgate-test:checkout`, `clikgate-test:app-open` or `clikgate-test:store`.
- A locked link fails with a `LinkLockedError` (`errors.Is(err, clikgate.ErrLinkLocked)`, and also `ErrConflict`).
- `Links.Create` and `Links.Update` take `clikgate.Params` with the API's field names; in an update, a `nil` value is sent as JSON null and clears that field. `Link` has every field of the API's link, and `RawJSON()` keeps fields added later.
- `Links.Archive(ctx, id)`, `Pause`, `Resume`, `Get` and `GetByReference(ctx, "order-1001")` return the link; `Links.QR(ctx, id, clikgate.QROptions{Format: "png"})` returns the image.
- `Clicks.Get(ctx, clickID)` returns one click: the click's time, link, campaign, country and device type, and whether it looks like a bot.

## Referrals

```go
referrer, err := client.Referrals.GetOrCreateReferrer(ctx, programID, clikgate.GetOrCreateReferrerParams{CustomerID: user.ID, DisplayName: user.FirstName})
if err == nil {
	log.Print(referrer.Code, referrer.URL, *referrer.Created) // Created: true when it was just made
}
existing, err := client.Referrals.FindReferrer(ctx, programID, clikgate.FindReferrerParams{Code: "ADA42"}) // nil, nil when there is none

it := client.Referrals.List(clikgate.ReferralListParams{ProgramID: programID, Status: "qualified"})
for it.Next(ctx) {
	referral := it.Current()
	if referral.Reward != nil && referral.Reward.Referrer != nil {
		log.Print(referral.Referee.CustomerID, referral.Reward.Referrer.Amount)
	}
}
_, err = client.Referrals.CompleteStep(ctx, referralID, clikgate.CompleteStepParams{Goal: "first_order", OccurredAt: clikgate.Time(order.PaidAt), Value: "1500.50", Currency: "NGN"})
_, err = client.Referrals.Qualify(ctx, referralID, "Checked by support") // or Disqualify
jobs, err := client.Referrals.ImportReferrers(ctx, programID, []clikgate.ReferrerImportRow{{CustomerID: "user-42", ExternalCode: "ADA-OLD"}})
_, err = client.Referrals.BlockReferrer(ctx, referrer.ID, "Fake installs") // UnblockReferrer, UpdateReferrer

// Your organisation's default programme, without its ID (it covers your website and every app)
mine, err := client.Referrals.GetOrCreateDefaultReferrer(ctx, clikgate.GetOrCreateReferrerParams{CustomerID: user.ID, AppID: clikgate.String("app_01J…")})

// Programmes: archive (never deleted), restore (comes back paused), pause, resume, make the default
program, err := client.Referrals.ArchiveProgram(ctx, programID)
_, err = client.Referrals.RestoreProgram(ctx, programID)
_, err = client.Referrals.ResumeProgram(ctx, programID)          // or PauseProgram
_, err = client.Referrals.MakeDefaultProgram(ctx, programID, "") // an app ID for one app's default
```

- **The default programme.** Every organisation has a default programme in Live and one in Test (`IsDefault`). It
  covers your website and every app. `GetOrCreateDefaultReferrer` puts the referrer in it; with `AppID`, that app's
  own default programme is used when it has one, and the referrer's link opens that app (`GetOrCreateReferrer` takes
  `AppID` too). A new referrer in a paused or archived programme is a `ConflictError` (`program_paused`,
  `program_archived`), and so is `no_destination` while your organisation has neither a website nor an app; an app
  that isn't in the programme is an `InvalidRequestError` (`unknown_app`).
- **Programmes.** `ArchiveProgram` keeps the programme's links and codes working, takes no new referrers or referrals,
  and lets in-flight referrals finish. The default (your organisation's or an app's) can't be archived
  (`ConflictError`, `default_program`): make another programme the default first. `RestoreProgram` brings it back
  paused. Each returns a `*ReferralProgram` with `IsDefault`, `DefaultForAppID`, `Locked` (the plan doesn't include
  referrals), `ArchivedAt` and `Qualification` (`nil` while no rule is set: referrals are recorded but never
  qualify, and `Qualify` is a `ConflictError`, `qualification_not_set`).
- **One new user, one programme.** A new user is credited in the first programme whose link or code they used. A later
  attempt in another programme is a referral with status `already_referred`, plus `WinningReferralID` and
  `WinningProgramID`; it earns nothing. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- `GetOrCreateReferrerParams`: `Code` is your own Clikgate code for a new referrer instead of a generated one. It is
  3-32 letters, digits, `-` or `_`, stored as you send it, and unique in your organisation ignoring case. A code
  that is taken is a `ConflictError` (`409 code_taken`); a bad format is an `InvalidRequestError` (`422 invalid_code`),
  and so is a code that ends in a hyphen and one letter, such as `ADA-w`, which is kept for share links (`422 reserved_link_ending`). `ExternalCode` (2-64 characters)
  is an extra code from an older referral system that keeps working alongside the Clikgate code. Both apply only when
  the referrer is created: an existing referrer is returned unchanged. `UpdateReferrer(ctx, id, clikgate.UpdateReferrerParams{ExternalCode: …})`
  replaces the extra code later; the Clikgate `Code` can't be changed.
- Results are typed (`Referrer`, `Referral`, `ReferralProgram`, `RewardInfo`, `Job`). `CustomerID` holds the API's
  `customer_user_id` on referrers and on a referral's `Referrer` and `Referee`.
- Reward sides keep `AmountMinor` (minor units) and gain `Amount`, the same value in normal units as a decimal string
  with the currency's digits (`50000` NGN is `"500.00"`, `1500` JPY is `"1500"`). Clikgate never pays rewards.
- `ImportReferrers` sends 1000 rows per request and returns one job per request.

### Custom referral codes

Codes you make by hand inside a referral programme: for a person (by your customer ID), a partner (a creator or
agent) or a campaign with no person (radio, events, posters). Each has its own short link and QR code, optional
dates, a use limit, platforms and countries. Custom referral codes must be turned on for your organisation.

```go
check, err := client.ReferralCodes.Check(ctx, "LAGOSFAIR") // nothing is made
if err == nil && !check.Available {
	log.Print(check.Reason, check.Suggestions) // taken or invalid, and 3 free codes
}

code, err := client.ReferralCodes.Create(ctx, clikgate.ReferralCodeCreateParams{
	ProgramID:  programID,
	Owner:      clikgate.ReferralCodeOwnerCustomer(user.ID, user.FirstName),
	Code:       "LAGOSFAIR", // or Generate: true for an 8-character code
	ValidUntil: clikgate.Time(fairEnds),
	MaxUses:    clikgate.Int(500),
	Platforms:  []string{"ios", "android"},
	Countries:  []string{"NG"},
})
if err == nil {
	log.Print(code.Code, code.URL, code.QRPath)
}

radio, err := client.ReferralCodes.Create(ctx, clikgate.ReferralCodeCreateParams{ProgramID: programID,
	Owner: clikgate.ReferralCodeOwnerCampaign("Radio Lagos"), Generate: true})

_, err = client.ReferralCodes.Update(ctx, code.ID, clikgate.ReferralCodeUpdateParams{MaxUses: clikgate.Int(1000), ClearValidUntil: true})
_, err = client.ReferralCodes.Disable(ctx, radio.ID) // Enable turns it back on

it := client.ReferralCodes.List(clikgate.ReferralCodeListParams{ProgramID: programID, Origin: "custom", Status: "active"})
for it.Next(ctx) {
	c := it.Current()
	if c.Stats != nil {
		log.Print(c.Code, c.Stats.SignUps, c.Stats.NewPayingCustomers, c.Stats.ConfirmedRevenue) // minor units
	}
}
```

- **Owners:** `ReferralCodeOwnerCustomer(customerID, displayName)` (your customer ID, sent as `customer_user_id`;
  found or made as a referrer of the programme), `ReferralCodeOwnerReferrer(referrerID)`,
  `ReferralCodeOwnerPartner(partnerID)`, `ReferralCodeOwnerCampaign(name)` (a new campaign owner) and
  `ReferralCodeOwnerCampaignReferrer(referrerID)` (an existing one). An owner is found by customer ID only, never by
  email or phone.
- **Code or Generate:** a typed `Code` is 4-20 letters and digits (kept in upper case). Neither or both is an
  `InvalidRequestError` (`code_or_generate`); a code in use is a `ConflictError` (`code_taken`, with 3 free codes in
  the error's raw `suggestions`). `Suggest` gives one free 8-character code.
- **Update** sends only the fields set; `ClearValidFrom`, `ClearValidUntil`, `ClearMaxUses` and `ClearLabel` send
  JSON null and remove them. `Code` and `ProgramID` change only before the first use (`code_locked`). Programme codes
  (`Origin` `"program"`) are listed too but are read-only here (`program_code_read_only`): change them through the
  referrer.
- `Disable` and `Enable` are safe to repeat. A disabled code answers like an unknown code; it is never deleted or
  given to anyone else.
- Errors (`errors.Is` with the sentinels): `ErrCustomReferralCodesUnavailable` (a `PermissionError`);
  `ErrCodeTaken`, `ErrOwnerCodeLimit`, `ErrCodeLocked`, `ErrPartnerInOtherProgram` and `ErrProgramCodeReadOnly` (a
  `ConflictError`); `ErrCodeOrGenerate`, `ErrInvalidOwner`, `ErrInvalidValidity`, `ErrInvalidPlatforms`,
  `ErrInvalidCountries` and `ErrInvalidUpdate` (an `InvalidRequestError`); `ErrDailyCodeLimit` (a `RateLimitError`).
- An empty code ID, programme ID, customer ID or `Check` code, or no `Owner` on `Create`, is an
  `InvalidRequestError` (`invalid_argument`, `Param` the argument) and nothing is sent. Customer IDs and owner
  display names are never logged.

### Creator programme: decisions and rewards

Your server can decide on creator earnings, confirm the in-app rewards it gives, link creators to your users and add
statement adjustment notes. Clikgate records; you give: nothing here moves money.

```go
event, err := client.Webhooks.Verify(body, r.Header.Get("Clikgate-Signature"), secret)
if earning := event.AsCreatorCommission(); earning != nil && event.Type == clikgate.EventTypePartnerEarningDecisionNeeded {
	if kycPassed(earning.CustomerID) {
		_, err = client.CreatorProgramme.Approve(ctx, earning.ProgramID, earning.ID)
	} else {
		_, err = client.CreatorProgramme.Hold(ctx, earning.ProgramID, earning.ID, clikgate.CreatorHoldParams{Days: 30, ReasonCode: clikgate.RejectReasonOther})
	}
}
if reward := event.AsCreatorReward(); reward != nil && event.Type == clikgate.EventTypePartnerRewardDeliveryRequested {
	grant := grantOnce(reward.IdempotencyKey, reward.ExternalUserID, reward.RewardKey) // give it once per key
	_, err = client.CreatorProgramme.MarkDelivered(ctx, reward.ProgramID, reward.EarningID, clikgate.CreatorDeliveredParams{Reference: grant.ID})
}
_, err = client.CreatorProgramme.LinkUser(ctx, programID, partnerID, clikgate.CreatorLinkUserParams{ExternalUserID: user.ID})
```

- `Approve`, `Reject`, `Hold` (1 to 90 more days) and `Reverse` take a `RejectReason…` constant and an optional note
  creators never see. Clikgate's own checks come first (`ErrClikgateChecksFlagged`); more than 90 extra hold days is
  `ErrHoldExtensionLimit`; an approved earning is reversed, not rejected (`ErrEarningApprovedUseReverse`). After an
  earning is paid or given, `Reverse` is `ErrSettledUseAdjustment`: use
  `AddStatementAdjustment`. `MarkDelivered` (idempotent), `MarkDeliveryFailed` (`DeliveryFailReason…`),
  `RetryDelivery` and `MarkGiven` handle in-app rewards. Without a linked user, `reward.Partner` holds the creator's
  ID, code, name and email to match. Settings: `GetDecisionSettings` / `UpdateDecisionSettings`, `GetMilestones` /
  `UpdateMilestones` (replaces the list; nil or empty removes them all), plus `GetLinkedUser` and
  `ListStatementAdjustments`. Events: `AsCreatorReward`, `AsCreatorCommission`, `AsCreatorUserLink`
  (`partner.user_linked` / `partner.user_unlinked`), `AsCreator` (other `partner.*`) and `AsCreatorMilestone`.
- Reads: `ListEarnings` / `ListEarningsPage`, `ListCreators` / `ListCreatorsPage`, `GetCreator`, and `AddCreator` with
  an optional `ExternalUserID`. `CreateTestReward` (test key) makes a test in-app reward.
- API keys need `partners`, plus `partners:decide` for writes; creator rewards automation must be turned on
  (`ErrCreatorRewardsAutomationUnavailable`). External user IDs, emails and notes are never logged.

## Privacy, people, installs and codes

```go
_, err := client.Privacy.CreateRequest(ctx, clikgate.PrivacyRequestParams{Type: "erasure", SubjectType: "customer_user", SubjectID: user.ID})
person, err := client.People.Get(ctx, "per_01J…")
it := client.People.Search("Ada", clikgate.PeopleSearchOptions{}) // the text is sent in the body
for it.Next(ctx) {
	log.Print(it.Current().ID, it.Current().Label)
}
_, err = client.People.SetLabel(ctx, person.ID, "Ada (VIP)")            // ClearLabel removes it
install, err := client.Installs.GetByCustomer(ctx, user.ID, "app_01J…") // or GetByInstallation
redemption, err := client.Codes.Redeem(ctx, clikgate.CodeRedeemParams{ExternalID: "POS-991", Code: "ADA42", Channel: "pos", AgentID: "agent-9"})
```

## Customers and segments

The Customer Trail, by your own customer ID (the one you identify users with): how each customer first arrived, what
they did since and what they have paid so far (confirmed payments only). Segments are groups of customers defined by
rules; membership updates by itself. Growth plan and above.

```go
customer, err := client.Customers.Get(ctx, user.ID) // the ID is sent in the body, never in a URL
if err == nil {
	log.Print(customer.Status.Name, customer.PaidSoFar.AmountMinor, customer.FirstArrivedFrom.Channel, customer.Segments)
}

it := client.Customers.List(clikgate.CustomerListParams{
	Filters: &clikgate.CustomerFilters{Status: []string{"repeat"}, FirstSeenFrom: "2026-09-01"},
	Sort:    "-paid_minor",
})
for it.Next(ctx) {
	log.Print(it.Current().CustomerID, it.Current().ConfirmedPayments)
}

timeline, err := client.Customers.Timeline(ctx, user.ID, clikgate.CustomerTimelineOptions{Limit: 50}) // newest first
older, err := client.Customers.Timeline(ctx, user.ID, clikgate.CustomerTimelineOptions{Before: clikgate.DateTime(timeline.NextCursor)})

_, err = client.Customers.SetAttributes(ctx, user.ID, map[string]any{"plan": "gold", "orders_this_year": 3, "trial_source": nil}) // nil removes one

deletion, err := client.Customers.Delete(ctx, user.ID) // trail, attributes and segment memberships
_, err = client.Customers.GetDeletion(ctx, deletion.ID)

segment, err := client.Segments.Create(ctx, clikgate.SegmentCreateParams{
	Name: "Ready to buy again",
	Rules: map[string]any{"match": "all", "conditions": []any{
		map[string]any{"type": "status", "values": []string{"first_time_buyer"}},
		map[string]any{"type": "goal", "goal_key": "added_to_cart", "when": map[string]any{"type": "last_days", "days": 30}},
	}},
})
list, err := client.Segments.List(ctx) // list.Data, list.Limit, list.Used
members := client.Segments.Members(segment.ID, clikgate.SegmentMembersOptions{})
for members.Next(ctx) {
	log.Print(members.Current().CustomerID, members.Current().JoinedAt)
}
summary, err := client.Segments.Summary(ctx, segment.ID) // size history, joined and left, where it is used
_, err = client.Segments.Update(ctx, segment.ID, clikgate.SegmentUpdateParams{ClearDescription: true})
err = client.Segments.Delete(ctx, segment.ID)
```

- **Attributes:** up to 50 per customer; names like `plan` (`^[a-z][a-z0-9_]{0,39}$`), values text (up to 100
  characters), numbers or true/false. The API refuses (`InvalidRequestError`, code `attribute_not_allowed`) values
  that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as
  `name`, `first_name`, `email`, `phone`, `address`, `bvn` or `dob`. Never store names or contact details.
- `segment.Size` (an `*int64`) is always the exact number, 0 to 9 too (`SizeText` says it in words: "3 customers
  now"); `MembersPage(...).Total` is exact as well.
- Webhooks: `event.AsCustomerStatusChange()` (`customer.status_changed`) and `event.AsSegmentMembership()`
  (`segment.entered`, `segment.left`) give the customer ID, the status or segment ID and the time. `CustomerID` is
  `""` once the customer was deleted.
- Errors: `PermissionError` with `customer_trail_unavailable` or `segments_unavailable` while the feature is off for
  your organisation, and `segment_limit_reached`; `NotFoundError` with `customer_not_found`; `ConflictError` with
  `segment_in_use`.

### Tags, manual groups and exports

```go
tagged, err := client.Customers.SetTags(ctx, user.ID, clikgate.CustomerTagsParams{Add: []string{"vip"}, Remove: []string{"trial"}}) // tagged.Tags
tags, err := client.Customers.ListTags(ctx) // tags.Data: Tag, Customers (nil under 10), CustomersText; most used first
vips := client.Customers.List(clikgate.CustomerListParams{Filters: &clikgate.CustomerFilters{Tag: []string{"vip"}}})

group, err := client.Segments.Create(ctx, clikgate.SegmentCreateParams{Name: "Beta testers", Kind: clikgate.SegmentKindManual}) // no rules
change, err := client.Segments.AddMembers(ctx, group.ID, []string{user.ID, other.ID}) // up to 1000 IDs
if err == nil {
	log.Print(change.Changed, change.Unchanged, change.NotFound, change.SizeText)
}
_, err = client.Segments.RemoveMembers(ctx, group.ID, []string{user.ID})

csv, err := client.Customers.Export(ctx, clikgate.CustomerExportParams{
	ViewID:  "ctv_…",
	Filters: &clikgate.CustomerFilters{Status: []string{"repeat"}, Tag: []string{"vip"}},
	Columns: []clikgate.ExportColumn{clikgate.ExportColumnCustomerId, clikgate.ExportColumnStatus, clikgate.ExportColumnPaidSoFarMinor, clikgate.ExportColumnCurrency},
})
if err == nil {
	err = os.WriteFile("repeat-customers.csv", []byte(csv), 0o600)
}
```

- **Tags:** up to 50 per customer, 40 characters each (letters, digits, spaces and `-_.:`). The API refuses tags that
  look like an email address, a phone number or another contact detail (`InvalidRequestError`, `tag_not_allowed`).
- **Manual groups** (`Kind: clikgate.SegmentKindManual`) have no rules; your server adds and removes people by
  customer ID. A rules segment answers `ConflictError` (`not_a_manual_group`). IDs not in the Customer Trail are
  counted in `NotFound`.
- **Tag filter:** `CustomerFilters.Tag` (up to 20 tags) finds the customers with any of them, compared without case,
  in `List`, `ListPage` and `Export`. `ListTags` gives up to 200 tags in use.
- **Exports** return the CSV text. The `ExportColumn…` constants are generated from the API's column list; an unknown
  or repeated column is an `InvalidRequestError` (`invalid_columns`). Every export is recorded in your organisation's
  audit log.
- Error codes (`err.Code`): `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`, `invalid_columns` and
  `manual_group_rules` (`KindInvalidRequest`), `not_a_manual_group` (`KindConflict`). Each has a sentinel for
  `errors.Is`: `ErrInvalidTag`, `ErrTagNotAllowed`, `ErrNoTags`, `ErrTooManyTags`, `ErrInvalidColumns`,
  `ErrManualGroupRules`, `ErrNotAManualGroup`; question answers add `ErrQuestionBlocksUnavailable`,
  `ErrTapToRevealUnavailable` and `ErrInvalidCursor`.
- `summary.Last7Days.Joined` (and `Left`, and `Last30Days`) are always the exact numbers. `JoinedFewerThan10`
  and `LeftFewerThan10` stay so existing code compiles; they are false.

## Question answers

What people answered in the question blocks of your in-app messages: choices, ratings 1 to 5, short text (masked) and
skips.

```go
answers := client.QuestionAnswers.List("iam_…", clikgate.QuestionAnswerListOptions{QuestionID: "q_size"})
for answers.Next(ctx) {
	a := answers.Current()
	log.Print(a.OptionIDs, a.Rating, a.CustomerID) // newest first
}
page, err := client.QuestionAnswers.ListPage(ctx, "iam_…", clikgate.QuestionAnswerListOptions{Limit: 200})
mine := client.QuestionAnswers.Lookup(user.ID, clikgate.QuestionAnswerLookupOptions{MessageID: "iam_…"}) // one customer's answers, every page
for mine.Next(ctx) {
	log.Print(mine.Current().QuestionID)
}
first, err := client.QuestionAnswers.LookupPage(ctx, user.ID, clikgate.QuestionAnswerLookupOptions{Limit: 50}) // next: StartingAfter: first.NextCursor

summary, err := client.QuestionAnswers.Summary(ctx, "iam_…")
if err == nil {
	for _, q := range summary.Questions {
		log.Print(q.QuestionID, q.ResponsesText, q.AverageRating)
	}
}
csv, err := client.QuestionAnswers.Export(ctx, "iam_…")
```

- Groups of 1 to 9 people are `nil` and shown as "Fewer than 10"; a number hidden only so that a small group can't
  be worked out by subtraction has `Withheld: true` ("Hidden"). Answers from people Clikgate doesn't know are counted
  apart, as totals only (`Anonymous`).
- `Text` is masked (`[phone]`, `[email]`, `[number]`) and `nil` when your key may not see it. The CSV's `text` column
  is filled only for Owners and Admins.
- Errors: `PermissionError` with `question_blocks_unavailable` while question blocks are off for your organisation
  (`tap_to_reveal_unavailable` for the Reveal block, from the `api` package's in-app message calls);
  `InvalidRequestError` with `private_mode` for `Lookup` in private mode, and `invalid_cursor` for a cursor the API
  can't read.

## Flows, website messages, discount codes and customer imports

**Flows** are journeys people move through (waits, messages, splits, actions); you build their steps in the
dashboard's flow editor. **Website messages** are the bars, pop-ups, corners and inline messages the web script
shows on your website. Both need the plan that includes them and are turned on per organisation. Optional fields
are a pointer to a params struct: `nil` for none.

```go
// Add your customers to a live flow that starts by hand (your own customer IDs, in the body, never logged).
result, err := client.Flows.AddPeople(ctx, flowID, []string{user.ID})
if err == nil {
	log.Print(result.Accepted, result.Unknown) // Unknown: customer IDs Clikgate doesn't know
}
_, err = client.Flows.AddSegment(ctx, flowID, "seg_…")
_, err = client.Flows.RemovePeople(ctx, flowID, []string{user.ID})

flows := client.Flows.List(&clikgate.FlowListParams{Status: "live"})
for flows.Next(ctx) {
	f := flows.Current()
	log.Print(f.Name, f.PeopleInFlowText) // PeopleInFlow is nil when 1 to 9
}
check, err := client.Flows.Check(ctx, flowID, nil)
flow, err := client.Flows.Publish(ctx, flowID, &clikgate.FlowPublishParams{MovePolicy: clikgate.MovePolicyStay, Note: "Shorter wait"})

results, err := client.Flows.Results(ctx, flowID, &clikgate.FlowReportParams{From: "2026-11-01", To: "2026-11-30"})
if err == nil && results.Totals.Entered != nil {
	log.Print(*results.Totals.Entered, results.Totals.ConfirmedRevenueMinor, results.Lift.Verdict)
}
byCountry, err := client.Flows.Breakdown(ctx, flowID, clikgate.BreakdownCountry, nil)
csv, err := client.Flows.Export(ctx, flowID, &clikgate.FlowExportParams{Report: clikgate.FlowReportSteps})

seen, err := client.WebsiteMessages.Results(ctx, messageID, nil)
bar, err := client.WebsiteMessages.Create(ctx, &clikgate.WebsiteMessageCreateParams{
	Name:    "Free delivery bar",
	Format:  clikgate.WebsiteMessageTopBar,
	Content: map[string]any{"blocks": []any{map[string]any{"type": "text", "text": "Free delivery today"}}},
	Domains: []string{"shop.example.ng"},
})
```

- **Flows** (`client.Flows`): `List` / `ListPage` (`FlowListParams`: `Status`, `Q`, `From`, `To`, `Limit`, the page
  carries the period totals), `Get`, `Create`, `Update`, `Archive`, `Check`, `Publish`, `Approve`, `Reject`, `Pause`,
  `Resume`, `Duplicate`, `Versions`, `GetVersion`, `RestoreVersion`, `AddPeople`, `AddSegment`, `RemovePeople`,
  `RemoveEveryone`, `Results` and `Performance` (`FlowReportParams`), `AbTests` (`ReportPeriod`), `AbTestBreakdown`,
  `PickAbTestWinner`, `Breakdown` and `Export` (CSV text: `FlowReportResults`, `FlowReportSteps`,
  `FlowReportAbTests`). `Definition` and `Canvas` are maps, sent and returned as given.
- **Website messages** (`client.WebsiteMessages`): `List` / `ListPage` (`WebsiteMessageListParams`: `Status`, `Q`,
  `Limit`), `Get`, `Create`, `Update` (only the fields
  set; `Extra` for other wire fields, a `nil` value clears one), `Archive`, `Versions` (`*WebsiteMessageVersionList`), `Checks` (`*WebsiteMessageChecks`,
  `Problems` with `Path`, `Code`, `Message`, `Severity`), `Publish`,
  `Approve`, `Pause`, `End`, `Duplicate`, `Reject`, `PickWinner`, `Results` and `AbBreakdown`.
- **Periods** are dates (`YYYY-MM-DD`) in your organisation's time zone, the last 30 days by default. Categories
  (`Breakdown…` constants: `source`, `campaign`, `partner`, `agent`, `segment`, `platform`, `app_language`,
  `country`, `has_app`, `paid_before`, `customer_kind`) are sent as given.
- **One version of a flow:** `VersionID` (`flv_…`) in the options of `Results`, `Performance`, `Export`, `AbTestsWithOptions`,
  `BreakdownWithOptions` and `AbTestBreakdownWithOptions`, e.g.
  `client.Flows.AbTestsWithOptions(ctx, flowID, &clikgate.FlowReportParams{VersionID: versionID})`. The default is every version.
- **Small numbers:** a count of 1 to 9 people is `nil` (a `*int`), and so is a number hidden only so that a small
  group can't be worked out by subtraction; rates made from them are `nil` too (`*float64`). `Hidden` maps each such
  field to why (`clikgate.HiddenFewerThan10`, `clikgate.HiddenWithheld`), and the `…Text` fields give the words to show.

**Discount code lists** hold the codes a flow step gives out, each once. **Customer imports** send your existing
customers and their past payments from your server; the import runs in the background.

```go
list, err := client.DiscountCodeLists.Create(ctx, &clikgate.DiscountCodeListCreateParams{Name: "December 10% off", LowCodesAlert: clikgate.Int(50)})
upload, err := client.DiscountCodeLists.AddCodes(ctx, list.ID, codes) // 1 to 10,000 codes, never logged
if err == nil {
	log.Print(upload.Added, upload.Duplicates, upload.RefusedByReason["looks_personal"]) // row numbers, never codes
}

imp, err := client.CustomerImports.ImportRows(ctx, []clikgate.ImportRow{{
	CustomerID:    user.ID,
	CustomerSince: clikgate.Time(user.CreatedAt),
	Attributes:    map[string]any{"plan": "gold"},
	Payments:      []clikgate.ImportPayment{{AmountMinor: 250000, Currency: "NGN", PaidAt: clikgate.Time(order.PaidAt)}},
}})
imp, err = client.CustomerImports.Get(ctx, imp.ID) // Status: queued, running, done, failed or refused
```

- `DiscountCodeLists`: `List`, `Get`, `Create`, `Update`, `Delete` and `AddCodes`. `CustomerImports`: `ImportRows`
  (1 to 10,000 rows), `List` (the 20 newest) and `Get`. Attributes follow the Customer Trail rules: no names or
  contact details (`attribute_not_allowed`).
- An empty ID, reason, path key, variant or category, and an empty `customerIDs`, `codes` or `rows`, is an
  `InvalidRequestError` (`invalid_argument`, `Param` the argument) and nothing is sent.
- Errors (`errors.Is` with the sentinels): `ErrFlowsUnavailable`, `ErrWebsiteMessagesUnavailable`,
  `ErrPublishNotAllowed` and `ErrPlanRequired` (a `PermissionError`); `ErrFlowNotLive`, `ErrFlowNotManual`,
  `ErrFlowNotPaused`, `ErrLiveFlowLimit` and `ErrNotWaitingForApproval` (a `ConflictError`); `ErrPeopleMissing`,
  `ErrPeriodInvalid`, `ErrPeriodTooLong`, `ErrTooManyCodes` and `ErrAttributeNotAllowed` (an `InvalidRequestError`).
- The SDK never logs customer IDs, discount codes, attributes, payment amounts of imported rows or CSV contents.

## Uninstalls reported by your server

Your server already sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase
answers that a device is gone, the app was uninstalled: tell Clikgate, and uninstall tracking works without giving
Clikgate your push keys or device tokens. No method here takes a device token. Store the installation ID next to each
device token: read it with `clikgate.InstallationFromRequest(r)` on the call where your app registers its push token.

```go
// After each push your server sends:
switch clikgate.PushResultFromAPNs(res.StatusCode, body) { // or clikgate.PushResultFromFCM(errorCode)
case clikgate.PushResultUnregistered:
	_, err = client.Installations.ReportUninstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: "apns"})
case clikgate.PushResultDelivered:
	_, err = client.Installations.ReportStillInstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: "apns"})
} // never report PushResultOther: a bad token, a quota or a network problem says nothing about the app

// Many at once (at most 500 items; the SDK never splits a batch):
res, err := client.Installations.ReportPushResults(ctx, []clikgate.PushResultItem{
	{AppID: appID, InstallationID: a, Result: clikgate.PushReportUnregistered, Provider: "fcm"},
	{AppID: appID, InstallationID: b, Result: clikgate.PushReportNoPushToken},
})
if err == nil {
	for _, out := range res.Results {
		log.Print(out.Index, out.Outcome) // applied, duplicate, stale, unknown_installation or route_off
	}
}

// The webhook installation.uninstall_check_requested asks about installations your pushes don't reach:
if req := event.AsUninstallCheckRequest(); req != nil {
	for _, inst := range req.Installations {
		// send your own silent push to inst.InstallationID, then report the answer before req.RespondBy:
		client.Installations.ReportStillInstalled(ctx, inst.InstallationID, clikgate.ReportPushResultParams{AppID: req.AppID, CheckRequestID: req.ID})
	}
}
check, err := client.Installations.GetCheckRequest(ctx, "ucr_…") // Status, AnsweredCount and each answer

// Turn the routes on or off for one app (only what you set changes), and see what arrived
_, err = client.Installations.UpdateUninstallTracking(ctx, appID, clikgate.UpdateUninstallTrackingParams{
	Enabled: clikgate.Bool(true), ServerReports: clikgate.Bool(true), ServerCheckRequests: clikgate.Bool(true),
	ClikgatePush: clikgate.ClikgatePushOff,
})
tracking, err := client.Installations.GetUninstallTracking(ctx, appID) // Routes, LastReportAt, AnswerRate7d
```

- `ReportUninstalled`, `ReportStillInstalled` and `ReportNoPushToken` (`ReportPushResultParams`: `AppID`,
  `ObservedAt`, `Provider`, `CheckRequestID`; `ReportNoPushToken` doesn't send `Provider`) send a batch of one and
  return its `*PushResultOutcome`. `ReportPushResults` takes `[]clikgate.PushResultItem` (`AppID`, `InstallationID`,
  `Result`, `ObservedAt`, `Provider`, `CheckRequestID`) and returns `*PushResults`, one outcome per item: one bad item
  never fails the batch. Results and outcomes are plain strings, so a value added later works.
- `ObservedAt` is when the provider answered (`clikgate.Time(t)` or RFC 3339 text); unset, it is the client clock's
  now. The API calls a time more than 5 minutes ahead, or before the app was last seen, `stale`.
- An empty installation ID or app ID is an `InvalidRequestError` (`invalid_argument`, `Param` the argument, `Index`
  set for an item), no items is `invalid_argument` (`items`) and more than 500 is `too_many_items`
  (`errors.Is(err, clikgate.ErrTooManyItems)`); nothing is sent. Each call has its own random idempotency key, reused
  across its retries, and the API applies a report once anyway: the same uninstall again is `duplicate`.
- `PushResultFromAPNs(status, body)` (`body`: a string, `[]byte`, a parsed map or `nil`) gives `PushResultDelivered`
  for 200, `PushResultUnregistered` for 410 with the reason `Unregistered`, else `PushResultOther`.
  `PushResultFromFCM(err)` gives `PushResultDelivered` for `nil` or `""`; `UNREGISTERED`, `NOT_FOUND` (any case) and
  `messaging/registration-token-not-registered` are `PushResultUnregistered`; a map is the FCM HTTP v1 error body.
- The key needs the `installs:write` scope. Installation IDs are never logged, and never in the errors the SDK makes.

## Push sent by Clikgate

This is one of two ways to send push. When you don't want Clikgate to hold your push keys, your own server sends it: see [Messages your server sends](#messages-your-server-sends).

An app can let Clikgate send its flow push messages. Upload the app's Apple push key (APNs `.p8`) or Firebase service
account once; the same keys serve Clikgate's uninstall checks, which have their own switch (`ClikgatePush` in
`UpdateUninstallTracking`). Sending is off until you turn it on; while it is off, a flow's push step can't be
published. Clikgate stores only the device push token the app's SDK registers, never names, emails or phone numbers.

```go
// Upload the app's key (it replaces the one stored before; the answer never holds the key)
cred, err := client.Push.SetAPNsCredentials(ctx, appID, clikgate.APNsCredentialsParams{
	KeyID: keyID, TeamID: teamID, Topic: "com.shop.app", P8: p8, // Environment: clikgate.APNsEnvironmentSandbox
})
cred, err = client.Push.SetFCMCredentials(ctx, appID, clikgate.FCMCredentialsParams{
	ProjectID: "shop-prod", ServiceAccountJSON: string(serviceAccountFile), // or the parsed file (a map)
})

// Check the key with one silent push to your own test device, then turn sending on
res, err := client.Push.TestCredentials(ctx, appID, clikgate.TestPushCredentialsParams{
	Provider: clikgate.PushProviderFCM, Token: testDeviceToken, // ValidateOnly: clikgate.Bool(true) (Firebase only)
})
log.Print(res.Result, res.ProviderReason) // accepted, unregistered, bad_token, auth_error, rate_limited or error
_, err = client.Push.UpdateSending(ctx, appID, clikgate.UpdatePushSendingParams{ClikgateSends: clikgate.Bool(true)})

status, err := client.Push.GetSendingStatus(ctx, appID) // ClikgateSends, UninstallChecks, Credentials, Last7Days
list, err := client.Push.ListCredentials(ctx, appID)     // Status untested, valid or invalid; LastError
err = client.Push.DeleteCredentials(ctx, appID, clikgate.PushProviderAPNs)

// Delivery counts per push step of a flow (StepID narrows it to one step)
results, err := client.Flows.PushResults(ctx, "flw_…", clikgate.FlowPushResultsParams{})

// The webhook app.push_credentials_invalid: Apple or Firebase refused the stored key
if cred := event.AsPushCredential(); cred != nil {
	log.Printf("push key for %s refused: %s", cred.AppID, cred.LastError) // upload a new one
}
```

- `UpdateSending` sends only the settings you set; no setting is an `InvalidRequestError` (`invalid_argument`,
  `settings`). Turning sending on needs a stored key that isn't marked invalid, else `push_credentials_missing`
  (`errors.Is(err, clikgate.ErrPushCredentialsMissing)`). Turning it off keeps the keys; device tokens are deleted 30
  days after both switches are off (`TokensDeleteAt`).
- The API refuses a p8 key it can't read (`ErrInvalidAPNsKey`), an iOS app's topic that isn't its bundle ID
  (`ErrTopicMismatch`), a service account it can't use (`ErrInvalidServiceAccount`) and `ValidateOnly` for `apns`
  (`ErrValidateOnlyNotSupported`). An unknown app, flow or provider key is a `NotFoundError`.
- An empty app ID, flow ID, provider, token, `KeyID`, `TeamID`, `Topic`, `P8`, `ProjectID` or `ServiceAccountJSON` is an
  `InvalidRequestError` (`invalid_argument`, `Param` the wire name) and nothing is sent. `UpdateSending` and
  `TestCredentials` send a random idempotency key, reused across their retries; the key uploads and
  `DeleteCredentials` (PUT and DELETE) send none.
- `GetSendingStatus` needs the `apps:read` scope, the other `Push` methods `apps:manage`, and `Flows.PushResults`
  `flows:read`. The p8 key, the service account and device tokens are never logged and never in the errors the SDK
  makes.

## Cart events from your server

When people add to cart on your app or website, your server can send the cart events itself. They go to the same
place as the website's cart events (the Customer Trail, the customer's cart and the flows that start on cart events).
Cart events are never goals, never charged and never on a meter.

```go
res, err := client.Carts.ReportEvents(ctx, clikgate.ReportCartEventsParams{
	CustomerID: user.ID, // or ClickID when there is no customer ID (private mode refuses CustomerID)
	Events: []clikgate.CartEvent{{
		EventID: eventID, Type: clikgate.CartEventAddToCart, ProductID: "sku_123",
		Quantity: clikgate.Int(2), UnitAmountMinor: clikgate.Int64(450000), Currency: "NGN",
	}},
})
if err == nil {
	log.Print(res.Accepted, res.Duplicates, res.Dropped, res.NotStored) // NotStored: "" or why nothing was stored
}
```

- Types: `add_to_cart`, `remove_from_cart`, `cart_viewed`, `checkout_started` (`CartEvent…` constants). `ProductID`
  is needed for `add_to_cart` and `remove_from_cart`. `EventID` is your own ID (8 to 64 letters, digits, `-` or `_`):
  an event sent again is applied once. `OccurredAt` unset is the client clock's now; events older than 7 days are
  dropped.
- `Consent` is the four-purpose consent object, as on goals. At most 50 events; no events is an
  `InvalidRequestError` (`invalid_argument`, `events`) and nothing is sent; the API checks the rest (`422`).
- The key needs the `conversions:write` scope. Customer IDs are never logged.

## Errors

Every error from a Clikgate call is a `*clikgate.Error`, with `Kind`, `Code`, `Message`, `HTTPStatus` (0 when no answer was involved), `RequestID`, `Param`, `Type`, `RetryAfter`, `Field`, `Index`, `Names` and `Raw`. Read it with `errors.As`, and test the class with `errors.Is` and the `Err…` sentinels:

```go
_, err := client.Links.Update(ctx, "lnk_…", clikgate.Params{"destination_url": "https://example.com/summer"})
var e *clikgate.Error
switch {
case errors.Is(err, clikgate.ErrLinkLocked):
	log.Print("the link is locked")
case errors.Is(err, clikgate.ErrRateLimit):
	if errors.As(err, &e) && e.RetryAfter != nil {
		log.Printf("slow down for %d s", *e.RetryAfter)
	}
case errors.As(err, &e):
	log.Printf("clikgate: %s (%s), request %s", e.Code, e.Param, e.RequestID)
}
```

| `Kind` / sentinel | When |
|---|---|
| `AuthenticationError` / `ErrAuthentication` | 401 |
| `PermissionError` / `ErrPermission` | 403: `plan_limit_reached` and `plan_feature_unavailable` (`e.RequiredPlan()`), `test_link_limit_reached` (`e.Limit()`), `cli_scope`, … |
| `InvalidRequestError` / `ErrInvalidRequest` | 4xx and local validation: `invalid_value`, `invalid_provider`, `unknown_provider`, `domain_mode_mismatch`, `test_destination_not_allowed` (`e.Allowed()`, `e.DocURL()`), … |
| `PrivateModeFieldRejectedError` / `ErrPrivateModeFieldRejected` | private mode refused a field (`Field`); also an `InvalidRequestError` |
| `NotFoundError` / `ErrNotFound` | 404 |
| `ConflictError` / `ErrConflict`, `LinkLockedError` / `ErrLinkLocked` | 409 (a `LinkLockedError` is also a `ConflictError`) |
| `IdempotencyError` / `ErrIdempotency` | 409 `idempotency_*` |
| `RateLimitError` / `ErrRateLimit` | 429, with `RetryAfter` |
| `ServerError` / `ErrServer` | 5xx |
| `NetworkError` / `ErrNetwork`, `TimeoutError` / `ErrTimeout` | the connection failed, or timed out; `errors.Is(err, context.Canceled)` and `context.DeadlineExceeded` work too |
| `SignatureVerificationError` / `ErrSignatureVerification` | webhook verification failed |
| `ConfigurationError` / `ErrConfiguration` | returned by `clikgate.New`; also by `Messages.Connect` without a send function (`ErrNoSender`) |
| `MissingVariablesError` / `ErrMissingVariables` | `Messages.Fill`: `Names` have no value and no fallback |
| `ClikgateServerOnlyError` / `ErrServerOnly` | an identity token made in a browser or phone build |

Every one is also `ErrClikgate`. The message never contains an API key, a secret, a request body, a value, a customer ID or a click ID.

**Background goals.** Failures of goals sent in the background can't be returned by the call that queued them, so they go to your `WithOnError` function (and are logged). It receives a `*clikgate.SendFailure` with the `*Error`, the `Operation`, the goals concerned (`Events`: goal key and reference, redacted in private mode) and `Dropped` (whether they won't be tried again). It is called from the SDK's goroutine: keep it quick, and don't call `Flush` or `Close` from it.

```go
client, err := clikgate.New(clikgate.WithOnError(func(err error) {
	var f *clikgate.SendFailure
	if errors.As(err, &f) && f.Dropped {
		log.Printf("clikgate dropped %d goal(s): %s", len(f.Events), f.Err.Code)
	}
}))
```

**A full queue.** The background queue holds 10,000 goals by default, as in the other SDKs (`WithMaxQueueSize`). When it is full, the oldest queued goal is dropped to make room for the new one: `Goal` returns a `SendFailure` for the dropped goal (`errors.Is(err, clikgate.ErrQueueFull)`), `OnError` is told, and a `queue_full_dropped` warning is logged. Don't retry Goal on queue_full. The goal you passed is already queued; an older one was dropped. An accidental retry is still safe: Clikgate counts a goal once per organisation, goal and reference, so sending the same `Reference` again never counts it twice. Dropping the oldest goal, the warning and the `OnError` report are the same in every Clikgate server SDK; returning that same failure from `Goal` is the Go form of it. Nothing is ever dropped silently. After `Close`, `Goal` returns `ErrClientClosed`.

- **Retries:** network errors, timeouts and HTTP 429, 500, 502, 503 and 504 are retried up to `WithMaxRetries` (default 3), with full-jitter backoff and `Retry-After`.
- **No double counting:** each goal call sends a random `Idempotency-Key`, reused across its retries, and the API ignores a second event with the same goal and reference, so a retry or a resend never counts twice. A key of your own must be 1 to 255 visible ASCII characters (no spaces or line breaks), and a path ID can't be `.` or `..`: anything else is refused with `invalid_argument` before a request is sent.

## Options

Pass any number to `clikgate.New`. A wrong option is a `ConfigurationError` from `New`, never later.

| Option | Default |
|---|---|
| `WithAPIKey(key)` | `CLIKGATE_API_KEY` |
| `WithBaseURL(url)` | `CLIKGATE_BASE_URL`, else `https://api.clikgate.com` (`http://` only for `localhost`, `127.0.0.1` and `[::1]`) |
| `WithTimeout(d)` | 10 s per attempt |
| `WithMaxRetries(n)` | 3 (0 to 10) |
| `WithSendMode(m)` | `clikgate.Background` (or `clikgate.Sync`) |
| `WithPrivateMode(m)` | `clikgate.PrivateAuto` (or `PrivateOn`, `PrivateOff`) |
| `WithClickIDParam(name)` | from config, else `cgid` |
| `WithLogger(l)` | `slog.Default()`, warnings and above (your own `*slog.Logger` is used as it is) |
| `WithOnError(f)` | none (background failures are logged) |
| `WithHTTPClient(c)` | built-in (your own `*http.Client` for mTLS, a bank network's proxy or tracing; redirects stay off; its `Timeout` applies to every call except the 25-second long poll of the signing and the messages connection, which has its own 35-second deadline; a transport `ResponseHeaderTimeout` under 35 s does cut that poll, so keep it above 35 s or unset when signing is on or your server sends messages) |
| `WithProxy(url)` / `WithoutProxy()` | `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` |
| `WithBatchSize(n)` / `WithFlushInterval(d)` / `WithMaxQueueSize(n)` | 100 / 1 s / 10,000 (the queue is in memory: a bigger queue means more goals are at risk if the server crashes before they're sent; `Close` sends them on a normal stop) |
| `WithIdentitySecret(s)` / `WithIdentitySecrets(byApp)` | `CLIKGATE_IDENTITY_SECRET` / `CLIKGATE_IDENTITY_SECRETS` |
| `WithSigning(opts)` | from the `CLIKGATE_SIGNING_*` variables (off without keys) |
| `WithMessages(opts)` | `{{ }}`, 2 s for values, 60 s for a send, 5 at a time (see [Messages your server sends](#messages-your-server-sends)) |
| `WithClock(c)` / `WithRandom(f)` | the real clock / `math/rand` (for tests) |

There are no shutdown hooks: call `client.Close(ctx)` when your program stops (see [Serverless](#serverless)).

Per call, pass request options after a method's other arguments: `clikgate.WithIdempotencyKey(key)`, `clikgate.WithRequestTimeout(d)` and `clikgate.WithRequestMaxRetries(n)`.

```go
link, err := client.Links.Create(ctx, clikgate.Params{"destination_url": "https://example.com"}, clikgate.WithIdempotencyKey("campaign-42-link"))
```

**Test seams.** `WithClock` takes your own `clikgate.Clock` (`Now`, and `Sleep(ctx, d)`), so a test of retries and backoff runs at once instead of waiting; `WithRandom` fixes the retry jitter. Idempotency keys always come from `crypto/rand`. Point `WithBaseURL` at an `httptest.Server` (`http://127.0.0.1:…` is allowed).

## Everything else

`client.API.<Resource>.<Operation>()` covers every API-key operation, generated from the OpenAPI spec into package `api` (for example `client.API.Campaigns.ListCampaigns(ctx, &api.ListCampaignsParams{Status: "active"})`). It uses the same transport, retries and errors, and its types have no float fields either.

The behaviour of all the Clikgate server SDKs is defined in [`server/SPEC.md`](https://github.com/clikgate/clikgate-sdks/blob/main/server/SPEC.md) and checked by the shared conformance suite.

## Development

The module is developed in the `server/go` folder of [clikgate-sdks](https://github.com/clikgate/clikgate-sdks) and copied to this repository on release (`server/scripts/export-go-module.sh`). Its tests read the shared conformance cases, vectors and `SPEC.md` from there, so run them in that repository, in `server/go`:

```bash
gofmt -l .                           # prints nothing when every file is formatted
go vet ./... && staticcheck ./...
go test -race ./...                  # unit tests, the examples, and the webhook, payment and signing vectors
go run ./internal/conformance        # the conformance suite against the local mock server (needs Node 18+)
(cd internal/frameworktest && go test ./...)   # the middleware under chi and gorilla/mux (a separate module)
node ../codegen/generate.mjs --lang go         # regenerate api/*_gen.go from server/openapi (add --check for drift)
```

Licence: MIT. Security: report vulnerabilities to support@clikgate.com; see the [trust centre](https://clikgate.com/trust).
