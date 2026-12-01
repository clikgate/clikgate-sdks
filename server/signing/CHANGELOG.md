# Changelog

All notable changes to `@clikgate/signing`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package follows semantic versioning.

## 1.0.0

### Added

- The message signing core: canonical JSON, key text (`cgsk_`, `cgpk_`) and key IDs, Ed25519 and ECDSA P-256
  signatures over a signing input, the message document, revocation notices, and the check an app runs.
- The settings file (`clikgate-signing.yaml`) and the built-in rules: allowed web domains and parameters, app
  paths with the parameters each may carry, custom actions, requests for secrets, blocked words, contact details
  and placeholders.
- Three modes: `rules`, `approval` (callback, webhook, or links with a review page) and `automatic`.
- The outgoing connection to Clikgate and the signing route, with the request key and an optional address list.
- Key vault signing for Google Cloud KMS, AWS KMS and Azure Key Vault.
- The standalone Clikgate Signing Service, with a container image and entry points for Google Cloud Run, AWS
  Lambda and Azure Functions.
- The browser module that creates signing keys with WebCrypto (`browser/keygen-1.0.0.js`).
- The vectors in `server/conformance/vectors/signing/`.
