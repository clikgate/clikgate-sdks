# Changelog

All notable changes to `@clikgate/signing`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package follows semantic versioning.

## 1.0.0

### Added

- The message signing core: canonical JSON, key text (`cgsk_`, `cgpk_`) and key IDs, Ed25519 and ECDSA P-256
  signatures over a signing input, the message document, revocation notices, and the check an app runs.
- Previews on one paired phone, in a test build and in the store app: the phone is named in the signed message,
  and a preview in the store app is signed for 30 minutes at most.
- The settings file (`clikgate-signing.yaml`) and the built-in rules: allowed web domains and parameters, the
  domains your Clikgate links are on, app paths with the parameters each may carry, custom actions, requests for
  secrets, blocked words, contact details, placeholders, the keys of your app's own texts, and how long one
  signature lasts (`limits.max_days`, 90 days by default).
- Text rules that read a text the same way on every runtime: folding, look-alike letters, letter classes and
  top-level domains come from fixed tables (`fold.json`, `data.json`), never from the runtime's own Unicode data.
- The shapes an app accepts for values filled in at delivery: a name in one script without a web address, a
  secret word or a long number; an amount with its currency.
- Three modes: `rules`, `approval` (callback, webhook, or links with a review page) and `automatic`. An approval
  counts only for the exact content it names.
- The outgoing connection to Clikgate and the signing route, with the request key and an optional address list.
  A server connected with a test API key never signs a Live message.
- Bounds on what a request can cost: text sizes, the number of texts, actions and reasons, answer sizes and
  deadlines.
- A signer, a key and the service never show a key when they are printed, inspected or turned into JSON, and no
  configuration error repeats one.
- Key vault signing for Google Cloud KMS, AWS KMS and Azure Key Vault.
- The standalone Clikgate Signing Service, with a container image and entry points for Google Cloud Run, AWS
  Lambda and Azure Functions.
- The browser module that creates signing keys with WebCrypto (`browser/keygen-1.0.0.js`).
- The vectors in `server/conformance/vectors/signing/`.
