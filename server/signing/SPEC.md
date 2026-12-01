# Clikgate message signing: the specification

Version 1.0. This document is normative for everything that signs or checks an in-app message: `@clikgate/signing`
(the reference, in `src/`), the signing part of every Clikgate server SDK, the standalone signing service,
Clikgate's own API, the dashboard's key module and the mobile SDKs. When an implementation and this file disagree,
the implementation is wrong. When this file and the vectors (`server/conformance/vectors/signing/*.json`)
disagree, fix one of them in the same change.

The words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

**The idea.** A business's own server signs every in-app message before it can be published. The app shows only
messages that carry a signature made with a key whose public half is built into that app. Clikgate stores and
delivers signed messages but holds no signing key, so nobody at Clikgate, and nobody who breaks into Clikgate or
the network, can put a message into a business's app or change one.

Contents:

1. [Canonical JSON](#1-canonical-json)
2. [Keys](#2-keys)
3. [Signatures](#3-signatures)
4. [The message document](#4-the-message-document)
5. [Revocation](#5-revocation)
6. [Checking a message in the app](#6-checking-a-message-in-the-app)
7. [Signing requests](#7-signing-requests)
8. [Checks before signing](#8-checks-before-signing)
9. [The settings file](#9-the-settings-file)
10. [Addresses](#10-addresses)
11. [Text rules](#11-text-rules)
12. [Approval](#12-approval)
13. [The signer](#13-the-signer)
14. [The outgoing connection](#14-the-outgoing-connection)
15. [The signing route](#15-the-signing-route)
16. [Key vaults](#16-key-vaults)
17. [The standalone service](#17-the-standalone-service)
18. [Creating keys in the browser](#18-creating-keys-in-the-browser)
19. [What this protects against, and what it doesn't](#19-what-this-protects-against-and-what-it-doesnt)
20. [Vectors](#20-vectors)

---

## 1. Canonical JSON

Every signed document is JSON in one fixed byte form. The form is a profile of RFC 8785 (JCS): every canonical
document is valid JCS output, and the profile leaves out what is hard to implement the same way everywhere.

1. UTF-8 without a byte order mark. No whitespace between tokens.
2. `null`, `true`, `false`.
3. **Strings:** any Unicode text except the control characters U+0000 to U+001F other than tab, line feed and
   carriage return. Exactly five escapes are written and accepted: `\"`, `\\`, `\n`, `\r`, `\t`. Every other
   character is written as itself. `\uXXXX`, `\/`, `\b` and `\f` are never written and never accepted.
4. **Numbers**, in one of two forms:
   - an integer `-?(0|[1-9][0-9]*)` from −(2^53 − 1) to 2^53 − 1; `-0` is not a number;
   - a decimal `-?(0|[1-9][0-9]*)\.[0-9]*[1-9]` with at most 15 significant digits and a size of at least
     `0.000001`.

   There is no exponent, no trailing zero and no plus sign. A decimal of this kind is exactly what ECMAScript
   prints for the nearest double, so the text is a function of the value and no implementation needs a
   shortest-round-trip float printer. Implementations SHOULD carry such numbers as integers or as the decimal
   text.
5. **Objects:** keys are strings holding no character above U+D7FF, each key once, in ascending order. With
   that limit, order by UTF-16 code unit, by code point and by UTF-8 byte is the same order.
6. **Arrays** keep their order.
7. At most 32 levels of arrays and objects (the top-level value is level 1), and at most 1,048,576 bytes.

A **writer** produces this form and MUST refuse a value that has none (a number outside the profile, a refused
control character, a key with a character above U+D7FF, an unpaired surrogate).

A **strict reader** accepts a text only when it is exactly what the writer produces for the value it holds. It
MUST refuse everything else, with the first problem from the left:

| Code | When |
|---|---|
| `too_large` | more than 1,048,576 bytes (checked first) |
| `invalid_unicode` | bytes that aren't valid UTF-8, or an unpaired surrogate (checked second) |
| `unexpected_character` | whitespace, a wrong literal, text after the value, a byte order mark, a misplaced token |
| `unexpected_end` | the text stops inside a value |
| `invalid_number` | a number outside the two forms |
| `invalid_string` | a control character or an escape other than the five |
| `invalid_key` | a key with a character above U+D7FF |
| `duplicate_key` | a key equal to the one before it |
| `unsorted_keys` | a key that sorts before the one before it |
| `too_deep` | more than 32 levels |

A number starts at `-` or a digit and takes in every following character from `0-9`, `+`, `-`, `.`, `e` and
`E`; that whole run must be a number of this profile. So `01`, `1e5`, `1.50` and a lone `-` are
`invalid_number`, while `+1` and `.5`, which can't start a value, are `unexpected_character`. A key is compared
with the key before it only.

Who needs which half:

| | Writer | Strict reader |
|---|---|---|
| Whoever makes a document (Clikgate's API) | yes | optional |
| A signer | for revocation notices and approval tokens | **always, before anything else looks at a document** |
| An app | no | no: it verifies the bytes it received, then parses them with any JSON parser |

A signer MUST NOT parse a document it is asked to sign with a general JSON parser. Parsers differ on repeated
keys, large numbers and escapes; the strict reader is what guarantees that the text the rules checked is, byte for
byte, the text that is signed and that the app later reads.

Vectors: `canonical.json`.

## 2. Keys

### 2.1 Text form

```
cgsk_<role>_<body>     a secret key        role: live | backup | test
cgpk_<role>_<body>     a public key
body     = base32( algorithm byte ‖ key bytes ‖ checksum )
checksum = the first 4 bytes of SHA-256( the prefix as ASCII, with its last "_" ‖ algorithm byte ‖ key bytes )
```

base32 is RFC 4648's alphabet in lowercase without padding. A decoder MUST refuse capital letters, padding,
characters outside the alphabet, a length no encoder produces, and unused bits that aren't zero.

| Algorithm byte | Algorithm | Secret key bytes | Public key bytes |
|---|---|---|---|
| `0x01` | Ed25519 (RFC 8032) | 32: the seed | 32 |
| `0x02` | ECDSA on NIST P-256 with SHA-256 | 32: the private scalar, big-endian, from 1 to n − 1 | 64: X then Y, big-endian (the uncompressed point without its leading `0x04`) |

- The body of a secret key is always 60 characters. Secret keys match
  `cgsk_(live|backup|test)_[a-z2-7]{60}`, the pattern for secret scanning.
- A P-256 public key MUST be a point on the curve.
- The checksum covers the prefix, so a key relabelled by hand (`cgsk_test_` into `cgsk_live_`) fails with
  `invalid_checksum`.
- Errors, in the order checked: `not_a_key` (not `cg(sk|pk)_<role>_` followed by base32 characters),
  `secret_key_expected` / `public_key_expected`, `invalid_encoding` (not base32 as above, or fewer than 5
  bytes), `invalid_checksum`, `unknown_algorithm`, `invalid_length`, `invalid_key` (a P-256 scalar outside 1 to
  n − 1, or a point that isn't on the curve).
- **No error message, log line or exception text may contain a key or part of one.**

### 2.2 Key ID

```
key ID = base32( the first 10 bytes of SHA-256( algorithm byte ‖ public key bytes ) )        16 characters
```

The key ID doesn't depend on the role. Everyone derives it; nobody assigns it.

### 2.3 Roles

| Role | Signs | |
|---|---|---|
| `live` | Live messages | the main key; a backup key can revoke it |
| `backup` | Live messages and revocation notices | accepted for Live messages at any time; can't be revoked |
| `test` | Test messages, previews | never accepted by an app in live mode; live and backup keys are never accepted in test mode |

Vectors: `keys.json`.

## 3. Signatures

A key never signs a document directly. It signs the **signing input** for it:

```
clikgate-signature-v1 LF
<purpose> LF
<key ID> LF
<SHA-256 of the document's bytes, 64 lowercase hex characters> LF
```

The input is ASCII and about 120 bytes whatever the size of the document, so it fits every key vault, and a
vault is sent a digest and never a message.

| Purpose | For | Made by |
|---|---|---|
| `inapp-message` | a message document (section 4) | live and backup keys for Live documents, test keys for Test documents |
| `revocation` | a revocation notice (section 5) | backup keys |
| `setup-check` | the answer to "Check my setup" (section 7.4) | any key |
| `approval` | the signer's own approval tokens (section 12) | the signer's keys; checked only by that signer |

A signature for one purpose never verifies for another.

- **Ed25519:** the signature is pure Ed25519 over the signing input: 64 bytes.
- **P-256:** the signature is ECDSA over SHA-256 of the signing input, written as R then S, 32 bytes each,
  big-endian: 64 bytes. A signer MUST write the form with the smaller S. A verifier MUST accept both forms.
- On the wire a signature is `{"kid": "<key ID>", "sig": "<the 64 bytes in base64url, no padding>"}`.
- The algorithm is the key's. Nothing in a message chooses it.
- A signer MUST verify every signature with the key's public half before it returns it, whether it made the
  signature itself or a key vault did.

Vectors: `signatures.json` (signing inputs; signatures with the vector keys; verification cases; the known
answers of RFC 8032 and RFC 6979 for the primitives; DER conversions).

## 4. The message document

Purpose `inapp-message`. A canonical JSON object with **exactly** these twelve keys:

| Key | Value | |
|---|---|---|
| `v` | `1` | the document version; another value is a document this version doesn't know |
| `type` | `"inapp_message"` | |
| `org` | string | the organisation's ID |
| `mode` | `"live"` or `"test"` | |
| `apps` | `"all"`, or a list of 1 to 50 `{"id", "platform", "identifier"}` | `platform` is `android` or `ios`; `identifier` is the package name or bundle ID, which the app knows from its operating system. `"all"` is every app of the organisation |
| `message_id` | string | |
| `version` | integer from 1 | the published version of the message |
| `variant` | `null` or string | the A/B variant; every variant is its own document with its own signatures |
| `preview` | boolean | `true` only in Test documents made to preview a draft on a paired phone |
| `not_before` | `null` or Unix seconds | when the message starts |
| `not_after` | `null` or Unix seconds | **after this the app never shows the message**; `null` is no end |
| `message` | object | everything the app draws and does |

IDs are 1 to 64 characters from `A-Z a-z 0-9 _ -`; identifiers 1 to 255 from `A-Z a-z 0-9 . _ -`; a variant 1
to 20 from `a-z 0-9 _`; `version` is from 1 to 2147483647; times are from 0 to 253402300799; when both times
are set, `not_before` is earlier. A number here is a JSON integer: `true`, `"1"` and `1.5` are not.

`message` MUST hold an integer `schema_version` from 1 to 2147483647. A signer looks at these parts of it; the rest is signed as it
is:

| Key | |
|---|---|
| `content` | the layout; every object under a key `action` or `tap_action`, anywhere in it, is an action |
| `translations` | `{language: {text ID: text}}`: every text the app can show |
| `placeholder_fallbacks` | `{placeholder: {language: text}}` |
| `assets` | `{asset ID: {…, "variants": {density: {"sha256": 64 lowercase hex, "bytes": integer, …}}}}`: the app takes checksums from here and nowhere else |
| `links` | `{link ID: {"deep_link": {"path", "data"} or null, "web_url": string or null}}`: where each Clikgate link a button opens leads, fixed when the message was published. The app opens only these |

**Signed:** the organisation, the mode, the apps, the message ID, version and variant, the time window, the
whole layout, every action, every language, every asset checksum, every Clikgate link's destination, and (in the
signing input) the key ID.

**Not signed,** because Clikgate decides it when it delivers: who receives a message, in which order, how
often, and whether it is paused. Stopping a message never needs a signature.

Reading a document reports the first problem, in this order: the text isn't canonical (`not_canonical`, with the
reader's code); it isn't an object (`invalid_document`); `v` or `type` (`unsupported_document`); the set of keys;
then each key in the table's order (`invalid_document`, with a JSON pointer to the key). Inside `apps` the
pointer is `/apps` for the list itself, `/apps/<index>` for an entry that isn't an object with exactly its three
keys, then `/apps/<index>/id`, `/platform` and `/identifier`. A window that doesn't end after it starts is
reported at `/not_after`, and `schema_version` at `/message/schema_version`.

Whoever makes a document MUST put into it everything the app will open, as it will be opened: tracking
parameters are written into web addresses before signing, and a Clikgate link is listed under `links` with the
destination it has at that moment.

Vectors: `documents.json`.

## 5. Revocation

A **revocation notice** is a canonical JSON object with exactly these keys, signed with purpose `revocation` by
a backup key:

```json
{"issued_at":1796083200,"org":"org_…","revoked_kid":"<key ID>","type":"revocation","v":1}
```

It travels as `{"signed": "<the canonical text>", "signatures": [{"kid", "sig"}]}`, in every manifest.

An app takes a notice in only when all of this holds; otherwise it ignores it, with no effect and no error:

1. a signature of the notice's bytes verifies with a key the app trusts whose role is `backup`;
2. the text reads as a notice;
3. `revoked_kid` is the ID of a key the app trusts whose role is `live`.

Then the key ID is added to the app's **revoked set, which is never cleared** and is kept where the operating
system doesn't empty it. From then on the app ignores every signature that names that key, also on messages it
already holds.

Only backup keys revoke, and only main keys can be revoked. A leaked backup key means a new app release.

A signer that has the backup key loaded signs every Live document with it as well as with the main key; after a
revocation the app simply uses the second signature. A signer that keeps the backup key elsewhere signs with the
main key only; after a revocation the backup key is put in the main key's slot and every current message is
signed again, through the normal checks. A signature made earlier with the revoked key proves nothing.

Vectors: `revocations.json`, and the `manifests` of `verification.json`.

## 6. Checking a message in the app

### 6.1 What the app holds

- **Trusted keys:** the `cgpk_…` texts given at setup, read once (key ID, algorithm, role, bytes). A text that
  isn't a public key is left out. At most 8.
- **Mode**, from the SDK key the app was built with. **Platform and identifier**, from the operating system.
- **The revoked set** and **the version memory** (`{message ID: highest version seen}`), both kept for good.

None of this comes from Clikgate at run time.

### 6.2 A manifest entry

```json
{"id": "iam_…", "version": 4, "variant": null,
 "signed": "<the document's canonical text, as a JSON string>",
 "signatures": [{"kid": "…", "sig": "…"}]}
```

The UTF-8 bytes of the string `signed` are the signed bytes. Everything about the message comes from them. The
entry also carries delivery fields (priority, limits, and so on), which aren't signed.

### 6.3 The check

For each manifest: take in its `revocations` (section 5), then check each entry:

1. The bytes of `signed`; more than 1,048,576 is `malformed`.
2. Of the first 8 `signatures`, in order, skip those whose key ID the app doesn't trust, whose key is revoked,
   or whose key doesn't fit the mode (live mode: `live` or `backup`; test mode: `test`). Verify the others
   against the signing input for purpose `inapp-message`. The first that verifies wins. If none does:
   `unknown_key` when no trusted key was named; `bad_signature` when one was tried and failed; otherwise
   `key_revoked` when a revoked key was named, else `wrong_mode`.
3. Read the document (section 4, without the strict reader): a problem is `malformed`.
4. `mode` isn't the app's mode: `wrong_mode`.
5. `apps` isn't `"all"` and has no entry with the app's platform and exactly its identifier: `wrong_app`.
6. `message_id`, `version` or `variant` differs from the entry's: `malformed`.
7. `preview` is true, and the app isn't in test mode or didn't ask for this message through a paired test
   phone: `malformed`.
8. `not_after` isn't null and the time is at or after it: `expired`. A start in the future is not a failure.
   A paired test phone may be shown a Test message outside its window; nothing else may.
9. Unless it is a preview: a `version` lower than the remembered one is `older_version`; otherwise the version
   is remembered, before the message can be shown.

Every failure is reported as `inapp_render_skipped` with the reason `signature_invalid`; the detail above is for
the debug log. An image is used only when its bytes match the size and SHA-256 in `message.assets`.

### 6.4 Values filled in on the phone

Text may hold placeholders that the app fills with values Clikgate sends at delivery. Those values aren't
signed, so an app MUST treat them as untrusted: it accepts a value only in the shape below, uses the signed
fallback text otherwise, and writes a value into an address only percent-encoded as one component.

| Placeholder | Accepted |
|---|---|
| `first_name_of_referrer` | 1 to 40 characters, each a letter, a combining mark, a space, `-`, `'` or `’`; at least one letter |
| `campaign_name`, `partner_display_name` | 1 to 60 characters, each a letter, a combining mark, an ASCII digit, a space or one of `- ' ’ . , & ( ) / + ! % #`; at least one letter or digit; fewer than 7 digits; no `www.` in any letter case; no `.` with two letters straight after it |
| `reward_amount` | 1 to 24 characters, each an ASCII digit, `.`, `,`, a space, a no-break space (U+00A0, U+202F), a letter or a currency sign; at least one digit; at most 4 letters and currency signs; no `.` with two letters straight after it |
| `goal_progress` | made by the app from its own numbers; never taken from outside |
| any other name | never |

- A character is a code point: not a UTF-16 unit, and not what a reader sees as one letter. A space is U+0020.
- A letter, a combining mark and a currency sign are the Unicode general categories L, M and Sc, as the
  platform knows them. A digit is `0` to `9` only.
- A `.` with two letters straight after it is how every web address ends (`example.com`, `bit.ly`). Initials
  and numbers (`G.U.O. Motors`, `2.5%`, `St. Mary’s`) aren't that.

So a value can't carry a line break, an `@`, a `:`, a web address or a phone number into a signed text. It can
still carry words (section 19).

Vectors: `verification.json`.

## 7. Signing requests

### 7.1 Request

```json
{
  "protocol": 1,
  "id": "sgr_…",
  "purpose": "publish",
  "organization_id": "org_…",
  "mode": "live",
  "created_at": 1796083255,
  "expires_at": 1796084155,
  "publisher": {"type": "user", "id": "usr_…", "email": "ada@example.com", "role": "marketing"},
  "approver": null,
  "documents": ["<canonical text>"],
  "info": {"message_name": "…"},
  "approvals": [],
  "signer_state": null
}
```

- `purpose` is `publish`, `preview` or `setup_check`.
- `publisher` is who published the message in Clikgate: a `user` with `email` and `role`, or an `api_key` with
  `api_key_prefix`. `approver` is who approved it in Clikgate, or `null`. **Both are Clikgate's claims.** Rules
  may restrict them and approvers see them; nothing treats them as proof.
- `documents` holds 1 to 10 canonical texts: one per A/B variant. All are signed or none.
- `info` is for people to read. `approvals` and `signer_state` are section 12. Other keys are ignored.
- A request is at most 4,194,304 bytes.

### 7.2 Answer

```json
{"protocol":1,"id":"sgr_…","status":"signed","signatures":[[{"kid":"…","sig":"…"}]],"signer":{…}}
{"protocol":1,"id":"sgr_…","status":"refused","reasons":[{"code":"…","message":"…","document":0,"path":"…"}],"signer":{…}}
{"protocol":1,"id":"sgr_…","status":"held","hold":{"code":"waiting_for_approval","message":"…","retry_after":30},"signer_state":"…","signer":{…}}
```

`signatures[i]` are the signatures of `documents[i]`, one per signing key: every main key that isn't revoked,
in the order given, then the backup key when it is loaded. `signer` is `{"core", "sdk", "mode", "rules"}`:
versions, the mode, and `built-in` or `sha256:<hex>` of the settings.

### 7.3 Refusals

A reason is `{"code", "message", "document"?, "path"?, "language"?, "value"?, "kind"?}`. `message` is one plain
sentence for the person who published the message, and Clikgate shows it as it is. It names the part that was
refused and never the organisation's lists. An answer carries at most 20 reasons. The codes and the sentences
are fixed (`src/reasons.ts`; the vectors hold every sentence):

| | Codes |
|---|---|
| The request | `invalid_request`, `unsupported_protocol`, `request_expired`, `organization_mismatch`, `publisher_not_allowed`, `rate_limited`, `no_key_for_mode`, `signing_key_revoked` |
| The document | `not_canonical`, `unsupported_document`, `invalid_document`, `mode_mismatch`, `already_ended`, `unsupported_schema_version`, `asset_not_listed`, `invalid_asset`, `link_not_listed`, `invalid_link` |
| The rules | `domain_not_allowed`, `invalid_address`, `parameter_not_allowed`, `path_not_allowed`, `scheme_not_allowed`, `custom_action_not_allowed`, `unknown_action`, `invalid_action`, `address_outside_action`, `secret_request`, `blocked_word`, `contact_details`, `placeholder_not_allowed`, `language_not_allowed` |
| Approval | `refused_by_approver`, `approval_timed_out` |

### 7.4 Setup check

A request with purpose `setup_check` carries one document
`{"mode":"…","nonce":"…","org":"…","type":"setup_check","v":1}`, whose `nonce` is 16 to 64 characters from
`A-Z a-z 0-9 _ -`. The signer signs it with purpose `setup-check`, with every key for that mode, without rules
or approval.

Vectors: `requests.json`.

## 8. Checks before signing

In this order; the first step that refuses ends the request:

1. The request reads (`invalid_request`; a later `protocol` is `unsupported_protocol`).
2. `expires_at` hasn't passed (`request_expired`).
3. The settings name no other organisation (`organization_mismatch`).
4. Unless the mode is `automatic`: the publisher is allowed (`publisher_not_allowed`).
5. The hourly limit (`rate_limited`).
6. **Every document,** each reporting its first problem among: it reads (section 4); its `org` is the
   request's; its `mode` is the request's (`mode_mismatch`); `preview` is true exactly when the purpose is
   `preview`; `not_after` is in the future (`already_ended`); then the message checks below. All documents are
   checked and every reason is returned.
7. A key is loaded for the mode (`no_key_for_mode`; `signing_key_revoked` when the main key was revoked and
   there is no other).
8. In `approval` mode: the approval (section 12).
9. Sign.

**The message checks,** in this order: the layout version is one the signer knows
(`unsupported_schema_version`, and nothing else is checked); `links`; then the other keys of `message` in
canonical order; then `assets`.

Checked in **every** mode:

- every Clikgate link is `{"deep_link", "web_url"}` with at least one destination, and each destination reads
  as an address (section 10);
- every action has a known `type` and only that type's fields; every address in an action reads as an address;
  every `clikgate_link` action names a listed link;
- every asset has variants, each with a 64-character lowercase hex `sha256` and a `bytes` from 1 to
  10,485,760; every asset ID used (a `asset_id` or `image` key in `content`, any text in `image_overrides`) is
  listed;
- `translations` and `placeholder_fallbacks` have their shape, with language codes like `en`, `yo`, `en-NG`;
- no other text in `message` starts like an address (`scheme://`, `//host`, or `javascript:`, `data:`, `tel:`,
  `sms:`, `mailto:` and the like): `address_outside_action`.

Checked in `rules` and `approval` mode, with the organisation's settings (section 9): where every address
leads (section 10), custom actions, and every text (section 11).

| Action `type` | Fields | Rule |
|---|---|---|
| `deep_link` | `path`, optional `fallback` (`{"path"}` or `{"url"}`) | section 10.2 |
| `web` | `url`, optional `open_in` (`in_app`, `browser`), `add_utm` | section 10.1 |
| `clikgate_link` | `link_id` | the link's destinations follow 10.1 and 10.2 |
| `custom` | `key`, optional `values` (names to text, numbers or booleans) | the key and each value name must be listed; text values follow section 11 |
| `message` | `message_id` | |
| `referral_invite` | optional `program_id` | |
| `close` | | |

Vectors: `rules.json` (`checks`).

## 9. The settings file

`clikgate-signing.yaml` belongs to the organisation. Clikgate never sees it.

It is YAML, in a small subset that the signing core reads with its own reader, so that one file means the same
thing in every SDK and in the standalone service:

- settings as `name: value`, grouped by indentation with spaces;
- lists as `- value` lines, or `[a, b]` on one line; a single value where a list is expected is a list of one;
- values plain, in single quotes (`''` for a quote) or in double quotes (`\"`, `\\`, `\/`, `\n`, `\t`,
  `\uXXXX`); comments from `#` at the start of a line or after a space; an optional first line `---`.

Everything else stops the load, with the line: tabs for indentation, anchors, aliases, tags, text over several
lines, mappings in braces, lists of groups, a second document, a setting given twice, and **any setting the
schema doesn't know**. Values have the type the schema gives them, not the type they look like: `no` in a list
of words is the word "no".

```yaml
version: 1
mode: rules                       # rules | approval | automatic
organization: org_…               # optional: refuse requests for any other organisation

web:
  domains: [example.com, "*.example.com"]   # this host only, or every host under it. Default: none
  parameters: [ref]               # query names allowed besides utm_source, utm_medium, utm_campaign, utm_term, utm_content

app:
  schemes: [myapp]                # your app's own link schemes. Default: none
  paths:                          # each with the parameter names it may carry
    - /wallet/fund?amount=
    - /offers/*
  other_paths: allow              # allow | refuse: paths that aren't listed. Default: allow

custom_actions:                   # Default: none
  - open_kyc
  - open_offer?offer_id=

text:
  secret_requests:
    languages: [en, pcm, yo, ha, ig, fr]    # built-in lists in use. Default: all. []: the rule is off
    secret_words: []              # more secrets
    request_words: []             # more ways of asking
  blocked_words: []               # words that may never appear. Default: none
  allowed_phrases: []             # phrases that may hold a request or a blocked word
  contact_details: []             # phone numbers, emails, domains, handles and dial codes that may appear
  placeholders: [first_name_of_referrer, campaign_name, partner_display_name, reward_amount, goal_progress]

languages: [en, yo]               # optional: refuse language versions outside this list

publishers:                       # optional
  email_domains: [example.com]
  roles: [owner, admin, marketing]          # add api_key to let API keys publish

approval:                         # for mode: approval (section 12)
  test_messages: false
  timeout_hours: 72
  webhook: { … }                  # or links: { … }

limits:
  requests_per_hour: 0            # 0: no limit

keys:                             # key vault references only (section 16); a secret key here stops the load
  live: gcp-kms://…
  backup: aws-kms://…
  test: azure-kv://…
public_keys: [cgpk_live_…, cgpk_backup_…, cgpk_test_…]   # when listed, every loaded key must be one of them
```

**With no file, the built-in rules apply:** no web domain is allowed; any app path is allowed without
parameters and without a run of seven or more digits; no app link scheme; no custom action; requests for
secrets and contact details are refused; the five placeholders are allowed; the mode is `rules`.

Vectors: `rules.json` (`settings`, `invalid_settings`, `defaults`).

## 10. Addresses

One strict reader, so that a signer and every app agree on what the host, the path and the parameters of an
address are. An address that doesn't read is refused (`invalid_address`), never repaired.

### 10.1 Web addresses

Accepted: `https://`, a host, then optionally `/path`, `?name=value&…` and `#fragment`, at most 2,000
characters, all printable ASCII without backslash.

- **Host:** lowercase labels of letters, digits and inner hyphens, joined by dots; at least two; the last one
  starting with a letter. So no IP address, no single-word host, no capital letters, no trailing dot. Other
  scripts arrive as punycode.
- No user name or password, and no port.
- **Path:** the characters `A-Z a-z 0-9 . _ ~ - ! $ & ' ( ) * + , ; = : @ /` and percent-escapes that decode to
  valid UTF-8 without control characters and without `/`, `\` or `.`; no segment `.` or `..`.
- **Parameters:** `name=value` joined by `&`; a name is 1 to 100 of `A-Z a-z 0-9 . _ ~ -` and appears once; a
  value holds `A-Z a-z 0-9 . _ ~ - ! $ ' ( ) * + , ; : @ / ?`, percent-escapes and `{placeholder}`.
- **Fragment:** `A-Z a-z 0-9 . _ ~ -` only.

Then: the host must match `web.domains` (`domain_not_allowed`); a pattern `example.com` matches that host only
and `*.example.com` every host under it. Every parameter name must be one of the five `utm_` names or listed in
`web.parameters` (`parameter_not_allowed`). Every placeholder in a value must be allowed.

### 10.2 App paths, app links

- **An app path** is `/segment/segment?name=value&…`: segments of `A-Z a-z 0-9 . _ ~ -`, none empty, none `.`
  or `..`; parameter values of `A-Z a-z 0-9 . _ ~ - +`, percent-escapes and `{placeholder}`; no fragment.
- **An app link** `scheme://a/b?x=1` is read as the path `/a/b?x=1`; its scheme must be in `app.schemes`
  (`scheme_not_allowed`).
- **An https link** in a `deep_link` is a web address whose host must match `web.domains`; its path and
  parameters are then checked as an app path, because the app receives them.

A listed pattern is `/wallet/fund?amount=&source=`: a segment `*` stands for exactly one segment, a last
segment `**` for one or more; after `?` come the parameter names the path may carry, or `*` for any. A path may
carry the names of every pattern it matches.

- A path that matches no pattern: with `other_paths: refuse` it is refused (`path_not_allowed`); otherwise it
  may carry no parameter (`parameter_not_allowed`) and no segment with seven or more digits
  (`path_not_allowed`).
- The data a Clikgate link hands the app next to its path counts as parameters of that path.

Vectors: `addresses.json`.

## 11. Text rules

Applied to every text in `translations` and `placeholder_fallbacks` and to the text values of custom actions,
**whatever language a text is labelled with**. The label is Clikgate's claim.

### 11.1 Folding

A text is folded before anything is looked for in it. The tables are in `data.json`; an implementation MUST use
them and not its runtime's own Unicode data.

1. Replace each character of `lookalikes` (Cyrillic and Greek letters that look like Latin ones, dotted and
   dotless I, hooked and open letters).
2. Unicode normalisation form NFKD.
3. Step 1 again.
4. Remove the characters of `ignorable` (zero-width and direction marks, soft hyphen, variation selectors).
5. Lowercase, one code point at a time and without a locale, only inside the ranges of `lowercase`.
6. Replace decimal digits of any script with `0` to `9`: a digit's value is its distance from the zero of its
   run in `digit_zeros`.

### 11.2 Words

- A **word** is a run of ASCII letters and digits and of characters from U+0080 that aren't in `separators`. A
  run of `@` and `$` with an ASCII letter or digit on both sides is part of the word.
- A **sentence part** ends at a character of `clause_ends`, and at a full stop that isn't between two digits. A
  comma doesn't end one. A part that ends with a character of `question_marks` is a question.
- Two lists of words are looked at: the words as they are, and the same with every run of single-character
  words joined into one (`P.I.N`, `O T P`).
- **A list entry** is one or more words and matches whole words inside one sentence part:
  - written in plain ASCII: a word matches when it is equal, or equal once `leet` is applied to it
    (`0 1 3 4 5 7 @ $` read as `o i e a s t a s`);
  - written with any other character: a word matches when it is equal once the characters of `marks` are
    removed from both;
  - written with a leading `=`: a word matches only when it is equal, marks included;
  - in a script of `unspaced_scripts`: the entry is looked for anywhere in the text's words run together.

### 11.3 Requests for secrets (`secret_request`)

A text is refused when it **asks** the reader for a secret. A text that only mentions one passes: "Set your
transaction PIN" and "We'll never ask for your PIN or OTP" pass; "Enter your PIN to continue" doesn't.

The lists are `secret_words` (`all`, used always, and one list per language) and `request_words` (per language:
`requests`, `after`, `negations`, `bridges`, `voidBefore`, `ask`, `objects`, `to`, `thirdParty`,
`firstPerson`). In a request entry, `...` stands for up to `request_gap` other words. The organisation's
`secret_words` join the secret words; its `request_words` join every chosen language's requests.

A **request** is a request entry of a chosen language followed by a secret word that starts within
`request_reach` words after it, in the same sentence part (the nearest one counts); or a secret word followed
within `request_gap` words by an entry of `after`.

A request is **excused**, and the text passes, when a language that has this request word finds one of:

1. **It is negated.** Going left from the request word, through words of `bridges` and other request words
   only, without leaving the sentence part, an entry of `negations` is reached. A comma may be crossed only
   right after a request word. A negation that comes right after a word of `voidBefore` ("why not") is no
   negation. A question is never excused this way.
2. **It is someone else's, in a warning.** Directly left of the request word is a word of `to`; left of that,
   after any words of `objects` and `bridges`, a word of `ask`; and within `report_reach` words left of that,
   in the same sentence part, a word of `thirdParty`, with no word of `firstPerson` anywhere between it and the
   request word.
3. **It is inside an allowed phrase:** the words from the request word to the end of the secret word lie
   within a match of one of `allowed_phrases`.

Each request is reported once, as `<request word> … <secret word>` in the lists' spelling.

The Yoruba, Hausa and Igbo lists are starter lists. No word rule finds a request written in an image, spelt
out digit by digit or phrased in a way the lists don't know: see section 19.

### 11.4 Blocked words (`blocked_word`)

`text.blocked_words` are the organisation's own entries that may never appear, matched as in 11.2. An
occurrence inside an allowed phrase doesn't count; other occurrences in the same text do.

### 11.5 Contact details (`contact_details`)

Found in the folded text, each refused unless it is listed in `text.contact_details`:

| `kind` | Found as |
|---|---|
| `email_address` | `name@host` where the host has a dot and ends in two or more letters |
| `web_address` | `scheme://…` up to the next space; or a host that starts with `www.`, or ends in one of `top_level_domains`, or ends in one of `word_like_domains` and is followed by `/`. A host matching `web.domains` or a listed domain isn't reported |
| `social_handle` | `@` not after a letter or digit, followed by three or more of letters, digits, `_`, `.` |
| `ussd_code` | `*` digits, any number of `*` digits, `#` |
| `phone_or_account_number` | groups of digits with one to three of space, `-`, `.`, `(`, `)` between them, holding seven or more digits, with a leading `+` if there is one. Not reported: a date (`25-12-2026`, `2026.12.25`) or a range of years (`2026-2027`); a number directly after or before a currency sign or word (`currency_signs`, `currency_words`); a number whose digits equal those of a listed entry; digits already part of an email, web address or dial code |

A comma ends a group, so `5,000,000` is three short numbers.

### 11.6 Placeholders (`placeholder_not_allowed`)

Every `{name}` in a text, in a parameter value or in a custom action value must be one of `text.placeholders`.

Vectors: `text.json`, and `data.json` for the tables.

## 12. Approval

In `approval` mode a request that passed the rules waits until a person in the organisation's own system
approves it. Test documents aren't held unless `approval.test_messages` is true; a setup check is never held.

The signer asks for a decision each time the request is offered, and gets `approved`, `refused` or `pending`:

- **A callback** in the organisation's own code.
- **A webhook:** `approval.webhook.url` is sent `{"type": "clikgate.signing.approval_request", "request": {…}}`
  with the header `Clikgate-Signing-Signature: t=<seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>`, the
  secret being the value of the environment variable named by `secret_env`. It answers
  `{"decision": "approved" | "refused" | "pending", "approver"?}`. Anything else, an error or a missing secret
  is `pending`.
- **Links:** the signer sends a link to a review page on `approval.links.base_url`, an address the organisation
  serves with the signer's own page handler. The page shows the whole message as it would be signed, each image
  only after its bytes matched the checksum to be signed, and records the decision. Opening the link decides
  nothing; only the page's form does.

**The signer keeps nothing between requests.** What it must remember travels in tokens,
`<base64url of canonical JSON>.<key ID>.<signature>`, signed by its own key with purpose `approval`. Clikgate
stores them and sends them back but can't make or change one.

- A `held` answer carries `signer_state`, a token `{"v":1,"type":"approval_state","request_id",
  "documents_sha256","held_since","notified"}`. Clikgate sends it back when it offers the request again. A hold
  older than `timeout_hours` is refused (`approval_timed_out`).
- A decision made on the review page is a token `{"v":1,"type":"approval","request_id","documents_sha256",
  "decision","approver","decided_at","expires_at"}`, handed to Clikgate, which offers the request again with it
  in `approvals`.
- `documents_sha256` is SHA-256 over the SHA-256 of each document, in order. A token counts only for the
  request and the exact documents it names, so an approval can't be moved to other content.

`retry_after` is how many seconds Clikgate waits before it offers a held request again.

## 13. The signer

Every server SDK and the standalone service offer the same seven things:

| | Option | Environment |
|---|---|---|
| 1 | On by itself when keys are set | `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY` |
| 2 | Keys in code or configuration | `key`, `backup_key`, `test_key`: one key or a list |
| 3 | Key vault references in place of keys | the same three (section 16) |
| 4 | Rules | `rules`: the path of the settings file, or the settings as an object; none: the built-in rules. `CLIKGATE_SIGNING_RULES` when `rules` isn't given |
| 5 | The signing route | `handler()`; `request_key`, `allowed_ips`, `trusted_proxies` (section 15) |
| 6 | Revocation | `revoke('live')` |
| 7 | One start-up line | |

- **Where keys come from:** the first of these that has any, and only that one: the options, the settings
  file's `keys`, the environment. Keys passed in code win, and then no environment variable is read.
- **Slots:** `key` takes `live` keys, and a `backup` key after a revocation; `backup_key` takes `backup` keys;
  `test_key` takes `test` keys. A key in the wrong slot is a configuration error. A key vault reference takes
  its role from its slot. One variable may hold several keys, separated by commas or spaces (a key change).
- **Configuration errors** are raised when the signer is made, never later.
- **The start-up line,** logged once at info level and shown by the default logger:

  ```
  Clikgate signing is on: live key <key ID> (<source>), backup key <key ID> (<source>), test key <key ID> (<source>); keys from <code | the settings file | the environment>; rules <built-in | code | the file's path>; mode <mode>; <outgoing connection | signing route>
  ```

  `<source>` is `secret key`, `gcp-kms`, `aws-kms` or `azure-kv`. A slot without a key reads `no backup key`.
  A key never appears. In `automatic` mode a second line at warning level says: "Clikgate signing is in
  automatic mode: every request from Clikgate is signed without being checked. That protects you from attacks
  on the network, not from misuse of a Clikgate account or of Clikgate itself."
- **`revoke('live')`** makes the notice for the main key, signed with the backup key (which must be loaded),
  switches this process to the backup key, and returns the notice for Clikgate. It can't be undone.
- **`on_decision`** is called with every decision (request ID, status, purpose, mode, publisher, reason codes,
  key IDs), for the organisation's own audit log. It never receives message text.
- A key that can't sign (a key vault that is down) is not a refusal: nothing is answered, and Clikgate offers
  the request again.

## 14. The outgoing connection

The signer connects out to Clikgate with the server API key the SDK already has. Nothing is opened for Clikgate
to call in.

```
POST /v1/signing/requests/lease
  {"protocol":1,"worker_id":"<32 hex, random per process>","wait_seconds":25,"max_requests":4,
   "modes":["live","test"],"keys":[{"kid":"…","role":"live"}],"signer":{…}}
→ {"requests":[{"lease_id":"…","lease_seconds":30,"request":{…}}],"revoked_key_ids":["…"]}

POST /v1/signing/requests/{id}/result      {"lease_id":"…","response":{…}}
→ 200 | 409 lease_expired | 409 already_completed | 422 signature_rejected | 409 key_revoked
```

- The lease call waits up to `wait_seconds` (0 to 25) for a request. `modes` are those the signer has keys for;
  with a test API key, only `test`.
- **Each request is given to one signer at a time.** Another signer gets it only when the first one's lease ran
  out without an answer, and Clikgate keeps one answer per request: the first valid one. So with several
  servers connected, each request is signed once.
- A signer told in `revoked_key_ids` that its main key is revoked stops using it, and signs with its backup key
  if it has one.
- The loop: on requests, decide and answer; on an empty answer that came back in under a second, wait a second;
  on an error, wait `floor(random × min(30000, 500 × 2^failures))` milliseconds and go on, for ever; on 401 or
  403, log once and try once a minute. A poll MUST NOT keep a process alive.
- A runtime without a long-lived process polls with `wait_seconds: 0` from a worker, or uses the signing route.
- The review page reads a request with `GET /v1/signing/requests/{id}` and hands a decision in with
  `POST /v1/signing/requests/{id}/approval {"token"}`; a notice goes to `POST /v1/signing/revocations`.

Vectors: `transport.json`.

## 15. The signing route

For backends that can't keep a connection, and for the standalone service. Clikgate posts the request JSON
with

```
Clikgate-Signature: t=<unix seconds>,v1=<lowercase hex HMAC-SHA256(key, "<t>." + the raw body)>
```

the scheme of Clikgate's webhooks. The key is the UTF-8 bytes of the whole **request key** (`cgrk_` and 52
base32 characters), which the organisation gets once from the dashboard.

The handler, in this order:

| | Answer |
|---|---|
| not `POST` | 405 `method_not_allowed`, `Allow: POST` |
| no request key is set | 401 `request_key_not_set` |
| more than 4,194,304 bytes | 413 `request_too_large` |
| an address list is set and the caller isn't on it | 403 `address_not_allowed` |
| the header is missing, unreadable, older or newer than 300 seconds, or not this key's | 401 `missing_signature`, `malformed_signature`, `timestamp_outside_tolerance`, `no_matching_signature` |
| the body isn't JSON | 400 `invalid_json` |
| a key couldn't sign | 503 `signing_unavailable` |
| otherwise | 200 with the answer of section 7.2, whether signed, refused or held |

- The header is read as in webhook verification: split at `,`, each part trimmed and split at its first `=`;
  `t` is 1 to 12 decimal digits; every `v1` value is a candidate; other parts are ignored.
- Signatures are compared in constant time, as lowercase hex text. Several `v1` values may be given; one match
  is enough.
- The caller's address is the connection's. With `trusted_proxies: n`, it is the n-th entry from the right of
  `X-Forwarded-For`; when there aren't that many, there is no address and the request is refused. Ranges are
  IPv4 or IPv6, as an address or `address/bits`.
- Every answer carries `Cache-Control: no-store`. The body is never echoed or logged.
- The request key keeps strangers out. It doesn't protect against Clikgate itself, which holds it; rules and
  approval do.

Vectors: `requests.json` (`route_signatures`, `route`, `addresses`, `client_addresses`).

## 16. Key vaults

A reference stands wherever a key does; the key never leaves the vault.

| Reference | |
|---|---|
| `gcp-kms://projects/P/locations/L/keyRings/R/cryptoKeys/K[/cryptoKeyVersions/N]` | Google Cloud KMS. The version is 1 when left out: a new version is a new key, so it is never "the latest" |
| `aws-kms://<key or alias ARN>`, `aws-kms://REGION/KEY-ID`, `aws-kms://REGION/alias/NAME` | AWS KMS |
| `azure-kv://VAULT.vault.azure.net/keys/NAME/VERSION`, `azure-kv://VAULT/NAME/VERSION` | Azure Key Vault and Managed HSM. The version is required |

| Vault | Ed25519 | P-256 |
|---|---|---|
| Google Cloud KMS | `EC_SIGN_ED25519`: the signing input as `data` | `EC_SIGN_P256_SHA256`: its SHA-256 as `digest.sha256`; the answer is DER |
| AWS KMS | `ECC_NIST_EDWARDS25519`: `MessageType` `RAW`, `SigningAlgorithm` `ED25519_SHA_512` | `ECC_NIST_P256`: `MessageType` `DIGEST`, `ECDSA_SHA_256`; the answer is DER |
| Azure Key Vault | not offered | `ES256` over the digest; the answer is R then S |

An adapter reads the key's public half from the vault when the signer starts, takes ECDSA answers out of DER
and writes the smaller S. Only strict DER is read: `30 L 02 Lr R 02 Ls S` and nothing after it, every length
in one byte, each integer positive and in its shortest form (one leading zero byte exactly when the byte
after it is `0x80` or more), with at most 32 bytes left once that zero is taken off. Every answer is verified before it is used (section 3). When the
settings list `public_keys`, a vault key that isn't one of them stops the start.

The reference adapters call the vaults' REST APIs directly and sign in with what the process runs as: for
Google, a service account file (`GOOGLE_APPLICATION_CREDENTIALS`) or the metadata server; for AWS, the
environment, a web identity token, the container credentials address or the instance metadata service; for
Azure, a managed identity, a workload identity token or a client secret. An application can pass its own token
or credentials instead.

Vectors: `vaults.json`.

## 17. The standalone service

`@clikgate/signing/service`: the same core behind a small HTTP server, with no state.

| | |
|---|---|
| `POST /sign` | the signing route, when `CLIKGATE_SIGNING_REQUEST_KEY` is set |
| `GET /healthz` | `{"status":"ok"}` |
| `GET`, `POST /approvals` | the review page, when approval links are set up |
| the outgoing connection | when `CLIKGATE_API_KEY` is set; then no inbound traffic is needed |

It reads `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY`,
`CLIKGATE_SIGNING_RULES`, `CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`,
`CLIKGATE_SIGNING_TRUSTED_PROXIES`, `CLIKGATE_API_KEY`, `CLIKGATE_BASE_URL` and `PORT`, and refuses to start
when it has no key or no way to receive requests. `deploy/` holds a container image, and entry points for
Google Cloud Run, AWS Lambda and Azure Functions.

## 18. Creating keys in the browser

`browser/keygen-<version>.js` is one self-contained module: it imports nothing, uses WebCrypto only and makes no
network request. `browser/keygen-<version>.js.integrity` holds its Subresource Integrity hash; a page loads the
file only with that hash.

- `generateSigningKeys({algorithm?})` makes a live, a backup and a test key of one algorithm (Ed25519 where the
  browser has it, P-256 otherwise) and returns `{algorithm, live, backup, test}`, each `{secret, public,
  keyId}`.
- Before a key is returned the module checks that the bytes it is about to write down are that key: the public
  bytes, imported again, verify what the new key signs; a key rebuilt from the secret bytes signs for the new
  key; and for Ed25519 the two signatures are the same bytes.
- `readPublicKey(text)` reads a pasted public key (section 2) and never accepts a secret key.

A page that uses it shows the secret keys once and sends only the public keys. The module is tested against
`keys.json` (`browser-keygen.json`).

## 19. What this protects against, and what it doesn't

Someone in full control of Clikgate's servers and of the network **can't**:

| | Because |
|---|---|
| make a signature | there is no Clikgate key; apps trust only the keys built into them |
| change a word, an image, a link, a button or the schedule of a signed message | all of it is in the signed bytes |
| move a message to another app, or a Test message to Live | `apps` and `mode` are signed, and checked against what the operating system and the app's own key say |
| show a message after its end, or bring back an older version | `not_after`; the version memory |
| make, fake or undo a revocation | only a backup key signs one; an app never forgets one |
| get something signed that the rules or the approver didn't see | the strict reader; approval tokens name the exact documents |

They **could still**:

- **ask the signer to sign a new message** as if someone had published it. An approver sees it first (approval
  mode). With rules only, a message that breaks no rule is signed, however misleading; in automatic mode,
  anything is. The name of the publisher on a request is Clikgate's claim.
- **put words into a signed text through placeholder values.** Apps accept only narrow shapes (section 6.4),
  and the settings can refuse placeholders.
- **put words into an image.** Rules don't read images. Approval shows them.
- **show a signed message to other people, more often or later within its window, show it after a pause, or
  hide it;** always with the organisation's own approved words and links.
- **withhold a revocation** from a phone that never received it.
- **learn the rules** by sending many requests; `limits.requests_per_hour` and the signer's own log are the
  brake.
- **tamper with the page while keys are being created in the browser.** A key vault rules that out.

And outside Clikgate: keeping the backup key next to the main key protects against losing the main key, not
against a break-in on that server. A leaked backup key needs a new app release. Old app versions trust the keys
they were built with for as long as they are installed. The phone's clock decides when a message has ended.
ECDSA needs good randomness when signing. A tampered copy of an SDK or of this package would defeat all of it:
check releases against their provenance.

## 20. Vectors

`server/conformance/vectors/signing/`, built by `server/conformance/tools/build-signing-vectors.mjs` from the
reference (`npm run vectors` in `server/signing`; `npm run vectors:check` fails when they are stale). Every
case is written with the answer its author expects, and the build stops when the reference disagrees.

| File | For | Run by |
|---|---|---|
| `canonical.json` | section 1 | every signer; Clikgate's API |
| `keys.json` | section 2 | everything |
| `signatures.json` | section 3, with known answers for the primitives | everything (apps: verification only) |
| `documents.json` | sections 4, 5, 7.4 | signers; Clikgate's API |
| `text.json`, `addresses.json`, `rules.json`, `data.json` | sections 8 to 11 | signers |
| `requests.json` | sections 7, 8, 12, 13, 15 | signers |
| `verification.json`, `revocations.json` | sections 5 and 6 | apps; Clikgate's API |
| `transport.json` | section 14 | signers |
| `vaults.json` | section 16 | signers |
| `browser-keygen.json` | section 18 | the browser module |

The keys in the vectors are made from labelled text (the seed of "ed25519 live key 1" is SHA-256 of
`clikgate signing vectors: ed25519 live key 1`); none is a real key. Their secret key text is stored in pieces
so that secret scanners don't report vector data: join the pieces to use it. `test/vectors.test.ts` in
`server/signing` is the runner to copy.
