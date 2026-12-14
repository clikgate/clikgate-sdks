# Security policy: Clikgate server SDKs

## Reporting a vulnerability

Email **support@clikgate.com** (trust centre: https://clikgate.com/trust). Please don't open a public issue.

- We acknowledge reports within 2 working days and keep you informed until the issue is fixed.
- Include the module and version, a description, and steps to reproduce.
- We credit reporters who want to be named.

## Supported versions

| Module | Supported |
|---|---|
| `github.com/clikgate/clikgate-go` 0.x (latest minor) | yes |

While the module is 0.x, security fixes go to the latest minor version only: upgrade to it to get them.

## What the SDK does to stay safe

- **No telemetry.** The only identification is the `User-Agent` header (`clikgate-go/<version> (go <version>; <os> <arch>)`).
- **Never logged:** API keys, webhook secrets, signing keys, identity secrets, request bodies, values, metadata, consent, customer IDs, click IDs, hashed identifiers, and (in private mode) references. Errors (`*clikgate.Error`) and `SendFailure` never hold them either.
- **Private mode.** Fields other than the private-mode allow-list are refused **before** anything is sent. When the SDK can't confirm the organisation's setting, it assumes private mode is on.
- **Webhooks** are verified with HMAC-SHA256 and a constant-time comparison, within a 5-minute replay window.
- **HTTPS only.** `http://` is accepted only for `localhost`, `127.0.0.1` and `[::1]`. Redirects are never followed, even with your own `*http.Client`.
- **Standard library only.** The module has no dependencies (`go.mod` has no `require` lines).
- **Releases** are tagged from GitHub Actions, with a CycloneDX SBOM attached to each GitHub release.

## Verifying a release

Go checks every module it downloads against the public checksum database (`sum.golang.org`), so a release can't be changed after it is published without the download failing. To check the copy in your module cache against your `go.sum`:

```bash
go mod verify                                          # checks the downloaded modules against go.sum
go list -m github.com/clikgate/clikgate-go@<version>   # resolves the version through the proxy and the checksum database
```
