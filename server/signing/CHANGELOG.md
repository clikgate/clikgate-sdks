# Changelog

All notable changes to `@clikgate/signing`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package follows semantic versioning.

## 1.0.0

### Added

- The message signing core: canonical JSON, key text (`cgsk_`, `cgpk_`) and key IDs, Ed25519 and ECDSA P-256
  signatures over a signing input, the message document, revocation notices, and the check an app runs.
- Previews on one paired phone, in a test build and in the store app: the phone is named in the signed message,
  and the signer itself writes a preview's end when it signs it, half an hour from then, so a wait for approval
  takes nothing from it.
- The settings file (`clikgate-signing.yaml`) and the built-in rules: allowed web domains and parameters, the
  domains your Clikgate links are on, app paths with the parameters each may carry, custom actions, requests for
  secrets, blocked words, contact details, placeholders, the keys of your app's own texts, how long one
  signature lasts (`limits.max_days`, 90 days by default) and how long before a message starts it is made
  (`limits.max_start_days`, 30 days by default).
- Text rules that read a text the same way on every runtime: folding, look-alike letters, letter classes and
  top-level domains come from fixed tables (`fold.json`, `data.json`), never from the runtime's own Unicode data.
- Text is read as a phone shows it: in the order a screen sets right-to-left characters in, and with every
  choice of fallback texts filled in where its placeholders are. A placeholder is taken for whatever a phone
  may be given, and must stand as a word of its own.
- The shapes an app accepts for values filled in at delivery: a name in one script without a web address, a
  secret word, a word that asks or names a way to reach somebody, or more than two digits besides a year; an
  amount with its currency.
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
- The vectors in `server/conformance/vectors/signing/`, with a generated corpus that says where every rule
  stops, and a tool that holds them to it.
