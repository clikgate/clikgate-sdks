# End-to-end sample: Go (net/http)

The backend of a mobile app with Clikgate added, using `github.com/clikgate/clikgate-go` and its `net/http`
middleware, with only the standard library besides. The routes, and what each one shows, are in
[the overview](../README.md).

## Run it

You need Go 1.24 or later.

```bash
# 1. Configure: copy the placeholders and fill in your test keys
cp .env.example .env
set -a; . ./.env; set +a

# 2. Start the backend on http://localhost:8080 (this builds the SDK from this repository too)
go run .
```

Check and test (the test starts a fake Clikgate API, so it never calls the real one):

```bash
go vet ./...
go test ./...
```

## Where things are

| File | What it shows |
| --- | --- |
| `auth.go` | Sign-up, sign-in and `/me` return `clikgateIdentityToken`; sign-up sends a server goal |
| `identity.go` | Path A (identity token with the account date) and Path B (`clikgate.InstallationFromContext` and `IdentifyUser`) |
| `payments.go` | `Payments.FromPaystack(...)` after the backend's own check (`verifyWithPaystack` is a stub) |
| `webhooks.go` | Raw-body verification, the event-ID store, and `HandleReferralEvent` (`event.AsReferral()`, `EventType` constants) |
| `rewards.go` | The processed-event store and the reward store (pay once per referral) |
| `referrals.go` | `GET /me/referral`: `Referrals.GetOrCreateReferrer(...)` gets or creates the user's referrer code |
| `app.go`, `main.go` | One `*clikgate.Client` per process, behind `clikgate.Middleware`, closed at shutdown so queued goals are sent |
| `flow_test.go` | The whole flow against `fake_clikgate_test.go` |

Users, sessions, processed events and rewards are kept in memory. Each store's comment says which table replaces it in
your app.

## SDK version

`go.mod` replaces `github.com/clikgate/clikgate-go` with `server/go` in this repository
(`replace github.com/clikgate/clikgate-go => ../../../server/go`), so the sample builds against SDK 1.3.0 before it is
published. At release, remove the `replace` line and run `go mod tidy`. The referral code uses
`client.Referrals.GetOrCreateReferrer(...)` and the webhook handler reads the referral with `event.AsReferral()` and
compares types with the `clikgate.EventType…` constants.
