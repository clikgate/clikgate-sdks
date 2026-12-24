# Changelog

All notable changes to `@clikgate/signing`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package follows semantic versioning.

## 1.1.0

### Added

- Signed delivery settings: the signer signs your organisation's limits (a day, a week, a session), quiet screens
  and words, and web domains as one document for Live and one for Test. `delivery` in the settings file is the
  most it signs: `max_per_day`, `max_per_week`, `max_overlays_per_session` and `allow_quiet_defaults_off`. The
  refusal codes are `limit_too_high`, `quiet_defaults_required` and `domain_not_allowed`.
- Withdrawal notices for ended and archived messages. The signer signs one only for a version it signed itself:
  the request carries that signed message as proof, and without it the answer is `withdrawal_not_proven`.
  `limits.withdrawals_per_hour` (60 when left out) bounds how many it signs in an hour, and
  `approval.withdrawals: true` has a person see each one.
- In `approval` mode, a renewal of what the signer already signed, with nothing changed but its end, is signed
  without a second approval. `approval.renew_unchanged: false` asks a person for every renewal.
- The check an app runs covers signed settings and withdrawal notices, with test vectors for both.
- The review page shows delivery settings the way it shows a message.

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
