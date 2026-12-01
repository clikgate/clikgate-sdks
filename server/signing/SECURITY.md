# Security policy: @clikgate/signing

## Reporting a vulnerability

Email **support@clikgate.com** (trust centre: https://clikgate.com/trust). Please don't open a public issue.

- We acknowledge reports within 2 working days and keep you informed until the issue is fixed.
- Include the package and version, a description, and steps to reproduce.
- We credit reporters who want to be named.

## Supported versions

| Package | Supported |
|---|---|
| `@clikgate/signing` 1.x | yes |

## What the package does to stay safe

- **No runtime dependencies.** Signatures, hashes and key handling are Node's own (`node:crypto`).
- **Keys are never logged or echoed.** Log lines and errors name a key by its key ID; an error about a mistyped
  key never repeats it.
- **A signer reads what it signs with its own strict reader,** not a general JSON parser, so what the rules
  checked is byte for byte what is signed.
- **Every signature is verified before it is returned,** whether the key is in memory or in a key vault.
- **The settings file is read by the package's own reader.** No YAML library, no tags, no anchors; an unknown
  setting stops the start instead of being ignored.
- **The signing route** compares signatures in constant time, accepts a request only within 5 minutes of its
  timestamp, and never echoes or logs a body.
- **The browser key module** is one file with no imports and no network access, published with its integrity
  hash (`browser/keygen-<version>.js.integrity`).
- **Releases** are published from GitHub Actions with npm trusted publishing and provenance.

## What it can't do

[SPEC.md, section 19](SPEC.md#19-what-this-protects-against-and-what-it-doesnt) says plainly what signing
protects against and what remains.

## Verifying a release

```bash
npm audit signatures
npm view @clikgate/signing@<version> dist.attestations
```
