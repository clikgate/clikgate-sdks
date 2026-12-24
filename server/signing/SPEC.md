# Clikgate message signing: the specification

Version 1.3. This document is normative for everything that signs or checks an in-app message: `@clikgate/signing`
(the reference, in `src/`), the signing part of every Clikgate server SDK, the standalone signing service,
Clikgate's own API, the dashboard's key module and the mobile SDKs. When an implementation and this file disagree,
the implementation is wrong. When this file and the vectors (`server/conformance/vectors/signing/*.json`)
disagree, fix one of them in the same change.

The words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

**The idea.** A business's own server signs every in-app message before it can be published. The app shows only
messages that carry a signature made with a key whose public half is built into that app. Clikgate stores and
delivers signed messages but holds no signing key, so nobody at Clikgate, and nobody who breaks into Clikgate or
the network, can put a message into a business's app or change one.

**Conventions.** These hold everywhere in this document.

- A **character** is a Unicode code point. A length in characters counts code points: not UTF-16 units, not bytes,
  and not what a reader sees as one letter. A length in bytes is of the UTF-8 form.
- **Nothing is decided by a runtime's own Unicode data.** No rule here uses a runtime's normalisation, case
  mapping, locale, collation or character classes (`\s`, `\w`, `\d`, "is a letter"). Where characters are
  classified, the tables in `data.json` and `fold.json` decide, so one text gets one answer in every language and
  on every version of every runtime. Outside those tables a **digit** is `0` to `9`, a **letter** is `A` to `Z`
  or `a` to `z`, **lowercase** changes `A` to `Z` into `a` to `z` and nothing else, and **trimmed** means without
  the spaces (U+0020) and tabs (U+0009) at both ends.
- **Objects are walked in canonical key order** (section 1), never in the order a runtime keeps keys in. That
  fixes the order of everything that is found and reported.
- **Which words are fixed.** The refusal sentences (7.3), the start-up line and the three warnings (13) are part of
  this specification. The wording of other errors is not: only their codes are, and for the settings file the
  line. The vectors hold the reference's wording of settings errors, and a port SHOULD use it.
- A `path` is a JSON pointer (RFC 6901).

Contents:

1. [Canonical JSON](#1-canonical-json)
2. [Keys](#2-keys)
3. [Signatures](#3-signatures)
4. [The message document](#4-the-message-document)
   4a. [The settings document](#4a-the-settings-document)
5. [Revocation](#5-revocation)
   5a. [Withdrawal](#5a-withdrawal)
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
- **No error message, log line or exception text may contain a key or part of one,** and neither may any string
  form or serialisation of an object that holds one (section 13).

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
| `inapp-settings` | the organisation's delivery settings (section 4a) | the same keys as a message of that mode |
| `withdrawal` | a withdrawal notice (section 5a) | the same keys as a message of that mode |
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
| `preview` | `false`, or `{"device": "<preview ID>"}` | `false` for a published message. A preview of a draft names the one paired phone it is for: only that phone shows it (6.3) |
| `not_before` | `null` or Unix seconds | when the message starts. A preview has no start |
| `not_after` | `null` or Unix seconds | **at and after this the app never shows the message**; `null` is no end. A signed preview always has an end, which the signer writes |
| `message` | object | everything the app draws and does |

IDs are 1 to 64 characters from `A-Z a-z 0-9 _ -`; identifiers 1 to 255 from `A-Z a-z 0-9 . _ -`; a variant 1
to 20 from `a-z 0-9 _`; a preview ID 16 to 64 from `A-Z a-z 0-9 _ -`; `version` is from 1 to 2147483647; times
are from 0 to 253402300799; when both times are set, `not_before` is earlier. A number here is a JSON integer:
`true`, `"1"` and `1.5` are not.

**Previews.** `preview` has the same shape in both modes: `false`, or an object with exactly the key `device`.
A preview is shown at once and for a short time: it has no start, and it lasts 1,800 seconds from the moment it
is signed, however long it waited to be signed. So a preview has two forms. **In a request** its `not_before`
and its `not_after` are both null: nobody but the signer says when it ends. **As it is signed,** its
`not_after` is the signer's own clock at the moment of signing plus 1,800, written into the document by the
signer; the signatures are for that text, and the answer carries it (7.2). An app reads the signed form only. A
preview in a test build is a Test document, signed with the test key. A preview in the store app is a Live
document: it is signed with the live key like any Live message, with every rule applied. A preview is
delivered to nobody but the phone it names, is never counted, and never changes the version an app remembers.

`message` MUST hold an integer `schema_version` from 1 to 2147483647. A signer looks at these parts of it; the
rest is signed as it is:

| Key | |
|---|---|
| `content` | the layout. Every object under a key `action` or `tap_action`, anywhere in it, is an action. A text under a key `asset_id` or `image` names an asset. A key `translation_key` names a text of the app's own (11.7) |
| `translations` | `{language: {text ID: text}}`: every text of the message that the app can show |
| `placeholder_fallbacks` | `{placeholder: {language: text}}`: what is shown when a value can't be filled in |
| `default_language` | a language code: the language a fallback text is taken from when the language of the text being shown has none (6.5) |
| `assets` | `{asset ID: {…, "variants": {density: {"sha256": 64 lowercase hex, "bytes": integer, …}}}}`: the app takes checksums from here and nowhere else |
| `image_overrides` | `{language: {block ID: asset ID}}`: the images that differ by language |
| `links` | `{link ID: {"deep_link": {"path", "data"} or null, "web_url": string or null}}`: where each Clikgate link a button opens leads, fixed when the message was published. The app opens only these |

**Signed:** the organisation, the mode, the apps, the message ID, version and variant, the one phone a preview
is for, the time window, the whole layout, every action, every language, every asset checksum, every Clikgate
link's destination, and (in the signing input) the key ID.

**Not signed,** because Clikgate decides it when it delivers: who receives a message, in which order, how
often for that one message, and whether it is paused. Pausing a message never needs a signature. The
organisation's own limits and quiet screens are signed apart (section 4a), and so is the end of a message that
is ended or archived (section 5a).

**A published message always ends.** Clikgate writes a `not_after` into every published document, at most 90
days after the later of now and `not_before`, whatever mode the organisation's signer runs in, and asks for a
new signature before it is reached (section 8). A signer in `rules` or `approval` mode refuses a published
message without an end (`window_too_long`); a signer in `automatic` mode checks no window, so for its
organisation this is Clikgate's rule alone. The document's shape still allows `null`, and an app still accepts
it (6.3).

Reading a document reports the first problem, in this order: the text isn't canonical (`not_canonical`, with the
reader's code); it isn't an object (`invalid_document`); `v` or `type` (`unsupported_document`, at `/v` or
`/type`); the set of keys (`invalid_document`); then each key in the table's order (`invalid_document`, with a
pointer to the key). Inside `apps` the pointer is `/apps` for the list itself, `/apps/<index>` for an entry that
isn't an object with exactly its three keys, then `/apps/<index>/id`, `/platform` and `/identifier`. `preview` is
reported at `/preview` when it is neither `false` nor an object with exactly the key `device`, and at
`/preview/device` when that isn't a preview ID. A window that doesn't end after it starts is reported at
`/not_after`; then a preview with a start, at `/not_before`; then, at `/not_after`, a signed preview without an
end, or a preview in a request that names one; `schema_version` at `/message/schema_version`.

Whoever makes a document MUST put into it everything the app will open, as it will be opened:

- tracking parameters are written into web addresses before signing;
- a Clikgate link is listed under `links` with the destination it has at that moment;
- a Clikgate link (an address that Clikgate resolves, on one of its own link domains or on the organisation's,
  10.3) is never written as a `web` or `deep_link` action. It goes in as a `clikgate_link` action with its
  destination listed, because where such an address leads is decided when it is opened, not when it is signed.
  A signer refuses it otherwise. A page of the app may be written as an app link in its web form (10.2): that
  is not a Clikgate link, because a phone opens the page by its path and asks nobody where the address leads.

Vectors: `documents.json` (`request_messages` and `signed_previews` for the two forms of a preview).

## 4a. The settings document

How often messages may show, where they stay quiet and which web domains they may open are settings of the
whole organisation, not of one message. They are signed too, as one document for each organisation and mode,
with purpose `inapp-settings`: canonical JSON with exactly these seven keys.

```json
{"mode":"live","not_after":1803859200,"org":"org_…",
 "settings":{"limits":{"overlays_per_session":1,"per_day":1,"per_week":3},
             "quiet":{"defaults":true,"screens":["checkout"],"words":[]},
             "web_domains":null},
 "type":"inapp_settings","v":1,"version":7}
```

(Shown on several lines; the signed text is canonical, on one.)

| Key | Rule |
|---|---|
| `v`, `type`, `org`, `mode` | `1`; `"inapp_settings"`; an ID; `live` or `test`, as in section 4 |
| `version` | a whole number from 1 to 2147483646. It goes up by one with every change of the settings |
| `not_after` | Unix seconds, 0 to 253402300799. **Never null:** signed settings always end, and are asked for again before they do |
| `settings` | an object with exactly `limits`, `quiet` and `web_domains` |
| `settings.limits` | an object with exactly three whole numbers: `per_day` 1 to 50, `per_week` 1 to 200, `overlays_per_session` 1 to 5 |
| `settings.quiet` | an object with exactly `defaults`, `screens` and `words` |
| `settings.quiet.defaults` | `true` or `false`: whether the quiet words built into the SDK apply. `false` is the organisation's choice to turn them off |
| `settings.quiet.screens` | a list of 0 to 200 screen names, each a text of 1 to 100 characters |
| `settings.quiet.words` | a list of 0 to 50 words on top of the built-in ones, each a text of 1 to 40 characters without a capital letter `A` to `Z` |
| `settings.web_domains` | `null` (no list), or a list of 0 to 200 hosts (10.1): lowercase, punycode for other scripts, no wildcard |

A screen name and a word hold no character from U+0000 to U+001F and no U+007F. The same entry may stand in a
list twice; the order of a list means nothing. A problem is reported like a problem in a message document:
`not_canonical`, `unsupported_document` (at `/v` or `/type`) or `invalid_document`, with the path of the first
part that is wrong in the order of the table above (a wrong set of keys is reported at the object that has it:
`""`, `/settings`, `/settings/limits`, `/settings/quiet`).

The document names no app: the keys an app trusts already tie it to its organisation, and one document serves
every app of that mode. It travels as `{"signed": "<the canonical text>", "signatures": [{"kid", "sig"}]}`, like
a notice, signed by every key the signer has for the mode. After a revocation it is asked for again like every
current message (section 5).

What an app does with it is in 6.7; how it is asked for and what a signer checks, in 7.5 and section 8.

Vectors: `settings.json`.

## 5. Revocation

A **revocation notice** is a canonical JSON object with exactly these keys, signed with purpose `revocation` by
a backup key:

```json
{"issued_at":1796083200,"org":"org_…","revoked_kid":"<key ID>","type":"revocation","v":1}
```

It travels as `{"signed": "<the canonical text>", "signatures": [{"kid", "sig"}]}`, in every manifest.

An app takes a notice in only when all of this holds; otherwise it ignores it, with no effect and no error:

1. one of the first 8 signatures of the notice's bytes verifies with a key the app trusts whose role is `backup`;
2. the text reads as a notice;
3. `revoked_kid` is the ID of a key the app trusts whose role is `live`.

Then the key ID is added to the app's **revoked set, which is never cleared** and is kept where the operating
system doesn't empty it. From then on the app ignores every signature that names that key, also on messages it
already holds.

Only backup keys revoke, and only main keys can be revoked. A leaked backup key means a new app release.

A signer that has the backup key loaded signs every Live document with it as well as with the main key; after a
revocation the app simply uses the second signature. A signer that keeps the backup key elsewhere signs with the
main key only; after a revocation the backup key is put in the main key's slot and every current message is
signed again. Clikgate asks for those signatures with ordinary requests (7.1), which carry the message's
original publisher and go through every check like any other. A signature made earlier with the revoked key
proves nothing.

Vectors: `revocations.json`, and the `manifests` of `verification.json`.

## 5a. Withdrawal

Ending a message in Clikgate takes it out of the manifest, and nothing signed says so: whoever controls what a
phone is sent could list the message again for as long as its signature lasts. A **withdrawal notice** closes
that. It is a canonical JSON object with exactly these seven keys, signed with purpose `withdrawal` by the keys
that sign a message of that mode (in Live, the main key, and the backup key when the signer has it loaded; in
Test, the test key):

```json
{"issued_at":1796083200,"message_id":"iam_…","mode":"live","org":"org_…","through_version":4,"type":"withdrawal","v":1}
```

`org` and `message_id` are IDs, `mode` is `live` or `test`, `through_version` is a whole number from 1 to
2147483646 and `issued_at` is Unix seconds, 0 to 253402300799. It travels as
`{"signed": "<the canonical text>", "signatures": [{"kid", "sig"}]}` under `withdrawals` in every manifest.

An app takes a notice in only when all of this holds; otherwise it ignores it, with no effect and no error:

1. `signed` is a string of at most 1,048,576 bytes and `signatures` is a list;
2. one of the first 8 signatures verifies for purpose `withdrawal`, found exactly as step 2 of 6.3 finds the
   signature of a message: with a trusted key that isn't revoked and fits the app's mode;
3. the text reads as a withdrawal notice;
4. its `mode` is the app's mode.

Then the app sets what it remembers for `message_id` in its version memory (6.1) to `through_version + 1`,
unless it already remembers that much or more. From then on every version of that message up to
`through_version` fails step 9 of 6.3 as `older_version`, in every variant, also when it is offered again
without the notice: the version memory is kept for good. A version signed after the withdrawal (`through_version
+ 1` or later) is shown like any other, so a message that is published again is not lost. A message the app
never saw is withdrawn all the same. A preview is neither compared nor remembered (6.3), so a withdrawal
doesn't touch one; a preview ends by itself.

A notice is made when a message is ended or archived, for the highest version that was ever signed. **Pausing
a message makes no notice:** a pause is meant to be undone, and a withdrawal can't be. A signer signs a notice
without looking at its rules about content or at who asked (7.5). What it does look at is whether it signed that
message: **a signer signs a notice only for a message it signed itself, and never past the version it signed**
(section 12, "Taking a message away"). So a notice can't reach the versions that are still to come: whatever
was withdrawn, the organisation can publish the message again as a new version. A signer also signs only so
many notices an hour (section 8, step 9), and asks a person first where its settings say so.

A withdrawal differs from a revocation in what it takes away and in who may sign it: one message up to one
version, signed by any key of the mode; a revocation takes away a key and is signed by a backup key only. A
notice signed by a key that is revoked counts for nothing, so after a revocation Clikgate asks for the current
notices again, as it does for messages.

Vectors: `withdrawals.json`, the `manifests` of `verification.json`, and `requests.json` (`withdraw.*`).

## 6. Checking a message in the app

### 6.1 What the app holds

- **Trusted keys:** the `cgpk_…` texts given at setup, read once, in order (key ID, algorithm, role, bytes). A
  text that isn't a public key is left out. Of two texts for the same key ID the first counts, with its role.
  The first 8 that remain are the trusted keys.
- **Mode**, from the SDK key the app was built with. **Platform and identifier**, from the operating system.
- **Its preview ID,** when the phone is paired for previews. The phone makes it itself when it is paired, from
  at least 128 random bits; Clikgate learns it and never chooses it, so one signed preview can't be meant for
  two phones. A phone that isn't paired has none.
- **Whether it is paired.** Two things hang on this: a paired phone shows previews (step 7 of 6.3), and in a
  test build it may show a Test message outside its window (step 8). A phone MUST become paired only by an act
  of its user on that phone: a code scanned or typed, on a screen that names the organisation's app and says
  what pairing does (this phone will show drafts). It MUST NOT become paired by anything Clikgate sends: not by
  a field of a manifest, not by a push, not by a link that opens without that confirmation. It makes its
  preview ID at that moment, and forgets it, and is no longer paired, when its user unpairs it or after 90
  days in which it showed no preview.
- **The revoked set** and **the version memory** (`{message ID: highest version seen}`), both kept for good, and
  kept apart for each mode. A withdrawal raises what the memory holds for a message (section 5a), and the
  version of the signed settings is remembered in it under the name `~settings`, which no message ID can be.
- **The signed settings it last accepted** (6.7), as they arrived: text and signatures. They are replaced only
  by newer ones that pass every check, and kept apart for each mode.

None of this comes from Clikgate at run time.

### 6.2 A manifest entry

```json
{"id": "iam_…", "version": 4, "variant": null,
 "signed": "<the document's canonical text, as a JSON string>",
 "signatures": [{"kid": "…", "sig": "…"}]}
```

The UTF-8 bytes of the string `signed` are the signed bytes. Everything about the message comes from them. The
entry also carries delivery fields (priority, limits, and so on), which aren't signed. A missing `variant` is
`null`.

### 6.3 The check

For each manifest: take in its `revocations` (section 5), then its `withdrawals` (section 5a), then its
`signed_settings` (6.7), then check each entry, in this order. The order matters: a key revoked by this
manifest signs nothing in it, and a message withdrawn by it is refused in it.

1. `signed` is a string and `signatures` a list, and the bytes of `signed` are at most 1,048,576: else
   `malformed`.
2. Of the first 8 entries of `signatures`, in order, pass over those that aren't an object whose `kid` names a
   trusted key, those whose key is revoked, and those whose key doesn't fit the mode (live mode: `live` or
   `backup`; test mode: `test`). Verify the others against the signing input for purpose `inapp-message`. The
   first that verifies wins. If none does: `unknown_key` when no entry named a trusted key; `bad_signature` when
   one was tried and failed; otherwise `key_revoked` when a revoked key was named, else `wrong_mode`.
3. Read the document (section 4): a problem is `malformed`. The reference uses the strict reader. An app MAY
   use any JSON parser followed by the same shape checks; the two differ only for a signed text that isn't
   canonical, which no conforming signer signs.
4. `mode` isn't the app's mode: `wrong_mode`.
5. `apps` isn't `"all"` and has no entry with the app's platform and exactly its identifier: `wrong_app`.
6. `message_id`, `version` or `variant` differs from the entry's: `malformed`.
7. `preview` isn't `false`, and the phone has no preview ID or its preview ID isn't exactly `preview.device`:
   `wrong_device`.
8. `not_after` isn't null and the time is at or after it: `expired`. The one exception: a paired test phone, in
   test mode, may be shown a Test message that isn't a preview outside its window ("Show now"). A preview never
   outlives its end.
9. Unless it is a preview: a `version` lower than the remembered one is `older_version`; otherwise the version
   is remembered, before the message can be shown. A preview is neither compared nor remembered.

A message that passes is **never shown before `not_before`**, by the phone's own clock; until then it is kept.
A start in the future is not a failure. The same exception applies: a paired test phone, in test mode, for a
Test message that isn't a preview.

Every failure is reported as `inapp_render_skipped` with the reason `signature_invalid`; the detail above is for
the debug log.

### 6.4 What the app uses

The signer's rules look at the parts of a message named in section 4. They protect a reader only when the app
uses nothing else. An app MUST:

1. **Draw only the texts of `translations` and `placeholder_fallbacks`.** A block names a text by its ID; a text
   ID that isn't found draws nothing. No other field of the layout is ever shown as text.
2. **Run only the objects under `action` and `tap_action` inside `content`,** and of an action only the fields
   its type lists (section 8). Nothing else in a message is run or opened.
3. **Show one of its own texts only where the signed layout names its key** (`translation_key`).
4. **Open an address exactly as it is signed.** `add_utm` is ignored. A value that is filled into an address is
   written percent-encoded, as one component.
5. **Open a Clikgate link only to the destination listed under `links`,** and a deep link only as 6.6 says:
   by itself, without asking Clikgate or anyone where an address leads.
6. **Use an image only when its bytes match the size and SHA-256 in `assets`.**
7. **Never show a message before `not_before` or at or after `not_after`** (6.3), whatever the delivery fields
   say.
8. **Keep a preview to itself:** it is shown only on the phone it names, isn't counted as an impression or a
   tap, and is forgotten at its end.
9. **Set every paragraph of a text from its first strong character,** whatever the direction of the app, the
   device or the language: from the right when the first letter or right-to-left character of the paragraph is
   a right-to-left one, from the left otherwise (rules P2 and P3 of the Unicode bidirectional algorithm, for
   each paragraph by itself; a paragraph with no such character is set from the left). The signer reads every
   text in the orders this gives (11.2), and an approver sees it set the same way (section 12).
10. **Fill placeholders as 6.5 says,** in one pass, and put nothing else into a text.

### 6.5 Values filled in on the phone

A text may hold placeholders: `{`, one of the five names of `placeholders`, and `}`, written exactly so. An app
replaces each of them, in one pass from the start of the text (what it puts in is never looked at for
placeholders again), with the first of these that there is:

1. the value Clikgate sent for that name when it delivered the message, when it has the shape below.
   `goal_progress` is never taken from outside: the app counts it itself;
2. the fallback text of `placeholder_fallbacks` for that name: the one written for the language of the texts
   being shown (the name of the `translations` entry they come from), else the one written for the message's
   `default_language`.

A message with a placeholder that has neither is not shown. A text that an action hands the app (a custom
action's value, a Clikgate link's `data`) is filled in the same way, with the language of the texts being
shown. A value in an address is written percent-encoded, as one component (6.4).

Values aren't signed, so an app MUST treat them as untrusted: it accepts a value only in the shape below. It
MUST also draw an accepted value as a piece of its own, between U+2068 and U+2069 (a first strong isolate and
its end), so that a name in another script can't change the order of the signed words around it. A fallback
text is signed, and is put in as it is. Everything here is decided by the tables of `data.json`
(`value_shapes`, `value_letters`, `value_marks`, `value_max_marks`, `value_years`, `value_abbreviations`,
`value_secret_words`, `value_request_words`, `value_contact_words`, `skeleton`, `inner_signs`,
`currency_signs`, `currency_words`, `currency_prefixes`), never by the platform's own idea of a letter.

| Placeholder | Accepted |
|---|---|
| `first_name_of_referrer`, `campaign_name`, `partner_display_name` | a **name**, with the limits of `value_shapes` |
| `reward_amount` | an **amount** |
| `goal_progress` | made by the app from its own numbers; never taken from outside |
| any other name | never |

**A name** has 1 to `max_characters` characters. Each character, looked at in this order, is:

- **a space** (U+0020): not first, not last, not after another space. Spaces part the words, and a name has
  at most `max_words` of them;
- **a digit.** The digits of a name are at most `max_digits` in all; or, where its shape says `year`, they are
  exactly one run of four digits that is a number from `value_years` (1900 to 2100), and no other digit. A
  short code is a number to text or to call, and a name has no room for one;
- **a punctuation character** of the shape's `punctuation`. A `.` is refused unless it stands directly after
  the only letter since the last character that wasn't a letter or a mark (`J.`), directly after such a run
  of letters whose bases, joined, are an entry of `value_abbreviations` (`Ltd.`), or directly between two
  digits (`2.5`);
- **a mark:** a code point of `value_marks`, or of the `marks` of the name's script. It stands directly after a
  letter or another mark, and one letter carries at most `value_max_marks`;
- **a letter:** a code point in the ranges of one script of `value_letters`. Every letter of a name is of the
  same script, and a name has at least one;
- anything else: the value is refused.

`value_letters` gives every letter a **base**: what it is read as (`É` is `e`, Cyrillic `Р` is `p`, `ß` is
`ss`), or `.` for a letter with no Latin reading. Two more things are then refused.

*How a web address is written.* Write the name with a space for a space, each digit and punctuation character
as itself, nothing for a mark, and for a letter the first character of its base (`x` when the base is `.`). The
name is refused when that text holds `www.`; or a `.` followed by two characters `a` to `z`; or a character `a`
to `z`, then `.`, then two characters from `a` to `z` and `0 1 3 4 5 7`.

*Words it may not hold.* Read the name as a list of units:

- a space or a punctuation character ends the unit. One exception: a run of punctuation characters that are
  also of `inner_signs` (`!`, `(`, `)`), with a letter, a mark or a digit directly before the run and a letter
  or a digit directly after it, ends nothing; each of its characters adds what `skeleton` reads it as, so
  `P!N` is `pin` and `passw()rd` is what `password` is;
- a digit adds what `skeleton` reads it as, or itself;
- a letter adds its base, each character of it read through `skeleton`. Before it is added: when the letter is
  `A` to `Z` and the character before it was a letter `a` to `z`, the unit ends ("EnterPIN" is `enter`, `pin`);
  when the letter is `a` to `z` and the two or more characters before it were letters `A` to `Z`, the last of
  those is taken off the unit, the unit ends, and that letter is a unit by itself ("PINcode" is `pi`, `n`,
  `code`). Marks are passed over when looking back;
- a mark adds nothing.

A name **holds** an entry of a word list when, at any unit, one of these equals a one-word entry, or that entry
followed by `s` or `es`: the unit; the unit joined with the next one; or, where a run of two or more
one-character units begins, that whole run joined. It also holds an entry of several words when the units from
there on are that entry's words, each with the same two endings allowed.

- A name is refused when it holds an entry of `value_secret_words`.
- A name whose shape says `phrase` (a campaign or a partner name: long enough to say something) is refused
  when it holds an entry of `value_request_words` (the built-in request words of one word, in every language,
  without those of `value_held_words`: section 19) or of `value_contact_words` (`call`, `text`, `whatsapp`,
  `telegram` and the like). A first name keeps its two words whatever they are.

**An amount** has 1 to 24 characters, in this order and with nothing else:

1. optionally, a currency before the number: a character of `currency_signs` and then at most one space; or a
   word of letters that, in lowercase, is one of `currency_words`, and then at most one space; or a word that is
   one of `currency_prefixes`, directly before the digits (`N5,000`);
2. the whole part: one or more digits without a leading zero (`0` alone is allowed), at most nine. When its
   first one to three digits, which then don't start with `0`, are followed by a separator and exactly three
   digits, the number is grouped: every group after the first is that same separator and exactly three digits.
   A separator is `,`, `.`, a space, U+00A0 or U+202F;
3. optionally, a decimal part: `.` or `,` (not the grouping separator of a grouped number), then one or two
   digits;
4. optionally, a currency after the number: at most one space, then a character of `currency_signs` or a word
   that is one of `currency_words`. A space with nothing after it is refused.

A space here is U+0020, U+00A0 or U+202F. **A whole part of seven or more digits is accepted only with a
currency before or after it, or grouped with commas:** a bare run of digits, and groups set apart by spaces or
dots, are how a phone number is written.

**What a value can and can't carry.** A value can't carry a line break, an invisible character, a letter of a
second script, an `@`, a `:`, a `/`, a `#`, a web address, a built-in secret word in any of the spellings
above, more than two digits besides one year, or a number of seven or more digits that isn't marked as money.
A campaign or partner name can't carry a built-in word that asks ("send", "verify") or a word for a way to
reach somebody ("call", "WhatsApp"). The price of that: a name that is itself a call to act ("Tell a Friend")
is not shown, and the signed fallback text is. A value can still carry a few ordinary words: up to two in a
first name, up to five in a campaign or partner name ("Your account is blocked" and "Transfer to new account"
are accepted as campaign names). What a value says next to the signed words is for the signer to judge: it
reads every text with a placeholder taken for whatever a phone may be given (11.7). An organisation that can't
accept a free name removes the placeholder (`text.placeholders`, section 9); see section 19.

### 6.6 Opening a deep link

The `path` of a `deep_link` action, and of its fallback, names a page of the app. A phone opens that page by
itself. **It never asks Clikgate, or anyone, where an address leads, and it holds no list of hosts for this:**
nothing in a manifest or in the app decides which hosts a deep link may have. The organisation's signer decided
that when it signed, and the phone opens exactly what was signed. In this order:

1. **An app path** (it starts with `/`): it must read as an app path (10.2). The phone hands it to the app's
   own path handler, as it is written.
2. **An app link in its web form** (it starts with `https://`):
   - every character is printable ASCII (U+0021 to U+007E), none is a backslash, and the address has at most
     2,000 characters;
   - what stands between `https://` and the first `/`, `?` or `#` holds no `@` and no `:`, and is a host
     (10.1): no IP address, no user name, no port;
   - what follows the host is the app path: `/` when nothing follows, and `/` put before parameters that stand
     alone. It must read as an app path (10.2), which also rules out a fragment.

   The phone opens that app path exactly as in point 1. The host is compared with nothing. No link is resolved,
   no click is recorded, no browser is opened and no other app is asked. (This is the web address of 10.1,
   without a fragment, whose path and parameters read as an app path.)
3. **A link on the app's own scheme** (anything else): it must read as an app link (10.2), and its scheme must
   be one that this app itself registered and not one of `unsafe_schemes` (`data.json`). It is opened inside
   this app and nowhere else.
4. An address that fails its point opens nothing. The fallback is next: a fallback `path` by these same points,
   a fallback `url` as a web page.

The address is read as it is signed, with its placeholders in place; a value is then filled in percent-encoded
as one component (6.4), which can't change what the address is.

What a Clikgate link opens in the app (`deep_link.path` under `links`) is always an app path, opened as in
point 1 with the link's `data` as further parameters. Its `web_url` is a web page.

Vectors: `verification.json` (`cases`, `manifests`, `placeholder_values`, `deep_links`).

### 6.7 The settings in force

A manifest carries the delivery settings twice: unsigned, as before, and as `signed_settings`
(`{"signed", "signatures"}`, section 4a) when the organisation's signer signs them.

**Taking them in.** An app checks `signed_settings` in this order, and the first failure ends the check with
nothing changed:

1. `signed` is a string of at most 1,048,576 bytes and `signatures` is a list: else `malformed`;
2. the signature, exactly as step 2 of 6.3, for purpose `inapp-settings`;
3. the text reads as a settings document: else `malformed`;
4. its `mode` is the app's mode: else `wrong_mode`;
5. the time is before `not_after`: else `expired`;
6. `version` is not lower than the one remembered under `~settings`: else `older_version`.

Settings that pass are kept, in place of the ones the app held, and their version is remembered.

**Which settings count.** After a manifest was taken in, and whenever the app decides whether to show a message:

| The app | Limits | Built-in quiet words | Quiet screens and more quiet words | Web domains |
|---|---|---|---|---|
| holds signed settings that pass steps 1 to 6 now (a key revoked since, or their end, fails them) | the document's | on, unless `quiet.defaults` is `false` | the document's | the document's |
| holds none that pass, and remembers a version under `~settings` | 1 a day, 3 a week, 1 pop-up in a session | on | the unsigned ones | the unsigned list, narrowed by the last signed one (below) |
| has never accepted signed settings | the unsigned ones, each at least 1 and at most 50, 200 and 5; with none given, 1, 3 and 1 | on | the unsigned ones | the unsigned list |

- With signed settings in force **nothing unsigned replaces or widens them.**
- The second row is the floor: an app that has once held signed settings never goes back to trusting unsigned
  ones, whatever a later manifest leaves out. Its web domains are the unsigned list when the last signed
  settings it holds (ended or not) had no list; the last signed list when the manifest gives none; and
  otherwise the hosts that are in both.
- **Only signed settings turn the built-in quiet words off.** Unsigned quiet screens and words are added to the
  built-in ones and never take their place.
- **A limit that a message carries for itself only narrows:** the app uses the lower of the message's own limit
  and the organisation's.

Every failure is for the debug log only; the app goes on with the row that applies.

Vectors: `settings.json` (`cases`, `message_limits`), and the `manifests` of `verification.json`.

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
  "signer_state": null,
  "renews": null
}
```

A request is JSON (RFC 8259), **read by value**: a number is its value, so `1.0` and `1e0` are the integer 1,
and of two equal keys in one object the last one counts. `NaN`, `Infinity`, an escape for half of a surrogate
pair, and a byte order mark before the text are not JSON: a reader that would let one of them through puts its
own check in front. Anything below that is missing or of the wrong kind makes the request `invalid_request`.

- `protocol` is `1`. A larger whole number is `unsupported_protocol`.
- `id` and `organization_id` are IDs (section 4). `mode` is `live` or `test`.
- `purpose` is `publish`, `preview`, `setup_check`, `settings` or `withdraw` (7.4, 7.5). A signer that doesn't
  know a purpose answers `invalid_request`; so does a signer older than version 1.1 of this document for the
  last two.
- `created_at` and `expires_at` are whole numbers from 0 to 253402300799, and `created_at` isn't later.
- `publisher` is who published the message in Clikgate: `{"type": "user", "email", "role"}` or
  `{"type": "api_key", "api_key_prefix"}`, each with an optional `id` (an ID). `role` is 1 to 40 characters,
  a letter `a` to `z` and then `a-z 0-9 _`. `api_key_prefix` is 1 to 40 characters from `A-Z a-z 0-9 _`.
  `approver` is who approved it in Clikgate: the same shape, `null`, or absent. **Both are Clikgate's claims.**
  Rules may restrict them and approvers see them; nothing treats them as proof.
- **An email address** is 3 to 254 characters with exactly one `@`, which is neither first nor last. It holds no
  character below U+0021, none from U+007F to U+009F, none of `other_spaces` (`data.json`) and none of the
  `remove` ranges of `fold.json`: nothing that a log, a chat message or a page can't show as it is.
- `documents` holds 1 to 10 texts: one per A/B variant. All are signed or none.
- `info` is an object, or absent. It is for people to read (`message_name` is shown to approvers), and a
  signer uses two parts of it: `link_domains` (10.3) and `asset_urls` (section 12). `link_domains` is a list of
  at most 50 entries, null or absent. Clikgate sets `reason` to
  `"revocation"` when it asks for a message to be signed again after a key was revoked (section 5), and to
  `"renewal"` when it asks again before a signature runs out (section 8). Such a request carries the message's
  original publisher, and goes through every check like any other. Nothing is decided by `reason`: what lets a
  renewal through without a second approval is `renews`, below.
- `approvals` is a list of at most 5 texts, or absent; `signer_state` is a text, `null` or absent. Each text
  is at most 4,096 characters (section 12).
- `renews` is what a renewal brings with it: the documents it renews and their signatures (section 12,
  "Renewing what was approved"). It is `{"documents": [<canonical text>, …], "signatures": [[{"kid", "sig"}, …],
  …]}`, `null` or absent: `renews.documents[i]` is the signed document that `documents[i]` renews, and
  `renews.signatures[i]` are signatures of it. **It is never a reason to refuse a request.** A `renews` of any
  other shape is taken as absent, and the request is then an ordinary one. A signer older than version 1.2 of
  this document ignores the key.
- `withdraws` is what a `withdraw` request brings with it: the message it takes away, as it was signed, and
  that text's signatures (section 12, "Taking a message away"). It has the shape of `renews` with exactly one
  entry in each list: `{"documents": [<canonical text of one signed message document>], "signatures": [[{"kid",
  "sig"}, …]]}`, with 1 to 8 signatures; other keys inside it, and inside a signature, are ignored. A `withdraws`
  of any other shape is taken as absent, and **a `withdraw` request without it is refused**
  (`withdrawal_not_proven`). On a request of another purpose the key is ignored, as `renews` is on a `withdraw`.
  A signer older than version 1.3 of this document ignores the key and signs every notice.
- Other keys are ignored.
- A request is at most 4,194,304 bytes.

### 7.2 Answer

```json
{"protocol":1,"id":"sgr_…","status":"signed","signatures":[[{"kid":"…","sig":"…"}]],"signer":{…}}
{"protocol":1,"id":"sgr_…","status":"signed","signatures":[[…]],"signed_documents":["<canonical text>"],"signer":{…}}
{"protocol":1,"id":"sgr_…","status":"refused","reasons":[{"code":"…","message":"…","document":0,"path":"…"}],"signer":{…}}
{"protocol":1,"id":"sgr_…","status":"held","hold":{"code":"waiting_for_approval","message":"…","retry_after":30},"signer_state":"…","signer":{…}}
```

`signatures[i]` are the signatures of `documents[i]`, one per signing key: every main key that isn't revoked,
in the order given, then the backup key when it is loaded. **For a request with the purpose `preview`,** a
`signed` answer also carries `signed_documents`: for each document, the exact text that was signed, which is
the document of the request with its `not_after` written in (section 4). The signatures are for those texts,
and those texts are what is stored and delivered. No other answer has that key. `signer` is `{"core", "sdk", "mode", "rules",
"tables"}`: the versions of the core and of the SDK it runs in, the mode, `built-in` or `sha256:<hex>` of the
settings (section 9), and the version of the tables the text rules use (`<unicode_version>-<table_version>` of
`data.json`, such as `18.0.0-3`). The `id` of an answer to a request whose `id` can't be read is `""`.

**What Clikgate does with a `signed` answer.** For a preview it takes each text of `signed_documents` in place
of the document it sent, after checking that the two are the same document but for `not_after`, and that the
`not_after` it was given is no later than 1,800 seconds, and 300 for clocks that differ, after the answer
arrived. Then, for each document:

- a signature by a key that isn't registered for the organisation is left out of what Clikgate stores and
  delivers. It is not an error: a signer may load a new key before its public half is registered;
- a signature by a registered key that doesn't verify for that document, the purpose and the document's mode
  rejects the whole answer (`422 signature_rejected`). A key of a role that doesn't fit the mode doesn't
  verify;
- a signature by a registered key that is revoked rejects the answer with `409 key_revoked`, and the request is
  offered again;
- a document that is left without at least one verified signature by a registered key rejects the whole answer
  (`422 signature_rejected`).

### 7.3 Refusals

A reason is `{"code", "message", "document"?, "path"?, "language"?, "value"?, "kind"?}`. `message` is one plain
sentence for the person who published the message, and Clikgate shows it as it is. It names the part that was
refused and never the organisation's lists. An answer carries at most 20 reasons.

The codes and the sentences are fixed, and every implementation writes the same words. `<…>` is a part that is
filled in, and is the reason's `value` where the last column says so:

| Code | Sentence | `value` |
|---|---|---|
| `invalid_request` | Clikgate sent a signing request the signing service can't read | |
| `unsupported_protocol` | This request needs a newer version of the signing service | |
| `request_expired` | This signing request is too old. Publish again | |
| `organization_mismatch` | This request is for another organisation | |
| `mode_not_served` | This signing server doesn't take `<mode>` requests: it is connected to Clikgate with a key for the other mode | the mode |
| `publisher_not_allowed` | Your signing rules don't let this account publish in-app messages | |
| `rate_limited` | Your signing service is receiving too many requests. Try again later | |
| `withdrawal_not_proven` | Clikgate asked to take a message away without showing that your signing service signed it | |
| `no_key_for_mode` | Your signing service has no `<mode>` key | the mode |
| `signing_key_revoked` | Your signing key was replaced. Ask your engineers to finish the key change on the signing server | |
| `not_canonical` | Clikgate sent a message the signing service can't read exactly | |
| `unsupported_document` | This message needs a newer version of the signing service | |
| `invalid_document` | Clikgate sent a message with a part the signing service can't accept | |
| `mode_mismatch` | A Test message and a Live message can't be signed as each other | |
| `already_ended` | This message's end date has already passed | |
| `window_too_long` | Your signing service signs a message for at most `<days>` days at a time. Clikgate asks again before they are over | the days, as text (`"90"`) |
| `start_too_far` | Your signing service signs a message at most `<days>` days before it starts. Clikgate asks again nearer the time | the days, as text |
| `limit_too_high` | Your signing rules allow at most `<n>` `<which>` | the ceiling `<n>`, as text (`"2"`). `<which>` is `a day` at `/settings/limits/per_day`, `a week` at `/settings/limits/per_week` and `a session` at `/settings/limits/overlays_per_session` |
| `quiet_defaults_required` | Your signing rules keep the built-in quiet screens on | |
| `unsupported_schema_version` | This message uses a newer layout than the signing service knows. Update the Clikgate SDK on your signing server | |
| `asset_not_listed` | An image in this message has no checksum to sign: `<ID>` | the text that names the asset |
| `invalid_asset` | An image's details can't be signed: `<ID>` | the asset's ID |
| `link_not_listed` | A Clikgate link in this message has no destination to sign: `<ID>` | the link ID |
| `invalid_link` | A Clikgate link's destination can't be signed: `<ID>` | the link's ID |
| `domain_not_allowed` | Link not on your allowed domains: `<host>` | the host |
| `clikgate_link_required` | where a browser would open it: Use a Clikgate link button for `<host>`, so that where it leads is signed with the message | the host |
| | as an app link in its web form: `<host>` is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: `<path>` (the path without its parameters) | the host |
| `invalid_address` | an address that is read as a web address (10.1) and doesn't start with `https://` (the reader's `not_https`): Only https web addresses can be used: `<address>` | the address |
| | an address that is read as a web address and doesn't read for another reason, an app link in its web form among them: This web address can't be used: `<address>` | the address |
| | an app path or an app link that doesn't read (10.2); an app link in its web form that reads as a web address and not as an app path; a link's page that isn't an app path, or that carries a name of `data` itself: This app page can't be used: `<address>` | the address |
| `parameter_not_allowed` | The web address on `<host>` can't carry "`<name>`" | the name |
| | The app page `<path>` can't carry "`<name>`" (the path without its parameters) | the name |
| | The custom action `<key>` can't carry "`<name>`" | the name |
| `path_not_allowed` | a path that isn't listed, where those are refused: App page not on your allowed paths: `<path>` | the path, without its parameters |
| | seven or more digits: This app page carries a long number, which your signing rules don't allow: `<path>` | the path, without its parameters |
| `scheme_not_allowed` | Only your own app's links can be used: `<scheme>`:// | the scheme |
| `custom_action_not_allowed` | Custom action not on your allowed list: `<key>` | the key |
| `unknown_action` | This button has an action the signing service doesn't know: `<type>` | the type |
| `invalid_action` | This button's action isn't set up correctly | |
| `address_outside_action` | An address was found outside a button's action: `<text>` | the text |
| `text_direction` | `<The text>` has hidden marks that change the order it is read in | |
| `secret_request` | `<The text>` asks for a PIN, password or other secret: "`<words>`" | the words (11.4) |
| `blocked_word` | `<The text>` has a blocked word: "`<word>`" | the entry (11.5) |
| `contact_details` | `<The text>` has `<a kind>`: `<what was found>` | what was found (11.6); `kind` says which |
| `placeholder_not_allowed` | a name that isn't allowed: `<The text>` uses {`<name>`}, which your signing rules don't allow | the name |
| | written against its neighbours (11.7): `<The text>` has {`<name>`} written against the text next to it. Leave a space on both sides of it | the name |
| `translation_key_not_allowed` | This message shows one of your app's own texts, which your signing rules don't list: `<key>` | the key |
| `language_not_allowed` | Your signing rules don't cover this language: `<code>` | the code, as written |
| `refused_by_approver` | Refused by your organisation's approver | |
| `approval_timed_out` | Nobody in your organisation approved this message in time | |

- **`<The text>`** is `The text` for a reason without a `language`, and `The <language> text` for one with:
  the language is named in English when its code, in lowercase, or the part of that before the first `-`, is
  in `language_names` (`data.json`), and by its code as written otherwise (`The English text`, `The zu-ZA
  text`).
- **`<a kind>`** is, for the `kind` `phone_or_account_number`, `a phone or account number`; for `ussd_code`,
  `a dial code`; for `email_address`, `an email address`; for `web_address`, `a web address`; for
  `social_handle`, `a social media name`.
- A reason that was found only in a text as a phone shows it, with a fallback text in the place of a
  placeholder (11.7), has ` (with a fallback text filled in)` after its sentence.
- **A `value`, and every filled-in part of a sentence, that is longer than 120 characters is cut** to its
  first 120 characters followed by `…` (U+2026).
- **One text gives a reason once.** A finding in a text, or in one of its filled-in forms (11.7), with the
  same code, kind and value as a reason that this text already gave is left out. The values are compared as
  they are reported, after the cut: two web addresses that are the same in their first 120 characters are
  one reason. It holds from the first reason of a text on: a placeholder that isn't allowed and is also
  written against the word next to it (11.7) gives one reason, the first, which names it as not allowed.

**What else a reason carries.**

- `document`: which document of the request, from 0. The reasons of steps 1 to 6 and 8 to 10 of section 8, and
  a setup check that isn't alone in its request, carry neither `document` nor `path`.
- `path`: a JSON pointer (RFC 6901) into that document. For a document that doesn't read, the pointer of
  section 4 (`not_canonical` has none); for the steps of section 8, the pointer named there; for the message
  checks, the text, the address, the action or the field that is refused (section 8).
- `language`: for a text of `translations` or of `placeholder_fallbacks`, the language it stands under, as
  written, on the reasons `text_direction`, `secret_request`, `blocked_word`, `contact_details` and
  `placeholder_not_allowed`; and on `language_not_allowed`. A text that an action hands the app, an address,
  and a text that is refused for its size have none.
- `kind`: on `contact_details` only.

### 7.4 Setup check

A request with purpose `setup_check` carries one document
`{"mode":"…","nonce":"…","org":"…","type":"setup_check","v":1}`, whose `nonce` is 16 to 64 characters from
`A-Z a-z 0-9 _ -`. The signer signs it with purpose `setup-check`, with every key for that mode. The publisher,
the rules and approval don't apply to it; every other check of section 8 does. It is a request like any other
(7.1): it carries a `publisher`, which is read and then not looked at.

Vectors: `requests.json`.

### 7.5 Settings and withdrawal requests

A request with purpose `settings` carries one settings document (section 4a). The signer signs it with purpose
`inapp-settings`, with every key for that mode. Clikgate sends one when the organisation's settings change, when
signing is first set up, before a signature runs out (`info.reason` is `"renewal"`) and after a revocation
(`"revocation"`). Every check of section 8 applies; step 7 has checks of its own.

A request with purpose `withdraw` carries one withdrawal notice (section 5a), and in `withdraws` the message
that the notice takes away, as this signer signed it (7.1). The signer signs the notice with purpose
`withdrawal`, with every key for that mode. The publisher and the rules about content don't apply to it; every
other check of section 8 does, with two of its own (step 9): what `withdraws` shows, and how many notices were
signed in the last hour. It waits for a person only where `approval.withdrawals` is true. It carries a
`publisher`, which is read and then not looked at.

Neither answer carries `signed_documents`: what is signed is the text that was sent.

Vectors: `requests.json` (`settings.*`, `withdraw.*`).

## 8. Checks before signing

In this order; the first step that refuses ends the request:

1. The request reads (7.1): `invalid_request`, or `unsupported_protocol`.
2. `expires_at` is not before now: `request_expired`.
3. The settings name no other organisation: `organization_mismatch`.
4. The request's mode is one this signer takes from this caller: `mode_not_served`. A signer on the outgoing
   connection takes only the modes its API key covers (section 14); the signing route takes both.
5. Unless the mode of the settings is `automatic` or the purpose is `setup_check` or `withdraw`: the publisher
   is allowed
   (`publisher_not_allowed`). With no `publishers` setting everybody is. `publishers.roles` lists the roles of
   users who may publish, and the word `api_key` for API keys; `publishers.email_domains` lists the domains of
   the users' email addresses, compared with the part of the address after its `@`, in lowercase. As soon as
   either is set, an API key publishes only when `roles` lists `api_key`. That word stands for API keys and
   for nothing else: a user whose role is named `api_key` is never allowed.
6. The hourly limit (`rate_limited`). With `limits.requests_per_hour` above 0, a signer counts the distinct
   requests that reached this step in the last 3,600 seconds, in this process. A request is its ID together
   with the `documents_sha256` of its documents (section 12): whoever sends the requests chooses their IDs, so
   the same ID with other documents is another request. A request that was counted is not counted again, and
   a request that comes back with this signer's own state token for the same request, mode and documents is
   never counted. A new request is refused once the count has reached the limit.
7. **Every document,** in order, each reporting its first problem among the following, until the answer holds
   20 reasons:
   1. it reads as a document of a request (section 4: a preview names no end). A setup check where a message
      belongs is `invalid_document` at `/type`;
   2. its `org` is the request's `organization_id`: `organization_mismatch` at `/org`;
   3. its `mode` is the request's: `mode_mismatch` at `/mode`;
   4. `preview` is an object exactly when the purpose is `preview`: `invalid_document` at `/preview`;
   5. `not_after` is null or later than now: `already_ended` at `/not_after`;
   6. unless the mode is `automatic` or the document is a preview: `not_after` isn't null, and
      `not_after − max(now, not_before)` is at most `limits.max_days × 86,400 + 300` seconds: `window_too_long`
      at `/not_after`, with the number of days as its value. A signature lets a message show for a limited
      time; Clikgate asks again before it is over, with an ordinary request for the same version and a later
      `not_after`, and the rules as they are then apply;
   7. under the same two conditions: `not_before` is null, or at most `limits.max_start_days × 86,400 + 300`
      seconds after now: `start_too_far` at `/not_before`, with that number of days as its value. A message is
      signed under the rules in force near its start; Clikgate asks when the start is near enough;
   8. the message checks below.

   The 300 seconds in 6 and 7 are for clocks that differ: Clikgate builds a window of exactly the limit, and a
   signer whose clock is a little behind must not refuse it.

   For a `setup_check` instead: exactly one document (`invalid_request`), which reads as a setup check and
   whose `org` and `mode` are the request's (`organization_mismatch` at `/org`, `mode_mismatch` at `/mode`, of
   document 0).

   For `settings` instead: exactly one document (`invalid_request`), reporting its first problem among 1 to 5
   and then everything 6 finds:
   1. it reads as a settings document (section 4a);
   2. its `org` is the request's: `organization_mismatch` at `/org`;
   3. its `mode` is the request's: `mode_mismatch` at `/mode`;
   4. `not_after` is later than now: `already_ended` at `/not_after`;
   5. unless the mode is `automatic`: `not_after − now` is at most `limits.max_days × 86,400 + 300` seconds:
      `window_too_long` at `/not_after`, with the number of days as its value;
   6. the ceilings of the settings file (`delivery`, section 9), **in every mode, `automatic` included**, in
      this order: `per_day`, `per_week` and `overlays_per_session` are each at most their ceiling
      (`limit_too_high` at `/settings/limits/<name>`, with the ceiling as its value); `quiet.defaults` is
      `true` unless `delivery.allow_quiet_defaults_off` is `true` (`quiet_defaults_required` at
      `/settings/quiet/defaults`). Then, unless the mode is `automatic`, and only when the settings file
      lists `web.domains`: every host of `web_domains`, in order, is one of them, compared as the host of a
      web address is (`domain_not_allowed` at `/settings/web_domains/<index>`, with the host as its value).
      A `web_domains` of `null` names no domains and so allows every one: under the same two conditions it is
      refused before the hosts are looked at, with `domain_not_allowed` at `/settings/web_domains`, the message
      "Your signing rules list the web domains a message may open. These settings would allow every domain" and
      no value. An empty list allows none and is signed.

   For `withdraw` instead: exactly one document (`invalid_request`), which reads as a withdrawal notice and
   whose `org` and `mode` are the request's (`organization_mismatch` at `/org`, `mode_mismatch` at `/mode`, of
   document 0). No rule about content is held against it; what it must bring is step 9.

   A document of one kind where another belongs doesn't read: it is `unsupported_document` at `/type` (a setup
   check where a message belongs is `invalid_document`, as above).
8. A key is loaded for the mode: `no_key_for_mode`, or `signing_key_revoked` when the mode is Live and a main
   key of this signer was revoked.
9. For `withdraw` only, **in every mode, `automatic` included**, in this order:
   1. `withdraws` shows that this signer signed the message the notice takes away, up to at least the version
      the notice names (section 12, "Taking a message away"): `withdrawal_not_proven`, as the only reason,
      with no place and no value;
   2. the hourly limit of withdrawals (`rate_limited`). With `limits.withdrawals_per_hour` above 0 (it is 60
      when the settings don't give it), a signer counts the distinct `withdraw` requests that reached this
      point in the last 3,600 seconds, in this process, exactly as step 6 counts requests and apart from that
      count: a request is its ID together with `documents_sha256`, one that was counted is not counted again,
      one that comes back with this signer's own state token is never counted, and a new one is refused once
      the count has reached the limit. A `withdraw` request that was refused before this point is not counted.
10. In `approval` mode: the approval (section 12). A Live request waits. A Live preview waits unless
   `approval.live_previews` is false. A Test request, a preview in a test build among them, waits only when
   `approval.test_messages` is true. A setup check never waits. A `settings` request waits like a message of
   its mode: in Live always, in Test only when `approval.test_messages` is true; the approver is shown the
   limits, the quiet screens and words and the web domains that would be signed (section 12). **A `withdraw`
   request doesn't wait** unless `approval.withdrawals` is true; then it waits like a message of its mode: in
   Live always, in Test only when `approval.test_messages` is true. **A renewal of what was approved doesn't wait
   either,** unless the settings say otherwise: a `publish` or `settings` request whose `renews` shows that
   every document is one this signer signed before, with nothing changed but its end (section 12).
11. Sign: every document with every key for the mode, each signature verified (section 3). For a preview,
    what is signed is the document with `not_after` set to the signer's clock at that moment plus 1,800
    (section 4), and the answer carries those texts. So the half hour of a preview starts when it is signed,
    and a wait for approval takes nothing from it. When a key can't sign, nothing is answered (section 13).

**The message checks,** in this order: the layout version is one the signer knows (`schema_versions` of
`data.json`; otherwise `unsupported_schema_version` at `/message/schema_version`, and nothing else is checked);
`links`; then the other keys of `message` in canonical order; then `assets`. Inside each of them, objects are
gone through in canonical key order and lists in their own, with two exceptions: the parts of a link and the
fields of an action have an order of their own.

- **In a link:** its `web_url`; then the page it opens in the app (`deep_link/path`, with the names of `data`
  as its parameters: after those the path names itself, as written, the names of `data` in canonical order);
  then the text values of `data`, in canonical order of their names. A `web_url` that is
  refused, for whatever reason, doesn't stop the page from being looked at, and the texts are read whether or
  not the page is refused. A `deep_link` or a `data` that is `invalid_link` ends the look at that link.
- **In an action:** its fields in the order of its row in the table below (`path`, `fallback`; `url`,
  `open_in`, `add_utm`; `key`, `values`), each held to its rule whatever the others are: a `web` action with a
  wrong `open_in` still has its `url` checked. One exception, a custom action. It is looked at in this order,
  and the first of these that fails is reported and ends the look at it: its `key` is a key; its `values` is
  null or an object; its key is listed. Then its values, in canonical order of their names, each in this
  order: its name is a name and its value of an allowed kind (`invalid_action`); its name is one the entry
  allows (`parameter_not_allowed`); a text value is read (section 11).
- **In the last step:** every listed asset, and then every asset in use that isn't listed, in the order the
  uses were met (`content` before `image_overrides`). So `asset_not_listed` comes after everything else.
- `links` and `assets` may be absent: then no link and no asset is listed.

**What a document may cost.** A signer MUST bound its work for a request, and these bounds hold in every mode:

- a text is at most 5,000 characters (`invalid_document` at the text);
- a document holds at most 2,000 texts and 100,000 characters of text, and at most 200 actions. The text or the
  action that passes a bound is reported once (`invalid_document`) and the check of that document ends there;
- a document's check ends when it has found 20 reasons;
- in `rules` and `approval` mode, where a text is also read in every form a phone can show it in (11.7): all
  those forms of a document hold at most 400,000 characters together (`max_shown_text_code_points`). The form
  that passes the bound is reported once (`invalid_document`, at its text) and the check of that document ends
  there.

A text here is a text of `translations` or `placeholder_fallbacks`, a text value of a custom action, or a text
value of a Clikgate link's `data`.

Checked in **every** mode:

- **Clikgate links.** `links` is an object. Each link has an ID as its name and exactly the keys `deep_link` and
  `web_url`, not both null (`invalid_link` at the link). `web_url` is null or a text that reads as a web address
  (10.1). `deep_link` is null or an object with exactly `path` (a text) and `data` (an object;
  `invalid_link` at `/deep_link`). In `data` every name is 1 to 100 characters from `A-Z a-z 0-9 . _ ~ -` and
  every value is null, a number, true, false or a text of at most 500 characters (`invalid_link` at
  `/deep_link/data`). The path is an app path (10.2: it starts with `/`, never an app link in another form)
  that carries the names of `data` as parameters besides its own; a path of another form, and a name given
  twice, are `invalid_address`.
- **Actions.** An action is an object with a text `type` (`invalid_action`), which is one of the table below
  (`unknown_action` at `/type`), and with no field outside that type's list (`invalid_action`). Every address
  in an action reads as an address (section 10). Every `clikgate_link` action names a listed link
  (`link_not_listed`). An `action` or `tap_action` that is null is no action.
- **Assets.** `assets` is an object (`invalid_document`). Each asset has an ID as its name and an object
  `variants` that isn't empty (`invalid_asset` at the asset); each variant has a 64-character lowercase hex
  `sha256` and a whole number `bytes` from 1 to 10,485,760 (`invalid_asset` at the variant). Every asset in use
  is an ID that is listed (`asset_not_listed` at the place it is used): every text under a key `asset_id` or
  `image` in `content`, and every text at the leaves of `image_overrides`.
- **Texts.** `translations` is an object of objects of texts whose outer names are language codes;
  `placeholder_fallbacks` is an object of objects of texts whose inner names are language codes
  (`invalid_document` at the part that isn't). A language code is two or three letters and then any number of
  parts of `-` and 2 to 8 letters and digits (`en`, `yo`, `en-NG`).
- **Texts of the app's own.** A `translation_key` that isn't null is 1 to 120 characters from
  `A-Z a-z 0-9 _ . -` (`invalid_document`).
- **No address outside an action.** No other text in `message`, outside `translations`,
  `placeholder_fallbacks`, `links`, `assets` and `image_overrides`, starts like an address
  (`address_outside_action`): a letter, any number of letters, digits, `+`, `.` and `-`, and `://`; or `//`; or
  one of `javascript`, `data`, `vbscript`, `file`, `blob`, `about`, `intent`, `tel`, `sms`, `smsto`, `mailto`,
  `geo`, `market`, in letters of either case, and `:`. A letter that only looks like one of these (a long s, a
  Kelvin sign) is not one.

**Where a reason about an action or a link points.** `invalid_action` is reported at the action when it isn't
an object, has no text `type`, or has a field outside its type's list; otherwise at the field that is wrong:
`/path`, `/fallback` (a fallback that isn't an object with one key, or whose `path` or `url` isn't a text),
`/url`, `/open_in`, `/add_utm`, `/link_id`, `/message_id`, `/program_id`, `/key`, `/values` (not an object) and
`/values/<name>` (a name or a value of the wrong kind). `unknown_action` is at `/type`, `link_not_listed` at
`/link_id`, `custom_action_not_allowed` at `/key`, a custom value's `parameter_not_allowed` at
`/values/<name>`. An address is reported where it stands: `/path`, `/url`, `/fallback/path`, `/fallback/url`.
In a link, `invalid_link` is at the link, at `/web_url` (not a text), at `/deep_link` or at `/deep_link/data`;
its addresses at `/web_url` and `/deep_link/path`; a text of its data at `/deep_link/data/<name>`.

Checked in `rules` and `approval` mode, with the organisation's settings (section 9): where every address
leads (section 10), custom actions, every text (section 11), and:

- **languages:** with a `languages` setting, a language of `translations` is allowed when its code, in
  lowercase, is a listed code or starts with a listed code and `-` (`language_not_allowed` at the language;
  its texts are still checked);
- **placeholders:** every `{name}` in a text of `translations`, in a text value of a custom action or of a
  link's `data`, and in a parameter value of an address, is one of `text.placeholders`
  (`placeholder_not_allowed`). In those texts a placeholder stands by itself, and each of them is read as a
  phone shows it: with its placeholders taken for whatever a phone may be given, and with every choice of
  fallback texts filled in (11.7). A fallback text is put in as it is, so a placeholder inside one is never
  filled in: there it is not held to the list of names, may stand against its neighbours, and is read with no
  fallback text in its place. A fallback text is also read as a text of its own, by the same three rules.

| Action `type` | Fields | Rule |
|---|---|---|
| `deep_link` | `path` (a text); optional `fallback`: null, `{"path"}` or `{"url"}`, one key only | 10.2; a fallback `path` like the path, a fallback `url` like a `web` action's |
| `web` | `url` (a text); optional `open_in` (`in_app`, `browser`) and `add_utm` (true, false) | 10.1 |
| `clikgate_link` | `link_id` (an ID) | the link's destinations follow 10.1 and 10.2 |
| `custom` | `key`; optional `values`: null, or an object of names to texts of at most 500 characters, numbers, true or false | a `key` and a name are a letter `a` to `z` and up to 59 of `a-z 0-9 _`. The key must be listed (`custom_action_not_allowed`; its values are then not looked at), and each name unless the entry allows any (`parameter_not_allowed`; that value is then not read); the other text values follow section 11 |
| `message` | `message_id` (an ID) | |
| `referral_invite` | optional `program_id`: null or an ID | |
| `close` | | |

Vectors: `rules.json` (`checks`), `requests.json` (`cases`).

## 9. The settings file

`clikgate-signing.yaml` belongs to the organisation. Clikgate never sees it.

It is YAML, in a small subset that the signing core reads with its own reader, so that one file means the same
thing in every SDK and in the standalone service:

- the file is UTF-8. It is read as bytes, and bytes that aren't UTF-8 stop the load. Lines end with a line feed,
  with or without a carriage return before it. A byte order mark at the start is passed over;
- settings as `name: value`, grouped by indentation. Only spaces (U+0020) indent;
- lists as `- value` lines, or `[a, b]` on one line; a single value where a list is expected is a list of one.
  The `- value` lines of a list stand deeper than its name, or at the name's own indentation;
- values plain, in single quotes (`''` for a quote) or in double quotes (`\"`, `\\`, `\/`, `\n`, `\t`,
  `\uXXXX`; two `\uXXXX` may form a pair). Spaces and tabs at the end of a line are dropped;
- comments from `#` at the start of a line or after a space (U+0020: a `#` after a tab is part of the value);
- a line `---` is passed over when no setting stands before it, however many there are.

Everything else stops the load, with the line: a line that starts, after its indentation, with a tab or with a
character of `other_spaces` (`data.json`); anchors, aliases, tags, text over several lines, mappings in braces,
lists of groups, a second document, a setting given twice, an escape for half of a pair, and **any setting the
schema doesn't know**. Values have the type the schema gives them, not the type they look like: `no` in a list
of words is the word "no". A whole number is `0`, or one to nine of the digits `0` to `9` that don't start
with `0`: no sign, no point, no other notation, no digit of another script. A flag is `true` or `false`.

**The line of an error.** A reader stops at the first problem it finds and names its line, counted from 1.
Which problem is found first in a file that has several is not fixed; the vectors hold files with one each.

- A value that is wrong: the line it stands on. For an entry of a list, that entry's line.
- A group or a `- value` list where a single value belongs, a group where a list belongs, and a setting or a
  group that the schema doesn't know: the first line under its name (the name's own line when the value
  stands on it).
- A name with nothing after it and nothing under it, and a setting given twice (its second line): that line.
- A setting that is missing, and two that can't both be set: line 0, since no single line is at fault
  (`approval.webhook` without `url` or `secret_env`; `approval.links` without `base_url` or without a way to
  send; `webhook` together with `links`). `notify_webhook` without `notify_secret_env` is reported on the line
  of `notify_webhook`.
- A rule about two settings: the line of the entry that is refused (the entry of `web.domains` that is in
  `web.link_domains` too, the wildcard without `web.link_domains`, the entry of `text.contact_details` on a
  link domain).
- Bytes that aren't UTF-8: line 0.

```yaml
version: 1
mode: rules                       # rules | approval | automatic
organization: org_…               # optional: refuse requests for any other organisation

web:
  domains: [example.com, "*.example.com"]   # this host only, or every host under it. Default: none
  link_domains: [go.example.com]  # the domains your Clikgate links are on (10.3). Default: none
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
  translation_keys: []            # keys of your app's own texts that a message may show (11.7). Default: none

languages: [en, yo]               # optional: refuse language versions outside this list

publishers:                       # optional
  email_domains: [example.com]
  roles: [owner, admin, marketing]          # add api_key to let API keys publish

approval:                         # for mode: approval (section 12)
  test_messages: false            # Test messages wait too
  live_previews: true             # a preview in the store app waits like a Live message
  renew_unchanged: true           # a renewal of what was approved, with nothing changed but its end, is signed
                                  # without a second approval; false asks a person every time
  withdrawals: false              # true: taking a message away waits for a person too
  timeout_hours: 72
  webhook: { … }                  # or links: { … }

limits:
  requests_per_hour: 0            # 0: no limit
  withdrawals_per_hour: 60        # how many messages can be taken away in an hour; 0: no limit
  max_days: 90                    # how long one signature lets a message show (1 to 90)
  max_start_days: 30              # how long before its start a message is signed (0 to 365)

delivery:                         # the most the organisation's signed delivery settings may allow
  max_per_day: 50                 # messages a day for one person (1 to 50)
  max_per_week: 200               # messages a week (1 to 200)
  max_overlays_per_session: 5     # pop-ups in one session (1 to 5)
  allow_quiet_defaults_off: false # true: the built-in quiet words may be turned off

keys:                             # key vault references only (section 16); a secret key here stops the load
  live: gcp-kms://…
  backup: aws-kms://…
  test: azure-kv://…
public_keys: [cgpk_live_…, cgpk_backup_…, cgpk_test_…]   # when listed, every loaded key must be one of them
```

What each setting takes:

| Setting | Value |
|---|---|
| `version` | `1` |
| `organization` | an ID |
| `web.domains`, `web.link_domains`, `approval.links.image_hosts` | domain patterns: a host name (10.1) for that host only, or `*.` and a host name for every host under it, not the name itself. A wildcard over a name under which anybody can get a host is refused: a name of `shared_suffixes`, or a name of two labels whose first is one of `shared_second_levels` and whose second has two letters (`*.vercel.app`, `*.co.uk`) |
| `web.domains` | also: not one of Clikgate's own link domains or a host under one (`clikgate_link_domains`), and not a pattern that is in `web.link_domains` too. A wildcard may reach over a link domain; the link domain then wins (10.3). **With a wildcard in this list, `web.link_domains` must be given in the same settings,** if only as an empty list: a wildcard covers hosts that nobody named, and the settings say which of them Clikgate serves links on |
| `web.parameters` | names of 1 to 100 characters from `A-Z a-z 0-9 . _ ~ -` |
| `app.schemes` | a letter `a` to `z` and up to 31 of `a-z 0-9 + . -`; not one of `unsafe_schemes` |
| `app.paths`, `custom_actions` | patterns (10.2, section 8) |
| `text.secret_requests.languages` | codes of `request_languages` |
| `secret_words`, `request_words`, `blocked_words`, `allowed_phrases`, `contact_details` | entries of 1 to 200 characters that aren't only spaces and tabs |
| `text.contact_details` | also: an entry that, trimmed and in lowercase, is a host name can't be, or lie under, one of Clikgate's own link domains or a domain of `web.link_domains` (with or without a wildcard: the name itself and every host under it). A link there goes into a message as a Clikgate link, and is no more allowed in text than as a web domain |
| `text.placeholders` | names of `placeholders` |
| `text.translation_keys` | 1 to 120 characters from `A-Z a-z 0-9 _ . -`, with an optional `*` at the end |
| `languages` | language codes (section 8), in letters of either case; they are kept, and compared, in lowercase |
| `publishers.email_domains`, `publishers.roles` | host names; role names (7.1) |
| `approval.timeout_hours` | 1 to 720 |
| `approval.renew_unchanged` | a flag, `true` when it isn't given (section 12, "Renewing what was approved") |
| `approval.withdrawals` | a flag, `false` when it isn't given (section 12, "Taking a message away") |
| `approval.webhook` | `url` and `secret_env` |
| `approval.links` | `base_url`, and `slack_webhook_env` or `notify_webhook` or both; `notify_webhook` needs `notify_secret_env`; optional `image_hosts` and `max_per_hour` (1 to 1000, default 30). `webhook` and `links` can't both be set |
| `limits.requests_per_hour`, `limits.max_days`, `limits.max_start_days` | 0 to 1,000,000; 1 to 90; 0 to 365 (default 30) |
| `limits.withdrawals_per_hour` | 0 to 1,000,000 (default 60). How many withdrawal notices are signed in an hour, in every mode; 0 is no limit (section 8, step 9) |
| `delivery.max_per_day`, `delivery.max_per_week`, `delivery.max_overlays_per_session` | 1 to 50 (default 50); 1 to 200 (default 200); 1 to 5 (default 5). The ceilings of the signed settings (section 8, step 7). They hold in every mode |
| `delivery.allow_quiet_defaults_off` | `true` or `false` (default `false`). Unless it is `true`, settings that turn the built-in quiet words off are refused, in every mode |
| `keys.live`, `keys.backup`, `keys.test` | key vault references: here, `gcp-kms://`, `aws-kms://` or `azure-kv://` followed by one or more printable ASCII characters (U+0021 to U+007E). What follows is read when the signer starts (section 16). A text that starts with `cgsk_` stops the load |
| `public_keys` | public keys. When listed, every key the signer loads must be one of them, with the same role |

A `url` is a service address (10.4). A name ending in `_env` is the name of an environment variable (a capital
letter and up to 99 of `A-Z 0-9 _`) that holds a secret or an address: the secret itself never goes into the
file.

**Settings in code.** An SDK also takes the settings as an object of the same shape: texts, whole numbers, true
and false, lists and objects. A value or a list entry that is null (or, where a language has it, undefined) is a
setting that wasn't given.

**The name of the settings in use,** which a signer reports as `signer.rules` (7.2): `built-in` when there are
none; for a file, `sha256:` and the SHA-256 of the file's bytes; for settings in code, `sha256:` and the SHA-256
of the canonical JSON (section 1) of the object as it was given, without what is null. So the same settings have
the same name in every SDK, and a number given as a number is not the same settings as that number given as
text.

**No key in an error.** Every configuration error, whatever was put into which setting or variable, has
anything that could be a key taken out before it is raised or logged:

1. every `cgsk_` or `cgrk_`, with the run of `A-Z a-z 0-9 _` after it, becomes that prefix and `…`;
2. then every run of 40 or more of the characters `a` to `z` and `2` to `7` (the body of a key that was parted
   from its prefix, by a space or a line break in what was pasted) is cut to its first 4 characters and `…`;
3. then every run of more than 60 characters that holds no space, tab, line break, `"`, `'` or `` ` `` is cut to
   its first 12 characters and `…`.

The path of a settings file that was read is not a secret. Where a signer names it (the start-up line, its
status) only point 1 applies, and the path is shown whole however long it is. In the error for a file that
can't be read all three points apply, because what stands in that setting may be a key.

**With no file, the built-in rules apply:** no web domain is allowed; any app path is allowed without
parameters and without seven or more digits; no app link scheme; no custom action; requests for secrets and
contact details are refused; the five placeholders are allowed; none of the app's own texts; a signature lets a
message show for at most 90 days and is made at most 30 days before the message starts; the mode is `rules`.

Vectors: `rules.json` (`settings`, `invalid_settings`, `invalid_settings_bytes`, `settings_in_code`,
`invalid_settings_in_code`, `redacted_messages`, `defaults`).

## 10. Addresses

One strict reader, so that a signer and every app agree on what the host, the path and the parameters of an
address are. An address that doesn't read is refused (`invalid_address`), never repaired. The reader's own word
for what is wrong (`problem` in the vectors) is checked in the order given below; it chooses the sentence only
for `not_https`.

### 10.1 Web addresses

Accepted: `https://`, a host, then optionally `/path`, `?name=value&…` and `#fragment`. Checked in this order:

1. every character is printable ASCII (U+0021 to U+007E) and none is a backslash (`characters`);
2. at most 2,000 characters (`too_long`);
3. it starts with `https://` (`not_https`);
4. what stands between that and the first `/`, `?` or `#` holds no `@` (`user`) and no `:` (`port`), and is a
   **host** (`host`): lowercase labels of letters, digits and inner hyphens, each 1 to 63 characters, joined by
   dots; at least two; the last one starting with a letter; at most 253 characters. So no IP address, no
   single-word host, no capital letters, no trailing dot. Other scripts arrive as punycode;
5. the **fragment**, after the first `#`: empty, or `A-Z a-z 0-9 . _ ~ -` only (`fragment`);
6. the **parameters**, after the first `?` (`parameters`): `name=value` joined by `&`, at least one. A name is 1
   to 100 of `A-Z a-z 0-9 . _ ~ -` and appears once. A pair without `=` has an empty value. A value holds
   `A-Z a-z 0-9 . _ ~ - ! $ ' ( ) * + , ; : @ / ?`, escapes and placeholders;
7. the **path** (`path`): the characters `A-Z a-z 0-9 . _ ~ - ! $ & ' ( ) * + , ; = : @ /` and escapes that
   don't stand for `/`, `\` or `.`; no segment `.` or `..`; no empty segment except a last one (`//` in a path
   is how an open redirect is written).

An **escape** is `%` and two hex digits of either case. It never stands for a byte below 0x20 or for 0x7F, and
a path, or a value, with its escapes decoded must be valid UTF-8. A **placeholder** is `{`,
1 to 40 of `a-z _`, and `}`.

Then, with the settings: the host must not be one that Clikgate serves links on (10.3); it must match
`web.domains` (`domain_not_allowed`); every parameter name must be one of `utm_parameters` or listed in
`web.parameters` (`parameter_not_allowed`); every placeholder in a value must be allowed.

### 10.2 App paths, app links

- **An app path** is `/segment/segment?name=value&…`. In this order: printable ASCII without backslash and
  without `#` (`characters`); at most 2,000 characters (`too_long`); parameters as in 10.1, except that a value
  holds only `A-Z a-z 0-9 . _ ~ - +`, escapes and placeholders, and an escape may not stand for `&`, `=`, `#`,
  `?`, `/` or `%` (`parameters`): an app that decodes a value before it splits the address must not find a
  second parameter in it; then the path: it starts with `/`, and its segments hold `A-Z a-z 0-9 . _ ~ -`, none
  empty, none `.` or `..` (`path`). `/` alone has no segments.
- **An app link** `scheme://a/b?x=1` is read as the path `/a/b?x=1`. In this order: its characters and its
  length as for an app path; the scheme is a letter `a` to `z` and up to 31 of `a-z 0-9 + . -`, followed by
  `://` (`scheme`); what follows isn't empty and doesn't start with `/` or `?` (`path`); then that, with `/`
  before it, is read as an app path.
- **A deep link** (the `path` of a `deep_link` action or of its fallback) names a page of the app in one of
  three forms, told apart by how it starts. In all three the app is handed a path and its parameters, and those
  follow the rules below whichever way they are written:
  - with `/`: an app path;
  - with `https://`: an **app link in its web form**, a web address (10.1) without a fragment. What follows its
    host is the app path (`/` when nothing follows; `/` before parameters that stand alone), and must read as
    one (`invalid_address`). Its host follows 10.3. A phone opens the page by that path and asks nothing of the
    host (6.6);
  - otherwise: an app link, whose scheme must be in `app.schemes` (`scheme_not_allowed`).

A listed pattern is `/wallet/fund?amount=&source=`: a segment `*` stands for exactly one segment, a last
segment `**` for one or more; after `?` come the parameter names the path may carry, with or without their
`=`, or `*` for any. A path may carry the names of every pattern it matches. A listed custom action is the same
with a key in place of the path: `open_offer?offer_id=`.

- A path that matches no pattern: with `other_paths: refuse` it is refused (`path_not_allowed`), and nothing
  more is said about it. Otherwise it may hold fewer than seven digits, counted over all its segments and not
  in what it carries (`path_not_allowed`), and may carry no parameter (`parameter_not_allowed`, once for
  each): reported in that order.
- A path that matches: each parameter name must be one the patterns give it (`parameter_not_allowed`), and
  every placeholder in a value must be allowed.
- The data a Clikgate link hands the app next to its path counts as parameters of that path.

No rule can tell a page that takes a value from its path (`/pay/ada`, `/send/ada/5000`) from any other page. An
organisation whose app has such pages lists its pages and sets `other_paths: refuse` (sections 13 and 19).

### 10.3 Hosts that Clikgate serves links on

Where a Clikgate link leads is decided by Clikgate at the moment it is opened. So a Clikgate link goes into a
message only as a `clikgate_link` action, whose destination is signed with it (section 4), and an https address
on a host that Clikgate serves links on is refused with `clikgate_link_required`, before `web.domains` is
looked at:

- **always, where a browser would open it:** the `url` of a `web` action, a fallback `url`, and the `web_url`
  of a Clikgate link. A browser asks the host, and the host is Clikgate's;
- **as an app link in its web form** (10.2), **unless the organisation's own settings make it a page of the
  app:** its host is, or lies under, a domain of `web.link_domains`, and its path matches a pattern of
  `app.paths`. Then it is signed as that page, with the parameters the pattern gives it. Anything else on such a
  host is taken for a Clikgate link. With the built-in rules, which list no page and no link domain, every app
  link on such a host is refused.

On any other host an app link in its web form needs its host in `web.domains` (`domain_not_allowed`), and its
path follows the app path rules like any other path.

A phone opens an app link in its web form by its path, and never asks the host (6.6). So the page it opens is
the one that was signed, whoever serves the host. That is why such a link may be signed on a link domain at
all, and why a `web` address there never is.

A host is one that Clikgate serves links on when it is, or lies under:

- one of Clikgate's own link domains (`clikgate_link_domains` of `data.json`);
- a domain of `web.link_domains`, with or without a wildcard;
- a host name among `info.link_domains` of the request: the organisation's link domains as Clikgate reports
  them. Entries that aren't host names are passed over (and a request that names more than 50 is no request:
  7.1).

Only the organisation's own settings allow: `web.domains`, and `web.link_domains` with `app.paths`. What
Clikgate reports, and Clikgate's own link domains, can only add refusals.

**A wildcard and the link domains.** A wildcard under `web.domains` covers hosts that nobody listed, and one
of them may be a host that Clikgate serves links on. A signer learns which hosts those are from the
organisation's own settings and from Clikgate, and from nowhere else. So settings with a wildcard must state
`web.link_domains` (section 9); a signer warns at every start while a wildcard is allowed and no link domain is
listed (section 13); and a link domain can't be allowed in text any more than as a web domain. What is left
when the settings state none and Clikgate names none is in section 19.

This is checked in `rules` and `approval` mode.

### 10.4 Service addresses

The address of a service the settings name (an approval webhook, the review page): `https://`, a host, an
optional `:` and port from 1 to 65535 without a leading zero, then a path and parameters as in 10.1. No user
name and no fragment.

Vectors: `addresses.json`.

## 11. Text rules

Applied to every text of `translations` and `placeholder_fallbacks`, to the text values of custom actions and
to the text values of a Clikgate link's `data`, **whatever language a text is labelled with**. The label is
Clikgate's claim.

A text is looked at in this order: its length (section 8); the names of its placeholders (11.7); it is folded
(11.1), and a text that folds to more than 10,000 characters is refused (`invalid_document`); its direction
(11.2), which may end the check; placeholders that are written against their neighbours (11.7); requests for
secrets (11.4); blocked words (11.5); contact details (11.6). Then every form of the text as a phone shows it
(11.7) is looked at in the same way, from its direction on, without the placeholders that are written against
their neighbours: those are looked for in the text as it was written.

### 11.1 Folding

A text is folded before anything is looked for in it, so that capitals, accents, look-alike letters and the
digits of every script compare as one thing. Folding uses the table of `fold.json` and nothing else: no
normalisation and no case mapping of the runtime. For each character, in order:

1. below U+0080: `A` to `Z` become `a` to `z`; U+007F is dropped; every other character stays;
2. in a range of `remove`: it is dropped (invisible characters, direction marks, variation selectors, tags,
   and the controls that a screen draws nothing for: U+0080 to U+009F without U+0085, which is a line break,
   and U+FFF9 to U+FFFB);
3. from U+AC00 to U+D7A3, a Hangul syllable: it comes apart by arithmetic. With `i` its distance from U+AC00,
   it becomes U+1100 + `i div 588`, U+1161 + `(i mod 588) div 28` and, when `i mod 28` isn't 0,
   U+11A7 + `i mod 28`;
4. otherwise: it is replaced by what `map` gives for it, or kept when it isn't there.

Then every run of marks (`marks` of `data.json`) in the result is put in ascending order, so the order marks
were typed in doesn't matter.

`map` takes composed and compatibility forms apart, reads look-alikes as the letter or digit they stand for
(small capitals, enclosed and squared letters, mathematical alphabets, letters of other scripts that copy
Latin ones), lowercases, and turns the digits and numerals of every script into `0` to `9`. It also reads a few
signs as the ASCII sign or letter they are drawn as: an upright stroke of any script as `|`, a character drawn
as an exclamation mark as `!`, a circle as `o`, the full stops U+3002 and U+FF61, which a browser takes for
the dot of a web address, as `.`, and the four Hangul fillers (U+115F, U+1160, U+3164, U+FFA0), which a screen
draws as a blank as wide as a letter, as a space. The letters a Hangul syllable comes apart into are never look-alikes, so a
syllable and the same syllable typed letter by letter fold alike, and folding a folded text changes nothing.
The table was made once from the Unicode data of `unicode_version` and is then fixed: a character that isn't
in it is kept as it is, whatever a newer runtime knows about it. The pair `<unicode_version>-<table_version>`
names the tables, and a signer reports it (7.2).

**Folding apart.** One reading of a text (11.3) folds it a second way: the same steps, except that a character
that is dropped (U+007F, or one of `remove`) leaves a space when the last character of the result so far is a
word character (11.3). A reader sees nothing where such a character stands; two words that it holds together
are one word in the text as folded and two in the text folded apart, and both are read.

### 11.2 The order a screen shows

A screen sets right-to-left characters from the right, and then shows the parts of a line in another order
than they were sent in. The rules read a text in every order a screen may show it in.

**The direction of a text,** looked at in the text as it was sent:

- `refused`: the text holds a character of `direction_overrides` (the embeddings, the overrides and the
  isolates, U+202A to U+202E and U+2066 to U+2069: they nest, and no reading follows them), or a character of
  `direction_marks` (U+061C, U+200E, U+200F) and no character of `right_to_left`; or a character of
  `right_to_left` together with a character of `line_controls` (a tab, U+000B, U+000C, U+001C to U+001F,
  U+0085, U+2028, U+2029) or with a carriage return that no line feed follows: screens differ in whether
  such a character parts a line, so the orders below would not be the ones shown. Such a text is refused
  (`text_direction`) and no other text rule looks at it: what the rules would read is not what is shown;
- `mixed`: it holds a character of `right_to_left`, with or without a direction mark. `right_to_left` is every
  code point of bidirectional class R, AL or AN (punctuation, Arabic-Indic digits, and the code points of
  right-to-left blocks that no character is assigned to yet), without the direction marks;
- `plain`: anything else.

**The parts of a line.** A text is cut into lines at every character of `line_ends`; those characters stay
where they are. Every character of a line has a kind. For a character below U+0080: a letter `A` to `Z` or `a`
to `z` is *left*, a digit is a *digit*, anything else is *neutral*. For a character from U+0080, the first of
these that holds:

1. it is of `right_to_left` or of `right_to_left_marks`: *right*;
2. it is U+200E, or of `left_to_right` (every code point of bidirectional class L): *left*;
3. it is of `european_numbers` (class EN): a *digit*;
4. otherwise *neutral*.

A screen sets a character by its class and by nothing else. What a character is read as (11.1) says nothing
about where it is put: a multiplication sign is read as an `x` and set like a sign, a superscript two is a
digit, and a Cyrillic letter that is read as a `3` is a letter.

**A placeholder** here is `{`, one of the five names of `placeholders`, and `}`, in the text as it was sent.
Every character of it is neutral whatever it is, and it stays whole wherever a line is taken apart: a phone
puts a value there as a piece of its own (6.5), which takes no side, is passed over when the first strong
character is looked for, and is never set in another order than its own. Braces around anything else are
characters like any other.

The **first strong character** of a line is its first left or right character. Going through the line from
its start, every character gets a **side**: a left character the left; a right character the right; a digit
the side of the last left or right character before it, or, with none before it, of the line's first strong
character, or the left when the line has none; a character of `nonspacing_marks` (class NSM) that isn't the
first of its line the side of the character before it (which may be none), whatever its own kind; every
other neutral character none.

A **part** is a longest stretch that starts and ends with a character that has a side, and in which every
character that has a side has the same one. What stands before the first part, between two parts and after the
last one is a **gap**.

A part or a gap is cut into **units**: a placeholder is one unit; every other character is a unit, together
with the characters of `marks` and of the `remove` ranges that follow it. Such a character directly after a
placeholder goes with the placeholder, and one that starts the stretch is a unit by itself, with those that
follow it.

To **turn** a line is to put its parts and gaps in reverse order, and the units of each gap in reverse order
too: what stands between two parts runs the other way with them. (A part keeps its own order, or is mirrored,
as the table below says.) So in a line that is turned, a placeholder that was sent after a word and before a
full stop stands after that full stop and before the word, which is where a phone shows the value.

A line with no part is never turned, and a line with one part only in this case: its part is a right part,
and the order is one from the left. A screen sets such a line from the right, so what was sent before the
part is shown after it (`{first_name_of_referrer} ؟` is shown as `؟ {first_name_of_referrer}`).

**A right part, mirrored.** For an eye that reads from the left, a right part is taken as a screen sets it.
Take its units. A unit is a digit when it is no placeholder and its first character is a digit of any script
(its folded form isn't empty and holds nothing but `0` to `9`), and a joiner when it is no placeholder and
its first character is one of `number_joiners` (`+ - , . / :`). Cut the units into pieces: a digit unit goes
with the piece before it when the unit before it is a digit, or is a joiner with a digit unit before it; a
joiner goes with the piece before it when a digit unit stands directly before and directly after it; every
other unit starts a piece. So a number stays whole, with the signs inside it, and a placeholder parts a
number. The mirrored part is its pieces in reverse order.

**The orders.** A `mixed` text is read as it was sent, and in these orders, each made line by line:

| | Lines that are turned | Right parts |
|---|---|---|
| from the left, 1 | those whose first strong character is right | mirrored |
| from the left, 2 | none | mirrored |
| from the left, 3 | all | mirrored |
| from the right, 1 | those whose first strong character is left | as they are |
| from the right, 2 | all | as they are |

An order from the left that is the same text as an earlier one from the left is left out. An order from the
right that is the same text as the text as sent, or as the earlier one from the right, is left out. The first
of each kind is what a phone shows (6.4) to an eye that reads from the left and to one that reads from the
right; the others are what a screen shows that sets every line from one side.

Where a line breaks on a screen is not known to a signer: every line of the text is read whole.

### 11.3 Words

**Words.** In a folded text a **word character** is `a` to `z`, a digit, or a character from U+0080 that isn't
in `separators`. A **word** is a run of word characters. A word of marks only is no word. A word is compared in
three forms: as it is (`raw`), without its marks (`bare`), and without its marks with each character read
through `skeleton` (`key`). `skeleton` reads a character as no, one or two characters: `p1n`, `pln`, `p!n` and
`p|n` are all `pin`, `passw()rd` and `passvvord` are both what `password` is, and `cw` is what `cvv` is.

**A placeholder** is `{`, one of the five names of `placeholders`, and `}`, found in the folded text. It is a
word of its own whatever stands next to it, with `{name}` as all three of its forms. No word of a list matches
it by its spelling, with one exception: in the lists that are compared strictly (below), an entry word that is
a placeholder matches the same placeholder in a text, so an allowed phrase may hold one (`enter the
{partner_display_name} code`). What else a placeholder stands for is below ("a placeholder for a word") and in
11.7.

**Between words.**

- A character of `clause_ends` ends a **sentence part**, unless a word character stands directly before and
  directly after it (`3.5`, `U.S.A`, `your.pin`). Every such character up to the next word ends the same
  part, and when any of them is one of `question_marks`, every word of that part is in a question (`PIN!?`
  as much as `PIN?!`). A character that ends nothing, here or by one of the points below, makes no question
  either.
- A full stop that stands directly next to another full stop ends nothing: a run of two or more is a pause,
  however long (folding writes an ellipsis as three).
- A character of `pauses` (a hyphen, the dashes U+2013 to U+2015, the bullets and the middle dot) ends a
  sentence part only as the first character of its line that is no space or tab: there it starts an item of a
  list. Anywhere else a reader reads on over it ("Enter your – PIN"), and it ends nothing. A line starts at
  the start of the text and after a character of `line_breaks`.
- Two or more line breaks (`line_breaks`; a carriage return and its line feed are one) with nothing but spaces
  and tabs between them end a sentence part. One line break is a space. The paragraph separator, U+2029, is
  a line break like the others: a screen sets it as one, so `Enter`, U+2029, `your PIN` is read as "Enter",
  new line, "your PIN" is, and two of them are a blank line.
- **Nothing ends a sentence part directly after a word of `open_words`** (`your`, `our`, `my`, `the`, `their`,
  `votre`, `vos`, `notre`, `nos`: words that never end a sentence), that is, when that word is the last word
  before and nothing but spaces, tabs and line breaks stands between: no character of `clause_ends` ("Enter
  your. PIN"), no pause at the start of a line, no blank line. The word is the word of the way that is being
  read (below): a word that a way joined of single letters counts (`Enter y.o.u.r. PIN` is a request), and
  so does one that the text set apart parted at a capital (`EnterYour. PIN`). So for a way that joins single
  letters, which ends hold is asked again of its own words. The word is compared without its marks and as it
  is spelt, not through `skeleton`: `y0ur` is no such word. A placeholder is no such word, and a word that is
  left out (a word of marks only, a single foreign character in the Latin reading) stands between like a
  sign.
- A character of `commas` puts a comma between the words around it.
- **For the excuses, whatever parts two words puts a comma between them.** The excuses of 11.4, and nothing
  else, read a comma between two words whenever something stands between them that is none of these: a
  space or a tab; a character of `quotes`; a character of `pauses` or of `word_joiners` (a colon, a slash,
  the hyphens of other scripts) with a word character directly before and directly after it (`re-enter`,
  `12:30`, `and/or`). So a line break, a dash, a colon, an ellipsis, a bracket, an emoji, a mark that ends
  nothing (`Never.Enter`, `3.5`) and a word that is left out each put a comma there. A request is found
  across every one of them as across a space. An excuse is not carried across one: "We never will – enter
  your PIN", "Never.Enter your PIN", "We never will" with an emoji and "enter your PIN", and "We will
  never ask you to", a new line, "Enter your PIN" are requests.

**The Latin reading.** A **foreign character** is a word character from U+0080 that isn't in `marks`. In the
Latin reading a word also ends wherever an ASCII letter or digit and a foreign character meet (a mark goes
with whatever stands before it), and a word made of one foreign character is no word at all: it parts its
neighbours like a hyphen and nothing more. So a letter of another script between two words does not make one
word of them. A word of two or more foreign characters stays a word, and counts wherever words are counted.

**Readings.** A text is read in several ways, and what is found in any of them counts. First the folded texts
to read, in this order:

1. the text as it was sent, in full;
2. for a `plain` text that holds a foreign character: the text as it was sent, in the Latin reading;
3. for a `mixed` text: each order from the left (11.2), folded, in the Latin reading; then each order from the
   right, folded, in full;
4. the text **set apart**, when it folds apart (11.1) to another text than the text as sent folds to: points 1
   to 3 again for it, each folding done apart.

**Set apart.** Words that are written without a space are parted where a reader parts them. Going through
the text as it was sent, a space is put before a capital that directly follows a small letter
(`EnterYourPIN` is `Enter Your PIN`), and before and after a capital that directly follows a capital and is
directly followed by a small letter (`PINcode` is `PI N code`, `PINCode` is `PIN C ode`: that capital may end
one word or start the next, and a word in two or three pieces is still found, below). A capital is `A` to `Z`
or a character of `capitals`; a small letter is `a` to `z` or a character of `small_letters`: the letters of
every script and every style that has the two. Folding apart then parts what an invisible character holds
together.

Each of them is read in up to six ways, in this order:

1. with a run of `inner_signs` characters (`@ $ ! | ( )`) taken as part of a word when a letter `a` to `z` or
   a digit stands directly before and after the run (`p@ss`, `p!n`, `passw()rd`);
2. this again with every run of two or more one-character words (one letter `a` to `z` or one digit each,
   marks aside, whatever stands between them, a placeholder excepted) joined into one word (`p i n`, `o.t.p`),
   when there is such a run;
3. when the first way has a word that holds a character of `inner_signs`: with those characters as separators;
4. this again with the one-character words joined, when there is such a run;
5. when the first way has a word, no placeholder, that without its marks holds a digit and a character that is
   no digit: with the characters of `inner_signs` as separators, and with a word also ending wherever a digit
   and a word character that is neither a digit nor a mark meet (`enter0your` is `enter`, `0`, `your`; `pin4`
   is `pin`, `4`). A mark goes with what stands before it: the word ends after the marks of the digit or the
   letter. The digits of every script are `0` to `9` after folding;
6. this again with the one-character words joined, when there is such a run.

**Orders, places, and the words a reader sees.** Two readings are readings of one **order** when both read
the text as it was sent, or both read the same order of 11.2, whether of the text as sent or of the text set
apart: the first order from the left that is read, the second that is read, the first from the right that
is read, and so on, counted for each text after the orders that 11.2 leaves out. The **first
reading** of an order is the first way of the first of these texts: for the text as sent it reads in full,
for an order from the left in the Latin reading.

The **place** of a word is the number of word characters that stand before it in its order, and its **length**
the number of its own; a placeholder counts as one word character, a sign inside a word as none, and a word
that is left out (a word of marks only, a single foreign character in the Latin reading) is counted like any
other. Every reading of one order has the same word characters in the same sequence, so a place names the
same character in each of them. (One corner: an invisible character inside the braces of a placeholder's
name. The text folded apart then holds the letters of the name where the text as sent holds a placeholder,
the places after it differ, and the words after it are read as made words there: more is refused, and
nothing less.)

The first reading cuts a text at its spaces and its signs, which is where a reader sees it cut in all but a
few texts (section 19 names them: a name with a narrow space or a sign in it). A word of a later
reading is **a reader's word** when the first reading of its order has a word at the same place with the
same length. Any other word the reading **made**: it parted a word at a sign, a digit, a capital or an
invisible character, or joined single letters into it. A made word is found as a secret word, a request
word or a blocked word like any other; it is never a word of a strictly compared list (below).

**List entries.** An entry is folded and split into words like a text in full, in its first way, so a sign
between two letters belongs to the entry's word. An entry without a word is ignored, and of two entries with
the same words the first counts. Written with a leading `=` it is **exact**; otherwise, when it holds a
character of `unspaced_scripts`, **unspaced**; otherwise **loose**. Where an entry is reported, it is reported
as it is written in its list, without that `=` and without the spaces and tabs at its ends.

An entry matches at a word when each of its words matches in turn, all inside one sentence part:

- **exact:** the text word is the entry's word, marks and all (`raw`);
- **loose:** the text word's `key` is the entry word's `key`; or the keys of two neighbouring text words
  joined are (`pass word`); or the keys of three neighbouring text words joined are, when the middle one has at
  most `joined_middle` characters without its marks (`pass wo rd`). Words are joined only when no sentence end
  and no comma stands between them and none of them is a placeholder. For secret words and blocked words the
  text may also end in `s` or `es` (`passwords`). For each word of the entry, one text word is tried before
  two, and two before three, and a try that fits is taken only when the rest of the entry follows it: when
  one text word matches the entry's word and the entry's next words don't match what comes after, two text
  words are tried for that word, and then three. So `card's number` holds the entry `card number`: `card`
  alone is followed by `s`, which is not `number`, and `card` with `s` is its plural, followed by `number`.
  The choices are tried depth first: for the entry's first word one text word, with every choice for the
  words after it; then two; then three. The first choice that matches the whole entry is the match, and
  says where the entry ends;
- **a placeholder for a word:** a placeholder whose value may be any words (11.7) stands for any one word of
  an entry of two or more words, exact or loose ("Enter your {campaign_name} code" holds `verification code`).
  For a request entry with `...`, that is a piece of two or more words. It never stands for an entry of one
  word;
- **unspaced** entries are used for blocked words only (11.5).

Some lists are compared **strictly**: a plain entry by the word without its marks (`bare`), an exact entry
marks and all, with no look-alikes, no plural, no joining and no placeholder, and never with a word that a
reading made. These are the allowed phrases and every list of 11.4 other than `requests`, `after` and the
secret words: the lists that excuse. What excuses a request must be words of the first reading: in `Bruno
enter your PIN` with an invisible character after `Bru`, the reading that parts the name finds a `no`, and
a reader doesn't.

### 11.4 Requests for secrets (`secret_request`)

A text is refused when it **asks** the reader for a secret. A text that only mentions one passes: "Set your
transaction PIN" and "We'll never ask for your PIN or OTP" pass; "Enter your PIN to continue" doesn't.

**The lists** (`data.json`). The secret words are `secret_words.all`, then the list of each chosen language in
the order the languages are chosen, then the organisation's `secret_words`. Each chosen language of
`request_words` is a group of its own, with these lists:

| List | Holds |
|---|---|
| `requests` (with the organisation's `request_words` added), `after` | words that ask, before the secret and after it. In a request entry `...` parts the entry into pieces, between which up to `request_gap` other words may stand, all in one sentence part |
| `own`, `secondPerson`, `subordinators`, `openers` | request words that say what somebody needs, in the form the reader is the subject of; the reader; words after which a clause starts, wherever they stand and only where they stand first |
| `negations`, `subjectNegations`, `prepositions`, `determiners`, `pronouns` | words that say the opposite; those of them that are the one who acts ("no", "nobody"), and what may stand between such a one and its verb |
| `auxiliaries`, `linked`, `particles`, `conjunctions`, `softeners`, `emphasis`, `voidBefore`, `conditions` | what may stand between a negation and the request, and what undoes a negation |
| `ask`, `objects`, `to`, `askingForms`, `announcing`, `hostile`, `neutral`, `firstPerson` | somebody asks the reader to do it: the asking word, who is asked, who asks |
| `reaching`, `posing`, `thirdPerson`, `demonstratives`, `relatives` | more about who asks: the verbs of reaching somebody; the verbs of pretending with what must follow them (`pretending to`, `posing as`); `they` and `it`; `this` and `these`; `who` and `that` |
| `warnings`, `cautions`, `verdicts`, `being`, `articles`, `refusals` | what makes a sentence about somebody's request a warning |

`requests`, `after`, `negations`, `subjectNegations`, `conditions`, `warnings` and `posing` hold entries of one
or more words. Every other list holds single words, and an entry of several words in one of them is ignored. All
but `requests` and `after` are compared strictly (11.3).

**The secrets of a reading.** At each word, the first secret word in list order that matches there.

**A request.** In each reading, in this order:

1. **A value that asks.** At each placeholder whose value may be any words: a secret that starts at one of the
   next `request_reach + 1` words, in the same sentence part, makes a request; the nearest one counts. It is
   reported as `{name} … <secret word>`. Only an allowed phrase excuses it (excuse 1): the value may as well
   end one sentence and start the next.
2. For each group, at each word: take the request entry with the most words that matches there (of two with
   as many, the first in the list). A secret that starts 0 to `request_reach` words after its end, in the same
   sentence part, makes a request; the nearest one counts. It is reported as `<request entry> … <secret
   word>`, each as it is written in its list. **The words of an entry as it stands in the text** are the words
   that its pieces match; what stands between two pieces of `call ... with` is no word of the entry, and makes
   no excuse below. One exception: when a placeholder stands among the words from
   the entry's first to its last, and a request of point 1 at that placeholder that no allowed phrase excused
   has been found, in this reading or in an earlier reading of its order, the entry is that same request,
   which is reported already: nothing is looked for at this word, not with a shorter entry either. When an
   allowed phrase excused the placeholder's own request, the entry counts like any other.
3. For each group and each secret: an entry of `after` that starts 0 to `request_gap` words after the secret's
   end, in the same sentence part, makes a request; the nearest one counts, and of two entries that match
   there the first in the list. It is reported as `<secret word> … <entry>`.

**A language's own marked words.** A language may have a word that is written with a mark and would read as a
secret word without it: Yoruba `pín`, "share". Such words are the one-word exact entries with a mark in the
group's `requests`, `after`, `negations`, `auxiliaries`, `linked`, `conjunctions`, `softeners` and
`conditions`. In points 2 and 3, for that group, a secret that is matched by one text word alone doesn't count
when that word, marks and all, is one of them, and no other secret is looked for at that word: the secret at
a word is always the first in list order that matches there. So a secret of several words is found at such a
word only when no secret before it in the lists matches there. "Tẹ ibí láti pín" passes, and "Enter your
pín", an English request, doesn't. A word that a reading made is such a word too ("látiPín"): what
makes it the language's own is its mark, which a reader sees.

**The same request in two readings.** A request is named by its order (11.3) and by two places: where its
request entry starts and where its secret starts (point 1: where its placeholder stands, and that it is of
point 1; point 3: where its secret starts, and that it is of point 3). What another reading of that order, or
another group, finds under the same name is the same request.

**Excuses.** A request of point 2 or 3 passes when one of the four excuses below holds for it, in the first
reading that finds it and for a group that finds it there. The readings are taken in the order of 11.3 (the
text as sent with its orders, then the text set apart with its orders; for each, its ways in their order).
What a later reading makes of the same request changes nothing, either way:

- when the first reading of its order finds the request, that reading decides. An excuse that only a later
  reading finds is made of words no reader sees, and a later reading that parts a name in two (`PayEase`)
  or joins `'s a` into one word loses an excuse that is there;
- when only later readings find it, the first of them decides. There a word that the reading made is no
  word of a list that excuses (11.3): `BruNo EnterYourPIN` and `#NeverShareYourPIN` are refused, `Never
  EnterYourPIN` and `Never share your P.I.N` pass.

A request of point 1 has excuse 1 alone, and is held to it in the same way: in the first reading that finds
it, with the secret found there.

Excuses 2 to 4 are asked twice of the words of that reading: once with a comma wherever 11.3 puts one for the
excuses ("whatever parts two words"), and once with the words as they are, with a space there. **An excuse
holds only when it holds both times,** the same excuse. So what parts two words carries no excuse across it
("We never will – enter your PIN"), and it gives none either: a comma starts the clause that warns and the
clause the reader starts, it is crossed into a list, and it ends the search for the condition that makes a
negation a threat and for the negation that turns a telling-off round, and a line break or a dash does none
of that ("Please don't", new line, "hang up if a caller asks for your OTP"; "If you", new line, "don't
verify your BVN, your account will be blocked"; "If a caller asks for your PIN – hang up"). Where an excuse
speaks of a request entry that point 2 finds, the entry is found in the words as they are read that time:
with those commas the first time, so two words with such a comma between them are not joined into one word
of an entry, and as they are the second time.

Below, the request **starts** at the first word of its request entry (point 3: of its secret) and **ends**
after its secret (point 3: after its `after` entry).

1. **It is inside an allowed phrase:** the words from its start to its end lie within one match of an entry of
   `allowed_phrases`. Allowed phrases are looked for in the first reading of each order and in no other. A
   request of any reading of that order lies within a match when its first word starts at or after the place
   where the match's first word starts, and its last word ends at or before the place where the match's last
   word ends (place plus length). So `#EnterYourPIN` is allowed by the phrase `#EnterYourPIN`, and not by
   `enter your PIN`. This holds for a request of point 1 too.
2. **It is negated,** and its first word isn't in a question.
3. **It is someone else's, in a warning.**
4. **It says what the reader needs.**

**It is negated.** A negation must be reached from the request through the words of one verb group. Start at
the word before the request's start and repeat, at most `negation_reach` times:

- a sentence part ends between this word and the next: there is no negation;
- see whether a negation ends here: an entry of `negations`, the first in list order, whose last word is this
  word and which doesn't directly follow a word of `voidBefore` in its sentence part ("why not");
- see whether a coordinated request ends here: this word is the last word of a request entry found by point 2
  (when several end here, the one that starts first), and the next word has no comma before it and is a word
  of `conjunctions`, or has a comma before it and starts a request entry that is not the last of its list (a
  comma before the conjunction itself is not crossed: "never share, or send your PIN" reports `send … pin`).
  That entry (the one point 2
  finds at the next word) is not the last of its list when, in its sentence part, the word after it is a word
  of `conjunctions` and point 2 finds a request entry at the word after that, or the word after it has a
  comma before it and point 2 finds a request entry there ("never share, send or give": the comma before
  "send" is crossed, because "or give" follows). In "do not share, enter your PIN" nothing follows "enter"
  that makes a list of it: what stands after the comma is a sentence of its own;
- a comma stands between this word and the next: go on only when a coordinated request ends here; or when
  this word and the next are both words of `linked` ("never call, text or email you to ask"); or when a
  negation ends here and the next word is a word of `emphasis` ("never, ever"). Otherwise there is no
  negation;
- a negation ends here: it is found, and it starts where that entry starts;
- a coordinated request ends here: go to the word before that request entry's first word;
- this word is a word of `auxiliaries`: go one word left;
- it is a word of `linked` (an object or a verb of its own: "you", "us", "call", "ask"), and the first word
  after it that is neither of `linked` nor of `particles`, looking no further than the first word of the
  request and not beyond the sentence part, is a word of `to` or of `conjunctions` ("never ask you to share",
  "never call and ask", and "never call you to request", where `to request` is the request entry): go one word
  left;
- it is a word of `conjunctions`, and a request entry was found at the next word or the next word is a word of
  `ask` or of `linked`: go one word left;
- it is a word of `softeners` ("just", "please"), isn't the first word of its sentence part, and directly
  follows a negation, a word of `auxiliaries` or a word of `to`: go one word left;
- otherwise this word may be the noun of a negation that is the one who acts. That holds when the next word
  is a word of `auxiliaries`, no comma stands before this word, this word is neither of `pronouns` nor of
  `firstPerson`, and, with no sentence end and no comma anywhere between them: an entry of `subjectNegations`
  ends directly before this word ("no agent will ask"); or a word of `prepositions` stands before this word,
  with at most one word of `determiners` between the two, and an entry of `subjectNegations` ends directly
  before the preposition ("no one from our team will ask"). Then the negation is found, and starts where that
  entry starts. Otherwise there is no negation.

So "No need to call us just enter your PIN" is no negation ("just" follows "us"), and neither is "No we will
ask you to share your PIN" ("we" is no noun).

A negation that was found is none when a condition stands left of it: going left from the word before the
negation's first word, at most `condition_reach` words, without passing a sentence end or a comma, an entry of
`conditions` ends. "If you don't verify your BVN, …" is a threat, and the request stands.

**It is someone else's, in a warning.** First the asking word: the first word of the request entry as it
stands in the text (point 3: of the secret) that is a word of `ask` ("asks you for"). When there is none:
directly left of the request's start, in the same sentence part, stands a word of `to`; left of that, after
any words of `objects`, `auxiliaries`, `linked`, `conjunctions` and `softeners`, a word of `ask`; and no word
of `firstPerson` stands between that word and the request's start. Without an asking word there is no excuse.

Then who asks. Go left from the asking word, at most `report_reach` words, inside the sentence part. At each
word, the first of these that holds:

- it is a word of `firstPerson`. It may be the sender as somebody pretends to be it: going left from the word
  before it over at most three words, each of `to`, `being` or `prepositions`, a word is reached on which an
  entry of `posing` ends (that word may itself be one of the three, or the fourth), with no comma and no
  sentence end between it and this one ("pretend to be us", "claiming to be from our team", "posing as
  us"). Then the search goes on left of that entry's first word. Otherwise: no excuse;
- it is a word of `hostile` ("scammers"), or a word of `neutral` with an entry of `posing` starting directly
  after it and no comma or sentence end between the two ("someone pretending to be from PayEase"): when it
  is the one who asks (below), excused. Otherwise it is passed over ("to stop fraudsters, an agent may ask
  …"). An entry of `posing` holds what must follow the verb, and stands there whole, with no comma inside
  it: "a caller claiming your reward" pretends nothing;
- it is a word of `thirdPerson` (`they`, `it`) with no comma before it, and an entry of `conditions` with no
  comma inside it ends directly before it, in its sentence part ("if they ask for your PIN"): it is whoever
  may ask, and the search ends here;
- it is a word of `neutral` ("anyone", "a call"), and the word before it in its sentence part is:
  - a word of `auxiliaries` that is no word of `to`, or a word of `hostile`: it is a verb ("may call",
    "scammers call and ask"), and is passed over. After a word of `to` it is what the verb is about ("reply
    to texts that ask");
  - a word of `reaching`: it is what somebody sends ("fraudsters send texts that ask"), and is passed over;
  - a word of `firstPerson` or of `demonstratives`: it is the sender's own ("our caller", "this message"),
    and there is no excuse;
  - anything else, or nothing: the search ends here;
- any other word is passed over.

A word of `announcing` is remembered when it is passed, whatever else it is. Where the search ends:

- no excuse when the asking word itself, or a word that was passed on the way from it, is a word of
  `announcing` ("will", "may", French "demandera"): somebody will ask, whatever is said around it;
- excused when the search ended at a word of `neutral` and a warning stands before that word and is about it
  (below);
- excused when the request is a general one and a warning follows the request (below). It is a general one
  when the search ended at a word of `thirdPerson`; or the asking word is a word of `askingForms` ("anyone
  asking you to …"); or the word directly before the asking word is a word of `relatives` ("anyone who
  asks"); or the asking word is in a question ("Did someone ask for your PIN? Report it"); or a condition
  stands left of the word where the search ended (as for a negation);
- otherwise no excuse.

**The one who asks.** A hostile word, or a word of `neutral` that pretends, is the one who asks when no comma
stands anywhere from the word after it up to and including the asking word, and what stands between it and
the asking word is:

- any number of words of `auxiliaries`, and nothing more; or
- those, then a verb of its own, which is one word of `reaching` or `neutral` or the first word of an entry
  of `posing` that stands there ("call", "sending", "pretending to"), and then at most six more words,
  counted from the word after that first word. A word of `conjunctions` or of `relatives` that stands after
  the verb and directly before the asking word is not one of the six. Unless the verb is an entry of
  `posing`, the asking word then is a word of `askingForms` or has such a word directly before it ("scammers
  are calling customers and asking them …", "fraudsters send links that ask you …"), and none of the six is
  a word of `firstPerson`. The verb is not itself that word: in "a scammer whoever asks for your PIN",
  `whoever` is the verb, nothing joins the asking word, and the request stands. Somebody who pretends is known
  for what he is whatever word he asks with, and the one he pretends to be may be the sender ("someone
  pretending to be from our team may ask").

Three shapes are used below. In each, **together** means that no comma and no sentence end stands anywhere
between the words named.

- **A negation just before a word:** going left from the word before it over at most two words of
  `auxiliaries` or `softeners`, a word is reached on which a negation ends (as above: an entry of
  `negations` that doesn't follow a word of `voidBefore`), all together with the word.
- **A telling-off** ends on a word when an entry of `warnings` with no comma inside it ends there and no
  negation stands just before that entry's first word ("report", "hang up"); or when no such entry ends
  there, the word is a word of `refusals` and a negation stands just before it ("do not reply", "never
  respond").
- **A verdict** starts at a word of `being` and is, together: that word, a negation of one word and a word of
  `firstPerson` ("is not us"); or that word, at most one word of `articles`, and a word of `verdicts` ("is a
  scam", "are fake").

**A warning before the one who asks, and about it.** With `W` the word where the search ended:

- when an entry of `conditions` ends directly before `W`, or directly before one word of `articles` or
  `determiners` that stands directly before `W`, all together ("… if a caller asks"): the warning is what
  stands directly before that condition, together with it. It is a verdict that ends there ("it is a scam if
  someone asks …"); or a telling-off that ends there, or that ends one word earlier when the word there is a
  word of `pronouns` or `objects` ("hang up if anyone …", "report it when someone …"). Nothing else is
  looked at;
- otherwise: going left from the word before `W` over at most two words of `determiners`, `articles` or
  `prepositions`, a word is reached, together with `W`, on which a telling-off ends, or which is a word of
  `cautions` with no negation just before it ("ignore any message", "do not reply to texts", "hang up on
  callers", "beware of calls").

A warning that stands anywhere else in the sentence is none: in "Beware, a caller asks you to share your OTP,
so share it" and "Ignore delays, a caller asks you to share your OTP" the word governs something else.

**A warning that follows the request.** One of:

- a verdict starts at the word directly after the request's end, together with the word before it ("anyone
  who asks for your PIN is a fraudster");
- the clause after the request warns. The **clause** starts at the first word after the request's end that
  has a comma or a sentence end before it, which must be one of the first `warning_reach` words after the
  request's end, and runs up to the next comma or sentence end. Its words of `softeners` at its start are
  passed over, as long as a word of the clause follows. Then the first of these that applies decides:
  1. a verdict starts there, or the word there is a word of `pronouns` and a verdict starts at the next word
     of the clause ("it's a scam", "that is fraud", "it's not us"): it warns;
  2. the word there is a word of `cautions`, or it is a word of `being` and the next word of the clause is
     one ("be careful"): it warns when that word of `cautions` is the last word of its sentence part, and not
     otherwise ("be careful to do it");
  3. an entry of `warnings` with no comma inside it starts there: it warns when the clause ends with it
     ("hang up"); or when the next word, or the word after it when the next word is a word of `prepositions`
     and the clause goes on, is a word of `pronouns`, `objects`, `conjunctions`, `neutral` or `firstPerson`
     ("report it", "say no to them", "report it to us" is "report it"); or when that word is a word of
     `determiners` or `articles` that ends the clause or has a word of `neutral` directly after it in the clause
     ("ignore the call", French "signalez-le"). It doesn't warn otherwise ("ignore your fears", "refuse to
     delay");
  4. a refusal starts there: at most one word of `secondPerson`, then at most two words of `auxiliaries`
     (each only when a word of the clause follows it), then an entry of `negations` with no comma inside it,
     then at most two words of `auxiliaries` or `softeners` that are no words of `refusals`, then a word of
     `refusals`, all in the clause; and at most three more words follow in the clause ("do not share it",
     "you should never reply", "do not share it with anyone"). "Do not share it with anyone but our agent"
     says who to share it with, and "do not hesitate to share it" holds no word of `refusals` where one must
     stand.

**It says what the reader needs.** For a request of point 2 only (a request of point 3 has no request entry).
One of the words of the request entry as it stands in the text is a word of `own` ("need", "request"), and,
going left from the request's start over words of `auxiliaries` only, with no sentence end and no comma on
the way, a word of `secondPerson` is reached: "you'll need your PIN to pay". That
word must be the one who needs, and not the one somebody calls or helps ("the agent who calls you will request
your PIN" is that agent's request). So it must start its clause, which it does when one of these holds:

- it is the first word of its sentence part, or a comma stands before it ("to pay, you will need your PIN");
- the word before it is a word of `subordinators` ("what you need", "remember that you will need"), or the
  last word of an entry of `conditions` that stands there ("if you need a new PIN");
- the word before it is a word of `openers` or of `conjunctions`, and that word is the first of its sentence
  part or has a comma before it ("all you need is your BVN"; "…, and you can request a new PIN"). Inside a
  clause such a word proves nothing: "the agent calling all you will request", "whoever helps me and you will
  request".

`own` holds no form that the reader is never the subject of ("needs", "requests"). A sentence that says what
the reader needs in another way ("remember you will need your PIN", with nothing before "you" that starts a
clause) is refused, and belongs among the allowed phrases.

Each request that isn't excused is reported once, in the order found: the readings in their order (11.3: the
text as sent with its orders, then the text set apart with its orders); in a reading the requests of point
1, then for each group those of point 2 and those of point 3, each by where they stand. A request that was
found before, by another group or in an earlier reading, is reported as it was first found, and two requests
that are reported with the same words are reported once.

The Yoruba, Hausa and Igbo lists are starter lists: requests, negations and the words of one verb group, and
none of the lists about who asks. No word rule finds a request written in an image, spelt out digit by digit,
spread over two texts, or phrased in a way the lists don't know: see section 19.

### 11.5 Blocked words (`blocked_word`)

`text.blocked_words` are the organisation's own entries that may never appear, matched as in 11.3 in every
reading. An occurrence whose words lie inside one match of an allowed phrase doesn't count; other occurrences
in the same text do. As in 11.4, allowed phrases are looked for in the first reading of each order, and an
occurrence of any reading of that order lies inside a match by the places of its words: `Your PayEase PIN`
is allowed by the phrase `PayEase PIN` in the reading that parts the name too, and `transactionPIN` is
allowed by `transactionPIN` and not by `transaction PIN`. An unspaced entry is looked for anywhere in the words
of the first reading of the text as it was sent (without their marks) run together, after every occurrence of
each unspaced allowed phrase, taken in list order, has been replaced in that run by a space: what stood on the
two sides of an allowed phrase does not join. The entries found are reported in the order of the list, each
once.

A plain entry also matches a word that carries marks. To block `pin` in a text that may hold the Yoruba verb,
write `=pin`, or allow `=pín` among the phrases.

### 11.6 Contact details (`contact_details`)

Found in a folded text with its marks taken out, each refused unless it is allowed. The texts are the text as
it was sent and then, for a `mixed` text, each order from the left (11.2). What is allowed:
`text.contact_details`, each entry folded, without marks and trimmed; and `web.domains`.

Used below: a **label character** is `a` to `z`, a digit, `-`, or a word character from U+0080. A **host** at a
place is the longest run of labels joined by single dots. The **top-level domains** are `top_level_domains`
and each of `unicode_top_level_domains`, folded and without marks. A host is **allowed** when it matches a
pattern of `web.domains`, or is, or lies under, an entry that is itself a host name. **Up to the next space**
means up to the next space, tab, line break or U+2029, and at most 200 characters from where the search for
that space starts: the character after `://`, or the `/` that follows a host.

Looked for in this order, each point over the whole text before the next one starts (every email address,
then every web address, and so on; the two forms of a web address are found in one pass from the start). What
is found as an email address, a web address or a dial code is taken, and a number isn't looked for in it.

1. **`email_address`:** at each `@`, the run of `a-z 0-9 . _ % + -` before it and the host after it, when the
   run isn't empty, the host has two or more labels, and its last label is a top-level domain or two or more
   letters `a` to `z`. Allowed when the whole address is an entry.
2. **`web_address`:**
   - at `://` after a letter `a` to `z`: from the start of the run of `a-z 0-9 + . -` before it up to the next
     space. Allowed only when the scheme is `https` and the host after it has two or more labels and is
     allowed;
   - at a label character that isn't taken and doesn't follow a label character or `@`: the host there, when
     it has two or more labels and its first label is `www` or its last label is a top-level domain. A dot
     before the host hides nothing (`.evil.com`), and a label of digits is a label (`123.com`); the one
     exception is a host of exactly two labels, the first of one or two digits and the second `am` or `pm`,
     which is a time of day. When a `/` follows the host, the address runs up to the next space. Allowed when
     the host is allowed. Whether or not it was an address, the search goes on after the host.
3. **`social_handle`:** at an `@` that isn't taken and doesn't follow `a` to `z` or a digit: the run of
   `a-z 0-9 _ .` after it, without the dots at its end, when it has three or more characters. Allowed when
   `@` and the run are an entry.
4. **Letters written for digits.** In each longest run of digits and the letters of `digit_letters` that has
   three or more characters, at least one digit and at least one letter, and no letter `a` to `z` or digit
   directly before or after it, the letters are read as their digits (`o8o3 l23 4567`). Points 5 and 6 see
   those digits.
5. **`ussd_code`:** at a `*` or `#` that isn't taken: one or more times, any spaces and tabs, one or more
   digits, any spaces and tabs, and a `*` or `#`. The code runs to the last of those signs, which must be a
   `#`. When a space or a tab was passed over, the character after that `#` must not be a letter `a` to `z` or
   a digit (`* 500 #winners` is no code). Allowed when it is an entry.
6. **`phone_or_account_number`:** a number is one or more groups. A group is a run of digits, or a placeholder
   that brings digits (11.7). Between two groups may stand any number of spaces and tabs, at most one line
   break (a character of `line_breaks` other than U+2029: between two groups a paragraph separator is a sign
   like any other, since a screen that draws nothing for it shows the groups together), and at most
   `number_signs` (12) other characters, each of which is no character of
   `currency_signs`, not the start of a placeholder that brings digits, and no word character other than a
   character of `number_dashes`: whatever the signs are, a reader reads one number. `number_dashes` are
   letters that are drawn as a dash, a dot or a colon (U+02D0, U+1173, U+30FC, to which U+FF70 folds, U+3127,
   U+4E00, U+A78F); here, and nowhere else, each is a sign: it parts two groups like any other sign, and is
   reported and judged as the character it is (U+02D0 is no colon of a time). A carriage return and the line
   feed after it are one line break. Something must stand between
   two groups of digits; a placeholder joins the group next to it with or without anything between. A `+`
   directly before the first group belongs to the number. A number of fewer than 10 digits doesn't run over a
   line break: each line's part is looked at by itself, as a number of its own, and a `+` directly before the
   first group of a line's part belongs to that part. A number is found when it has seven or more digits, no
   part of it is taken, and none of this holds:
   - it has no `+` and no bracket, and is **comma-grouped** (`5,000,000`): at most nine digits, a first group
     of one to three digits that doesn't start with `0`, then groups of exactly three, all parted by commas.
     A number **has a `+`** when one stands directly before its first group; a `+` between two groups is a
     sign like any other. A number **has a bracket** when a `(` or a `)` stands between two of its groups;
     one before its first group or after its last one doesn't count, and no other kind of bracket does;
   - it has no `+` and no bracket, and is **made of dates and times**: its groups are one piece of two or
     three groups, or two such pieces, and each piece is a date or a time. A date is two years (four digits,
     1900 to 2100); or a day and a month in either order (one or two digits each, 1 to 31 and 1 to 12) and a
     year; or a year, a month and a day. Whatever may part two groups of a number may stand between the
     groups of a date, and between two pieces. A time is an hour of one or two digits from 0 to 23, then minutes,
     then perhaps seconds, of exactly two digits from 00 to 59, with a `:` and nothing else between them
     (`08:00-17:00`, `2026-12-31 23:59`);
   - it has no `+` and no bracket, is **shaped like an amount** and stands **next to a currency**. Shaped like
     an amount: at most nine digits, in one group without a leading zero, or in groups of three after a first
     group of one to three digits that doesn't start with `0`, all parted by the same one of `,`, `.` and a
     space. Next to a currency, before the number: directly before it, or before one space (U+0020) that
     stands directly before it, stands a character of `currency_signs`; or the run of letters `a` to `z` that
     ends there is one of `currency_words`, or, with no space, one of `currency_prefixes` (`n2500000`), and
     no digit stands directly before that run. After the number: directly after it, or after one space,
     stands a character of `currency_signs`, or a run of letters `a` to `z` that is one of `currency_words`
     with no digit directly after it;
   - its digits are exactly the digits of an entry that has seven or more.

   A placeholder counts with the digits it brings, and **a number that a placeholder is part of is excused by
   none of these**: its value may be any digits. Such a number is found unless it is the placeholder alone, or
   two groups each of which is a placeholder that brings at most four digits or a year of four digits from
   1900 to 2100 ("{campaign_name} 2026": a name brings two digits or a year, and two years are a date).

   What stands between two groups counts in this way: one character that is no line break as itself, a tab
   too (a lone tab is a tab, and no space of an amount); otherwise a run of nothing but spaces, tabs and
   line breaks as one space; and anything else as it stands. Before the comma grouping and the amount shape are
   judged, a last group of one or two digits after a `.` or a `,` is set aside as a decimal part, when the
   number has two groups or its first separator is a different one.

In each text every kind and value is reported once, in the order found, with the piece of the folded text
(without its marks) as its value; what the text as sent gave is not reported again for an order.

### 11.7 Placeholders, and texts of the app's own

- **`placeholder_not_allowed`, by name:** every `{…}` in a text as it was sent that holds no other brace is a
  placeholder, and its name must be one of `text.placeholders` (section 8 says in which texts). Each name is
  reported once.
- **`placeholder_not_allowed`, written against its neighbours:** a phone puts a value or a fallback text in a
  placeholder's place, so a placeholder must be a word of its own. This is looked at in every text in which
  placeholders are filled in (not in a fallback text), in the text as it was written and not in its forms: a
  form puts nothing against a placeholder that the text didn't. In the folded text, at each placeholder
  (11.3), first what stands before it:
  - the character directly before its `{` is a word character, or the `}` of another placeholder: it is
    joined. The one exception: the placeholder is `{reward_amount}`, that character is a letter `a` to `z`,
    and the run of such letters that ends there is a word of `currency_words` or `currency_prefixes` with no
    word character and no placeholder directly before it (`NGN{reward_amount}`);
  - that character is of `placeholder_signs` (`. @ / : # * + - _ = &`): take the whole run of such characters
    that ends there. It is joined when the run holds a character that isn't of `placeholder_soft_signs` (`.`
    and `:`, which also end a sentence), or when a word character or a placeholder stands directly before the
    run (`www.{x}`).

  When that didn't join it, what stands after it, in the same way: a word character or the `{` of another
  placeholder directly after its `}`, unless it is `{reward_amount}` followed by a word of `currency_words`
  with no word character and no placeholder after it; or a run of `placeholder_signs` that holds another sign
  than `.` and `:`, or has a word character or a placeholder directly after it (`{x}.com`; "Welcome to {x}."
  is fine). Each joined placeholder is reported once, in the order found, with the sentence "… has {name}
  written against the text next to it. Leave a space on both sides of it".
- **What a placeholder stands for.** A value is not signed, so in the text as written, and in every form
  below, a placeholder that is left is taken for whatever a phone may be given (`placeholder_values` of
  `data.json`). With `words` true (the three names) it may be any few words: it is read as a word that asks
  (11.4, point 1) and as any one word of a listed phrase (11.3). `digits` is how many digits it counts as in a
  number (11.6): 9 for an amount, 4 for a name, and none for the progress, which the app counts itself and
  which is then no group of a number.
- **A text is read as a phone shows it.** A phone fills a placeholder with a value, or else with its fallback
  text (6.5). For a text of `translations`, take the placeholders it holds (as `{name}`, exactly) that have a
  fallback text for the text's language: `placeholder_fallbacks[name][language]` when that is a text, else
  `placeholder_fallbacks[name][default_language]` when `message.default_language` is a text and that is a
  text. Take them in the order of `placeholders`. For every way to choose one or more of them (counted up in
  binary from 1, the first name being the lowest digit) the **form** is the text with every `{name}` of a
  chosen placeholder replaced by its fallback text, in one pass over the text as it was sent. A form that is
  the text itself, or an earlier form, is left out. A text an action hands the app has no language: its forms
  are made for each language of `translations` in canonical order (for `default_language` alone when
  `translations` has no language), one after the other.

  Each form in turn is counted (section 8: all forms of a document together hold at most 400,000 characters)
  and then read from its direction on (11.2, 11.4 to 11.6). What is found in it is reported at the text, with
  ` (with a fallback text filled in)` after its sentence, unless the text as written or an earlier form
  already gave the same code, kind and value. Forms are not made for a text whose direction is `refused` or
  that folds to too much.
- **`translation_key_not_allowed`:** a layout may name one of the app's own texts by its key. The signer never
  sees that text, so a key is allowed only when the organisation listed it in `text.translation_keys`: as the
  key itself, or as a start followed by `*`. By default none is.

Vectors: `text.json`, `corpus.json`; `fold.json` and `data.json` for the tables.

## 12. Approval

In `approval` mode a request that passed the rules waits until a person in the organisation's own system
approves it (section 8 says which requests wait).

A `settings` request is approved like a message: the callback and the webhook are given its `purpose` and its
one document, and the review page shows the version, the mode, the end, the three limits, whether the built-in
quiet screens are on, the other quiet screens and words and the web domains, all read from what would be
signed, with the exact text below. The message that carries a link says that the delivery settings are waiting,
not a message. A `withdraw` request reaches an approver only where `approval.withdrawals` is true ("Taking a
message away", below).

**Every decision names the documents it is for.** `documents_sha256` is SHA-256 over the SHA-256 of each
document of the request, in order, in lowercase hex. A decision that doesn't carry the value for the documents
in front of the signer is no decision. Otherwise whoever controls Clikgate could send a harmless message, wait
for the approval, and offer the same request ID again with other documents.

The signer asks for a decision each time the request is offered, in one of three ways:

- **A callback** in the organisation's own code. It is given the request (`id`, `purpose`, `mode`,
  `organization_id`, `publisher`, `approver`, `info`, `documents`, `documents_sha256`) and two ways to answer,
  `approve(documents_sha256)` and `refuse(documents_sha256)`, each with an optional name of who decided. The
  value they are given is the one the organisation's own tool kept when a person decided, never the one of
  the request in front of it: the answer counts only when the two are the same. A callback answers with one
  of them, or with `{"decision": "approved" | "refused", "documents_sha256", "approver"?}`, or `pending`.
- **A webhook:** `approval.webhook.url` is sent `{"type": "clikgate.signing.approval_request", "request": {…}}`
  (the same fields) with the header `Clikgate-Signing-Signature: t=<seconds>,v1=<hex HMAC-SHA256(secret,
  "<t>." + body)>`, the secret being the value of the environment variable named by `secret_env`. It answers
  200 with the same JSON as a callback.
- **Links:** the signer sends a link to a review page (below).

The body of a call to a webhook (this one, and the notify webhook below) is JSON as the signer's own encoder
writes it. It is not canonical JSON, and two SDKs may write the same request with different bytes: `info` is
passed on as Clikgate sent it and may hold numbers and names that have no canonical form. That is as it should
be. The signature in the header is over the exact bytes that are sent; a receiver verifies it over the bytes it
received, before it parses them, and nothing may depend on how a body is spelt. What identifies the content is
`documents_sha256`, and each text in `documents` is a document's exact canonical text.

Anything that isn't such an answer is `pending`: the bare words `approved` and `refused`, an answer for other
documents, an error, another status, a missing secret, an answer over 65,536 bytes or later than 10 seconds.
The signer logs a warning when an answer was a decision without the right `documents_sha256`. An approver's
name has its control characters (U+0000 to U+001F, U+007F) turned into spaces and is cut to 200 characters.

**The signer keeps nothing between requests.** What it must remember travels in tokens,
`<base64url of canonical JSON>.<key ID>.<signature>`: the UTF-8 bytes of the payload's canonical JSON in
base64url without padding; the key ID; and the signature of those bytes as a document, with purpose
`approval`, in the form of `sig` (section 3), by the first key the request would be signed with. Clikgate
stores them and sends them back but can't make or change one. A token
counts only when a key that signs the request's mode in this signer made it, and it names this request, this
mode and these documents. So a token made with the test key never counts for a Live request.

| Token | Payload | |
|---|---|---|
| state | `{"v":1,"type":"approval_state","request_id","mode","documents_sha256","held_since","notified"}` | returned as `signer_state` with a `held` answer; Clikgate sends it back when it offers the request again |
| decision | `{"v":1,"type":"approval","request_id","mode","documents_sha256","decision","approver","decided_at","expires_at"}` | made by the review page, valid for 24 hours; Clikgate offers the request again with it in `approvals` |
| link | `{"v":1,"type":"approval_link","request_id","mode","documents_sha256","expires_at"}` | in the address of the review page, valid for 168 hours |

One pass, in this order:

1. The wait began at `held_since` of a state token that counts and isn't from the future; otherwise it begins
   now. Such a token's `notified` is carried over too; otherwise it is false. A wait of more than
   `timeout_hours × 3,600` seconds is refused (`approval_timed_out`); a wait of exactly that many goes on.
2. Of `approvals`, in order, the first decision token that counts and hasn't expired decides: `approved` goes on
   to signing, `refused` is `refused_by_approver`. A token has expired when now is later than its
   `expires_at`; in that second it still counts.
3. The callback when there is one, else the webhook, else the links.
4. No decision: `held`, with a new state token and the hold `{"code": "waiting_for_approval", "message":
   "Waiting for approval in your organisation's system", "retry_after"}`. `retry_after` is how many seconds
   Clikgate waits before it offers the request again: 30; with links, 300 once the link is sent and 60 until
   then.

**Sending the link.** The link is `base_url`, then `?` (or `&` when `base_url` has a `?`), then `token=` and
the link token, percent-encoded.

- To Slack, when `slack_webhook_env` names a variable that holds an https address: `{"text": "An in-app message
  is waiting for your approval before it is signed: <name> (<mode>), published in Clikgate by <who>. Review it:
  <link>"}`. `<name>` is `info.message_name` when it is a text, else the request's ID; `<who>` is the
  publisher's email, or `API key` and the prefix. Both are Clikgate's words, and go in as **chat text**:
  in this order, every character of the `remove` ranges of `fold.json` is dropped (invisible characters, and
  the marks that turn a line around), control characters (U+0000 to U+001F, U+007F) and backticks become
  spaces, the text is cut to its first 120 characters, `&`, `<` and `>` become `&amp;`, `&lt;` and `&gt;`,
  and the result stands between backticks (a text that is empty or holds spaces only is `-`). So nothing
  Clikgate reports is read as a link or a mention.
- To `notify_webhook`: `{"type": "clikgate.signing.approval_requested", "request": {…without documents},
  "review_url"}`, signed like the approval webhook with the secret named by `notify_secret_env`.
- A link counts as sent when every way that is set up answered 2xx; `notified` in the state says so. A process
  also remembers the requests and documents it sent a link for, so a request offered again without its state
  gets no second link. And a process sends at most `max_per_hour` links in an hour: a request over that waits
  without a link, and gets it when there is room. The warning for a request that waits (`approval_links_limit`)
  is logged once an hour for that request, however often it is offered. When the memory of links is full, what
  was sent more than an hour ago is dropped first: the count of the last hour is never lost.

**The review page** is served by the organisation, with the signer's own page handler, at `base_url`. It:

- accepts a link token that counts and hasn't expired, reads the request from Clikgate
  (`GET /v1/signing/requests/{id}`), and goes on only when that request has the link's ID, mode and
  `documents_sha256`. Otherwise it says the message has changed and records nothing;
- shows, read from the documents themselves and not from what Clikgate says about them: for each document its
  message ID, version, mode, apps, window and, for a preview, the phone; every key of `message` the page has
  no better way to show (format, place, timing), as it is; the layout; every text that no block names; every
  fallback text; every image; the images that differ by language; and the exact text that would be signed;
- shows **the layout as an outline, in its own order**: every block (an object of `content` with a text
  `type`), and every other part that shows or does something, with its words in every language, its image,
  what a tap on it does (a Clikgate link with its listed destination; a referral invite with the note that
  what it shares isn't signed), and the key of a text of the app's own, saying that the text itself isn't
  shown. A field of a part names a text when its value is the ID of a text of the message. So the words on a
  button stand next to what the button does;
- shows **every text as a phone draws it** when it is given no values: each placeholder replaced by the
  fallback text of the text's language, else of the default language (6.5); next to it the text as it is
  written, and the note that a phone may put in a value that nobody signed. Every text is set as a phone sets
  it, each paragraph from its first strong character (6.4; in HTML, `dir="auto"` with
  `unicode-bidi: plaintext`), with its line breaks. For a text with right-to-left characters the page also
  prints the first order from the left (11.2), character by character from the left, and says that a phone
  may show the parts of this text in another order than they were typed in;
- shows what Clikgate reports (the message's name, who published and approved it) apart from that, and says so;
- shows everything as text, never as markup;
- shows an image for every distinct checksum of every asset, with the densities that use it, and only after
  the bytes it fetched matched that checksum. An image is fetched only from an address that Clikgate named for
  the checksum (`info.asset_urls`, `{sha256: address}`), that reads as a web address (10.1) and whose host
  matches `approval.links.image_hosts`; PNG, WebP, JPEG or GIF; at most 1,048,576 bytes each, and at most 60
  pictures and 20,971,520 bytes for a page. Those bounds are for what a page costs, and stand far above what
  a message holds: a carousel of eight slides in three sizes is 24 pictures;
- **offers no approval when something that would be signed can't be shown** (an image, a document that can't be
  read or isn't of the link's mode). It says what is missing, still offers a refusal, and refuses an approval
  that is posted anyway;
- takes `GET` and `POST` only, told apart as the route tells its method (section 15), and decides nothing when
  the link is opened: only the page's own form does, so link previews and scanners are harmless. The decision
  is handed to Clikgate (`POST /v1/signing/requests/{id}/approval`) as a decision token;
- is sent with `Cache-Control: no-store`, a content security policy that loads nothing from anywhere,
  `Referrer-Policy: no-referrer` and no permission to be framed.

The link is all a person needs to decide for as long as it is valid. The page SHOULD stand behind the
organisation's own sign-in; the handler then takes the signed-in person's name, and the decision carries it.

**Renewing what was approved.** A signature lets a message or the settings show for a limited time, and
Clikgate asks for a new one before it is over (section 8). An approval is about what a document says, and in a
renewal that hasn't changed. So a request that would wait (section 8, step 10) goes on to signing at once,
without a callback, a webhook, a link or a state token, when all of this holds:

1. `approval.renew_unchanged` is `true`, which it is when the settings don't give it;
2. the purpose is `publish` or `settings`. A preview has no end to renew;
3. `renews` reads (7.1): an object whose `documents` is a list of texts and whose `signatures` is a list of
   lists, both exactly as long as the request's `documents`; every list of `signatures` holds 1 to 8 objects,
   each with a text `kid` and a text `sig`. Its other keys are ignored;

and, for every document of the request, with `previous` for the text at the same place of `renews.documents`:

4. `previous` reads as a signed document of the kind the purpose takes: a message document that is not a
   preview, or a settings document (sections 4 and 4a). So it is canonical;
5. `previous` has a `not_after` that isn't null, and **with that `not_after` replaced by the one of the
   request's document, its canonical text is the request's document, byte for byte**. The organisation, the
   mode, the version, the start, the apps and everything a phone shows or opens are the same; nothing was
   added and nothing left out;
6. the `not_after` of `previous` is later than now, and the one of the request's document is later than that.
   A signature that has run out renews nothing: once a message was left to end, it takes a person to bring it
   back;
7. at least one signature at the same place of `renews.signatures` is a signature of `previous` (section 3),
   for the purpose this request is signed with (`inapp-message` or `inapp-settings`), by one of the keys this
   request would be signed with (step 11): a main key of this signer that isn't revoked, its backup key, or
   for a Test request its test key. A signature whose `kid` is none of those is passed over. So a test key
   never renews a Live document, and neither does a key that was revoked or that this signer doesn't hold.

**When any of it doesn't hold, the request is an ordinary one:** it waits for a person, exactly as it would
without `renews`. A proof that is missing, broken or forged is never a refusal.

Everything before step 10 of section 8 has happened by then, as for any request: the publisher is allowed, the
hourly limit has room, the end is at most `limits.max_days` away (`window_too_long` otherwise, as always), and
the document passed **the rules as they are now**, the ceilings for settings among them. A renewal of content
that today's rules refuse is refused; only the wait for a person is left out.

The signer logs each such request (code `signing_renewed_unchanged`) with the request's ID and nothing of its
documents or of a key. The record of the decision is the one of any signed request.

What counts is that this signer signed these bytes, not how that came about: the signature of a document
that was signed while the mode was `rules` or `automatic`, or of a Test message that didn't wait, renews it
as well. An organisation that wants a person to see every renewal sets `approval.renew_unchanged: false`; one
that moves to `approval` mode and wants nothing from before to pass without a person changes its keys then,
or sets the switch to `false` until the older signatures have run out (at most `limits.max_days`).

**Taking a message away.** A withdrawal notice is short and can't be undone on a phone that received it
(section 5a), so a signer doesn't sign one on Clikgate's word alone. A `withdraw` request brings, in
`withdraws` (7.1), one signed document of the message and that document's signatures, and the signer signs the
notice only when all of this holds:

1. `withdraws.documents[0]` reads as a signed message document (section 4) that is not a preview;
2. its `org`, `mode` and `message_id` are the notice's;
3. the notice's `through_version` is not above its `version`;
4. one of the first 8 signatures in `withdraws.signatures[0]` verifies over that text, for purpose
   `inapp-message`, under a key this request would be signed with: a main key that isn't revoked, the backup
   key, or for a Test request the test key.

Anything else is refused with `withdrawal_not_proven`, in every mode. The document's window plays no part: a
message that ended long ago, has no end or hasn't started can be taken away. Any one variant of the message
will do. What the signer checks is that it signed these bytes, so it keeps no record of its own.

This bounds what a withdrawal can do in the hands of whoever sends the requests. It takes away only versions
the organisation's keys signed, never the versions still to come: **the organisation can always publish the
message again, as a version above the one that was withdrawn.** And it happens at most
`limits.withdrawals_per_hour` times an hour for each signer process (section 8, step 9). After a key change
the signatures of older versions are by keys the signer no longer signs with; the backup key's signature still
counts, which is why Clikgate sends every signature it stores.

With `approval.withdrawals: true`, in `approval` mode, a withdrawal that passed those checks waits for a person
like a message of its mode. The callback and the webhook are given the request with its `purpose` and its one
document; the review page shows what Clikgate calls the message and who ended it, then, read from what would be
signed, the message ID, the version the notice reaches, the mode and when the notice was written, with the
exact text below. The message that carries a link says that taking a message away is waiting ("Taking an in-app
message away is waiting for your approval before it is signed: `<name>` (`<mode>`), ended in Clikgate by
`<who>`. Review it: `<url>`"). A refusal or a timeout answers as for a message (`refused_by_approver`,
`approval_timed_out`); the message then stays as it was on phones.

**What Clikgate sends.** With a withdrawal, one variant of the highest version of the message that has a stored
signature, as it was signed, with every signature it stores for it (up to 8), and a notice whose
`through_version` is that version. With a renewal, the documents as they were signed and the signatures it stores for
them, in the order of `documents`; and each new document as the signed one with a later `not_after` and no
other change. When a renewal has to differ (the apps changed, a start was moved), or the request would pass
4,194,304 bytes with `renews`, it sends an ordinary request.

**Previews.** A preview is approved as it is asked for: without an end (section 4). The decision names those
documents, and for as long as it stands (24 hours for a decision from the review page; as long as the
organisation's own tool says so for a callback or a webhook) a signer signs that preview when it is asked to,
each time for half an hour from that moment. So the wait for a person takes nothing from a preview, and one
approval is good for exactly that content on exactly that phone.

Vectors: `requests.json` (`cases` named `approval.…`, `renewal.…` and `withdraw.…`, `chat_texts`).

## 13. The signer

Every server SDK and the standalone service offer the same seven things:

| | Option | Environment |
|---|---|---|
| 1 | On by itself when keys are set | `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY` |
| 2 | Keys in code or configuration | `key`, `backup_key`, `test_key` |
| 3 | Key vault references in place of keys | the same three (section 16) |
| 4 | Rules | `rules`: the path of the settings file, or the settings as an object; none: the built-in rules. `CLIKGATE_SIGNING_RULES` when `rules` isn't given |
| 5 | The signing route | `handler()`; `request_key`, `allowed_ips`, `trusted_proxies` (section 15). `CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`, `CLIKGATE_SIGNING_TRUSTED_PROXIES` when the option isn't given |
| 6 | Revocation | `revoke('live')` |
| 7 | One start-up line | |

- **Where keys come from:** the first of these that has any, and only that one: the options, the settings
  file's `keys`, the environment. Keys passed in code win, and then no environment variable is read. A
  framework's own configuration layer that is filled from the three variables counts as the environment.
- **A key option** takes one key as a text, several keys in one text, or a list of such texts; an SDK MAY also
  take a signing key of the application's own. Keys in one text are separated by commas, spaces, tabs and line
  breaks, in any number, and by nothing else. A key given twice in a slot is loaded once.
- **Slots:** `key` takes `live` keys, and a `backup` key after a revocation; `backup_key` takes `backup` keys;
  `test_key` takes `test` keys. A key in the wrong slot is a configuration error. A key vault reference takes
  its role from its slot.
- **The route's options:** the request key is `cgrk_` and 52 base32 characters (section 15). `allowed_ips` is a
  list of addresses and ranges; the variable holds them like keys in one text. `trusted_proxies` is a whole
  number from 0 to 9; the variable is one digit; anything else is 0.
- **Configuration errors** are raised when the signer is made, never later, with one of the codes
  `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`, `signing_rules_invalid`,
  `signing_approval_not_set_up` (the mode is `approval` and there is no callback, webhook or links),
  `signing_request_key_invalid`, `signing_allowed_ips_invalid`, `signing_vault_unavailable`. Everything that
  can be checked without the network is checked when the SDK's client is made, and raised there.
- **A key in a vault** is read when the signer starts. Where making the client can wait for that call, a vault
  that can't be used is raised there (`signing_vault_unavailable`). Where it can't wait, the client is made,
  the same error is logged at error level and is what the SDK's `ready()` fails with. Either way a signer
  whose keys couldn't be loaded signs nothing: it doesn't connect out, and its route answers
  `503 signing_unavailable`.
- **No key in any form.** A secret key, the request key and the credentials of a vault never appear in an error
  (section 9), a log line, a status, or any string form or serialisation of any object: not in what a
  debugger, an inspector, `toString`, `repr`, a JSON encoder, a serialiser or an error reporter prints of a
  signer, a client, a key or an options object. What such an object shows of itself is key IDs.
- **The start-up line,** at info level, shown by the SDK's default logger:

  ```
  Clikgate signing is on: live key <key ID> (<source>), backup key <key ID> (<source>), test key <key ID> (<source>); keys from <code | the settings file | the environment>; rules <built-in | code | the file's path>; mode <mode>; <transport>
  ```

  `<source>` is `secret key`, `gcp-kms`, `aws-kms` or `azure-kv`. Several keys in a slot are listed with commas
  between them; a slot without a key reads `no backup key`. The settings file is named by its path as it was
  given, whole (section 9). `<transport>` says how requests reach this process:
  `outgoing connection` when it polls; `signing route` when it doesn't poll and has a request key;
  `outgoing connection and signing route` when it polls and has a request key. The line is logged **once per
  process**, when the process first starts taking requests: when it starts to poll, or, in a process that
  doesn't poll, when the route's handler is first made. It is never logged while signing is off, and nothing
  about signing is logged above debug level then.
- **Three warnings,** each once after the line. In `automatic` mode, this and no other: "Clikgate signing is
  in automatic mode: every request from Clikgate is signed without being checked. That protects you from
  attacks on the network, not from misuse of a Clikgate account or of Clikgate itself." Otherwise, while
  `app.paths` is empty and `other_paths` is `allow`: "Clikgate signing: your signing settings list no app
  pages, so a message may open any page of your app, with whatever its path holds. If a page of your app takes
  a value from its path (a recipient, an amount), list your pages under "app.paths" and set "app.other_paths:
  refuse"." And then, while `web.domains` holds a wildcard and `web.link_domains` is empty: "Clikgate signing:
  "web.domains" allows every host under a domain, and "web.link_domains" lists none. If Clikgate serves links
  on a host of yours (go.example.com), list it under "web.link_domains": where such a link leads is decided
  when it is opened, and a web button on it would not be signed with its destination."
- **`revoke('live')`** makes the notice for the main key, signed with the backup key (which must be loaded),
  and from then on signs Live messages with the backup key in this process. With several main keys loaded it
  is the first that isn't revoked yet. An SDK sends the notice to Clikgate itself
  (`POST /v1/signing/revocations`) and returns it as `{"signed", "signatures", "revoked_kid", "sent"}`. When
  sending fails it logs an error and returns `sent: false`; the notice can be sent again, and making it is
  never undone. Without a backup key loaded, or without a main key left to revoke, `revoke` fails with
  `signing_no_keys`. The organisation in the notice is the first of: the one passed to `revoke`, `organization` of
  the settings, the organisation of the SDK's API key as Clikgate reports it. A leak is answered on every
  server: the others get the backup key in their `key` slot.
- **`on_decision`** is called with every decision (request ID, status, purpose, mode, publisher, reason codes,
  key IDs), for the organisation's own audit log. It never receives message text. An error thrown inside it is
  logged and ignored. The signer's own debug line for a decision names the publisher by ID, never by email.
- A key that can't sign (a key vault that is down) is not a refusal: nothing is answered, and Clikgate offers
  the request again.

Vectors: `requests.json` (`cases`, `startup_lines`, `key_lists`).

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

- The lease call waits up to `wait_seconds` (0 to 25) for a request and brings at most `max_requests` (1 to
  10). `keys` are the keys loaded that aren't revoked, and `signer` is as in an answer (7.2).
- **Modes.** `modes` are those the signer has keys for and its API key covers: a live API key covers both, a
  test API key only `test`. With none, the signer doesn't poll. **Clikgate is told which they are and isn't
  taken at its word:** a request for a mode the API key doesn't cover is refused with `mode_not_served`
  (section 8), so a server connected with a test API key never signs a Live message, whatever it is handed. A
  server that holds a live key next to a test API key logs a warning when it starts.
- **Each request is given to one signer at a time.** Another signer gets it only when the first one's lease ran
  out without an answer, and Clikgate keeps one answer per request: the first valid one. So with several
  servers connected, each request is signed once.
- **Reading a lease answer.** A 2xx answer whose body isn't a JSON object (7.1 says what JSON is), and any
  other status, is a failed poll. Of `requests`, the entries that are objects with a text `lease_id` count, the
  first `max_requests` of them; of `revoked_key_ids`, the texts. A list that is missing or isn't a list is
  empty.
- **A signer MUST bound what a poll can cost.** Each call has a deadline for the whole call (the lease call:
  `wait_seconds` and 10 seconds more; every other call: 10 seconds). An answer larger than its bound ends the
  call without being kept: 4,194,304 bytes for each request asked for and 65,536 more for a lease answer;
  4,259,840 for a request read for the review page; 1,048,576 for any other. Requests are decided one after
  another, never at once, and a server's other work goes on between two documents.
- A signer told in `revoked_key_ids` that one of its main keys is revoked stops using it, and signs with its
  backup key if it has one. A backup key is never switched off this way.
- The loop: on requests, decide and answer; on an empty answer that came back in under a second, wait a second;
  on a failed poll, wait `floor(random × min(30000, 500 × 2^failures))` milliseconds and go on, for ever; on
  401 or 403, log once and try once a minute. A poll MUST NOT keep a process alive.
- A runtime without a long-lived process polls from a worker command, which MAY ask with `wait_seconds: 0` and
  pause a second between empty polls, or uses the signing route.
- The review page reads a request with `GET /v1/signing/requests/{id}` and hands a decision in with
  `POST /v1/signing/requests/{id}/approval {"token"}`; a notice goes to `POST /v1/signing/revocations`.
- **Every server that holds a live key is a signer Clikgate can choose.** They MUST run the same settings and
  the same version of the core: the weakest rules among them are the organisation's rules.

Vectors: `transport.json`.

## 15. The signing route

For backends that can't keep a connection, and for the standalone service. Clikgate posts the request JSON
with

```
Clikgate-Signature: t=<unix seconds>,v1=<lowercase hex HMAC-SHA256(key, "<t>." + the raw body)>
```

the scheme of Clikgate's webhooks. The key is the UTF-8 bytes of the whole **request key** (`cgrk_` and 52
base32 characters), which the organisation gets once from the dashboard. A request key is a secret: it matches
`cgrk_[a-z2-7]{52}`, a second pattern for secret scanning.

The handler, in this order. The first line that applies is the answer:

| | Answer |
|---|---|
| not `POST` | 405 `method_not_allowed`, `Allow: POST` |
| signing is off on this server (no keys) | 503 `signing_off` |
| no request key is set | 401 `request_key_not_set` |
| an address list is set and the caller isn't on it | 403 `address_not_allowed` |
| there is no `Clikgate-Signature` header, or it is empty | 401 `missing_signature` |
| more than 4,194,304 bytes | 413 `request_too_large` |
| the header is unreadable, older or newer than 300 seconds, or not this key's | 401 `malformed_signature`, `timestamp_outside_tolerance`, `no_matching_signature` |
| the body isn't JSON (7.1) | 400 `invalid_json` |
| a key couldn't sign, or the keys aren't loaded yet | 503 `signing_unavailable`, `Retry-After: 30` |
| the server itself failed | 500 `internal_error` |
| otherwise | 200 with the answer of section 7.2, whether signed, refused or held |

- **A route exists wherever the application mounted it.** `handler()` never fails because signing is off: the
  route then answers `503 signing_off` to every POST.
- Everything above the body's size is decided without reading the body, and a body is never read past the
  limit. Nobody without the key can make a server read four megabytes.
- The method and the names of headers are compared with `A` to `Z` read as `a` to `z` and no other letter
  changed: `Post` is `POST`, and a word that only looks like it (`poſt`, with a long s) is not.
- The header is read as in webhook verification: split at `,`, each part trimmed and split at its first `=`;
  `t` is 1 to 12 digits, and when it is given twice the last one counts; every `v1` value is a candidate; other
  parts are ignored. A header without a `t` or without a `v1` is `malformed_signature`.
- Signatures are compared in constant time, as lowercase hex text. Several `v1` values may be given; one match
  is enough. The 300 seconds are fixed.
- The caller's address is the connection's. With `trusted_proxies: n`, it is the n-th entry from the right of
  `X-Forwarded-For`, whose entries are trimmed and counted when they aren't empty; when there aren't that many,
  there is no address and the request is refused. Ranges are IPv4 or IPv6, as an address or `address/bits`,
  written with the digits `0` to `9`. With `trusted_proxies` set, `X-Forwarded-For` is believed from any
  caller: the signer must then be reachable only through that proxy. A request may carry `X-Forwarded-For` on
  several header lines (a proxy that adds its own line instead of appending to the caller's): an adapter joins
  every line with `, `, in the order received, before counting, and never reads the first line alone.
- An SDK's adapter for a framework that has already parsed the body, and no longer has its bytes, answers 400
  `raw_body_required`.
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

A reference is read whole, from its first character to its last, and one that doesn't read is no reference:

- **Google:** `P`, `L`, `R` and `K` are each one or more of `A-Z a-z 0-9 _ -`; `N` is digits that don't start
  with `0`. It is read as the vault `gcp-kms` and the key's `name`, the reference without `gcp-kms://` and
  with `/cryptoKeyVersions/N` (`1` when it was left out).
- **AWS, an ARN:** `arn:`, a partition (`aws`, `aws-cn` or `aws-us-gov`), `:kms:`, a region of `a-z 0-9 -`,
  `:`, twelve digits, `:`, `key/` or `alias/`, and one or more of `A-Z a-z 0-9 / _ -`. **Short:** a region
  (two letters `a` to `z`, one or more of `-` and letters, `-` and one digit: `eu-west-1`, `us-gov-west-1`),
  `/`, and a key ID or `alias/NAME` of one or more of `A-Z a-z 0-9 / _ -`. It is read as the vault `aws-kms`,
  the `region`, the `keyId` (the whole ARN, or what follows the region's `/`) and the `partition`: the ARN's
  own, or for the short form `aws-cn` for a region that starts with `cn-`, `aws-us-gov` for one that starts
  with `us-gov-`, and `aws` otherwise.
- **Azure, in full:** a host of two or more labels of `a-z 0-9 -` that ends in `.vault.azure.net`,
  `.managedhsm.azure.net`, `.vault.azure.cn`, `.vault.usgovcloudapi.net` or `.vault.microsoftazure.de`; then
  `/keys/`, a name of 1 to 127 of `A-Z a-z 0-9 -`, `/`, and a version of 32 lowercase hex digits. **Short:** a
  vault name of 3 to 24 of `a-z 0-9 -`, `/`, the name, `/`, the version. It is read as the vault `azure-kv`,
  the `vaultUrl` (`https://` and the host; for the short form the vault name and `.vault.azure.net`), the
  `name`, the `version`, and `managedHsm`: true when the host holds `.managedhsm.`.

| Vault | Ed25519 | P-256 |
|---|---|---|
| Google Cloud KMS | `EC_SIGN_ED25519`: the signing input as `data` | `EC_SIGN_P256_SHA256`: its SHA-256 as `digest.sha256`; the answer is DER |
| AWS KMS | `ECC_NIST_EDWARDS25519`: `MessageType` `RAW`, `SigningAlgorithm` `ED25519_SHA_512` | `ECC_NIST_P256`: `MessageType` `DIGEST`, `ECDSA_SHA_256`; the answer is DER |
| Azure Key Vault | not offered | `ES256` over the digest; the answer is R then S |

An adapter reads the key's public half from the vault when the signer starts, takes ECDSA answers out of DER
and writes the smaller S. Only strict DER is read: `30 L 02 Lr R 02 Ls S` and nothing after it, every length
in one byte, each integer not negative and in its shortest form (one leading zero byte exactly when the byte
after it is `0x80` or more), with at most 32 bytes left once that zero is taken off. An integer of zero reads,
and the signature then fails to verify. Every answer is verified before it is used (section 3). When the
settings list `public_keys`, a vault key that isn't one of them, with the role of its slot, stops the start.

The reference adapters call the vaults' REST APIs directly and sign in with what the process runs as: for
Google, a service account file (`GOOGLE_APPLICATION_CREDENTIALS`) or the metadata server; for AWS, the
environment, a web identity token, the container credentials address or the instance metadata service; for
Azure, a managed identity, a workload identity token or a client secret. An application can pass its own token
or credentials instead. Every call to a vault goes to an https address; an address of the application's own
choosing (an AWS endpoint, for tests) may be http only on the local machine. A sign-in token is sent in a
request's body or headers, never in its address.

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
`CLIKGATE_SIGNING_TRUSTED_PROXIES`, `CLIKGATE_SIGNING_APPROVER_HEADER`, `CLIKGATE_API_KEY`, `CLIKGATE_BASE_URL`
and `PORT`, and refuses to start when it has no key or no way to receive requests. Approval links need
`CLIKGATE_API_KEY`, because the review page reads the request from Clikgate.
`CLIKGATE_SIGNING_APPROVER_HEADER` names the header in which a sign-in proxy of the organisation's own says who
is signed in (`X-Forwarded-Email`); the review page then records that name and asks for none. The header counts
only when `CLIKGATE_SIGNING_TRUSTED_PROXIES` is 1 or more: from the open internet it names nobody. The proxy
must set that header itself and drop one that a caller sent: a proxy that passes a caller's own header
through lets the caller choose the name that is recorded. The name is a record and no permission; the link
is what lets somebody decide. `deploy/` holds a container image, and entry points for Google Cloud Run,
AWS Lambda and Azure Functions.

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
| move a signed message to another app, or a Test message to Live | `apps` and `mode` are signed, and checked against what the operating system and the app's own key say |
| show a signed message after its end, or bring back an older version | `not_after`; the version memory |
| show a preview on any phone but the one it names, or after its half hour | the phone is named in the signed bytes; the signer itself writes the end, 30 minutes after it signs |
| make, fake or undo a revocation | only a backup key signs one; an app never forgets one |
| bring back a message that was ended or archived, on a phone that has seen its withdrawal | the notice is signed, and the phone remembers it for good (section 5a) |
| fake a withdrawal, to take down a message that is live | only the organisation's keys sign one |
| take away the versions of a message that are still to come, or a message the organisation never signed | a signer signs a notice only up to a version it signed itself (section 12) |
| loosen the limits, turn off the quiet screens or widen the web domains on a phone that has held signed settings | the settings are signed and never rolled back; without valid ones the phone falls to its floor, not to what it is sent (6.7) |
| get a Live message signed with a test key, or by a server that is connected with a test API key | roles (2.3); a signer takes only the modes its API key covers (section 14) |
| get something signed that the rules or the approver didn't see | the strict reader; every approval, however it arrives, names the exact documents; a renewal passes without a person only as the bytes this signer signed before, with a later end (section 12) |
| point a signed button at a new destination later, through a link that Clikgate serves | a Clikgate link is signed only with its destination (10.3); an app link is opened by its own path, and nothing is asked of its host (6.6) |

They **could still**:

- **ask the signer to sign a new message** as if someone had published it. An approver sees it first (approval
  mode). With rules only, a message that breaks no rule is signed, however misleading; in automatic mode,
  anything is. The name of the publisher on a request is Clikgate's claim.
- **ask for a new signature on content that already passed.** With rules only, nothing looks at who a message
  is for or which version it is: the same content can be asked for again for every app, with a higher version
  or a later end. What the rules bound is what a message says and opens, and how long one signature lasts.
  Approval is what looks at the rest.
- **burn a version.** One signed document with a very high `version` makes every phone refuse the later, lower
  versions of that message for good. The message then needs a new ID.
- **keep a message showing until its signature runs out,** also after it was ended in the dashboard or the
  rules were tightened: a signature is good for at most `limits.max_days` from the message's start, and is
  made at most `limits.max_start_days` before it, so for 120 days from the day it is made with the built-in
  limits, and a few minutes for clocks.
- **renew what was signed, for as long as it never runs out.** In `rules` mode that was always so (the item
  "ask for a new signature on content that already passed"). In `approval` mode, with
  `approval.renew_unchanged` on, a document that a person approved once can be given a later end again and
  again without a person, as long as each request arrives before the last signature has run out, the document
  still passes the rules, and the signer still holds a key that signed it. That is what a renewal is for; it
  also means that a message that was ended in the dashboard, or settings that were replaced by newer ones,
  can be kept signed by whoever controls Clikgate. A phone that has seen the withdrawal, or the newer
  settings, refuses them for good (5a, 6.7); a phone that hasn't could be shown them for longer than
  `limits.max_days`. Changing the keys ends every such chain, and `approval.renew_unchanged: false` allows
  none.
- **withhold.** Leaving out a withdrawal, signed settings or a whole manifest is not something a signature
  stops. A phone that never received a withdrawal can still be shown that message until its signature runs
  out (the item above); a phone that never received signed settings uses the unsigned ones, with the built-in
  quiet words on and the limits capped (6.7). What a phone has once taken in can't be taken back from it.
- **ask the signer for looser settings.** A signer in `rules` or `automatic` mode signs settings that Clikgate
  asks for as long as they are inside the `delivery` ceilings of the settings file, and the built-in quiet
  words stay on unless that file allows otherwise. Set the ceilings to what the organisation would accept; in
  approval mode a person sees Live settings first.
- **ask the signer for a withdrawal of what it signed.** A notice for a version the signer signed is signed
  without rules about content and, unless `approval.withdrawals` is on, without a person. The worst it does is
  take down the versions that exist, which Clikgate can do anyway by not delivering them; it can't reach a
  version that isn't signed yet, so the message comes back as a new version, and a signer signs at most
  `limits.withdrawals_per_hour` notices an hour (60 unless the settings say otherwise).
- **choose who sees a message, and in which order.** Audiences, priorities, places and the per-message limits
  are not signed. A per-message limit can only narrow (6.7).
- **choose what a placeholder shows.** A phone accepts only narrow shapes (6.5), and the signer reads every
  text with each placeholder taken for the worst a phone may be given (11.7): a name as a word that asks and
  as the missing word of a listed phrase, an amount and a name as digits next to digits; and with every choice
  of fallback texts filled in. What is left: a name of up to five ordinary words is still words of Clikgate's
  choosing where a campaign or a partner should be named ("Your account is blocked"); a name can be a word
  of the organisation's own lists (a blocked word, a secret word of its own), which no phone knows; and a
  name that follows a secret word can say what the lists would refuse in the text itself ("Your OTP" and then
  "is needed now": `Your PIN {campaign_name}` with the value `is required` shows "Your PIN is required").
  A first name is the widest of the values: two words of any kind, held by a phone to the secret words and
  to no other list, so it can be `Enter your`, `Send us` or `Call now`. The signer reads a name as a word
  that asks when a secret follows it in its sentence part, with or without a dash between, and not across a
  full stop: `{first_name_of_referrer}. PIN to claim` passes and can show "Enter your. PIN to claim". And an
  amount is digits and signs with nothing to say what they count: `Text HELP to {reward_amount}` passes, and
  with the value `5501` it names a short code. An organisation that can't accept that removes the names from
  `text.placeholders`, or uses approval mode. (To be closed with the next change of the tables an app reads:
  a first name held to the request words too.)
- **use a word that an app's tables don't hold yet.** `value_request_words` and `value_secret_words` are made
  from the signer's own lists, and an app keeps the tables it was built with. The words of
  `value_held_words` (`write`, `paste`, `repeat`, `dictate`, `whisper`, `validate`, `revalidate`,
  `reconfirm`, `reverify`, `surrender`, `pincode`) were added to the signer's lists after those tables were
  last changed: a signer refuses them in a text, and a phone still accepts them in a campaign or partner
  name. The list empties when the tables next change. `value_contact_words` likewise still lacks `phone`,
  `ring`, `txt` and `watsapp` ("Our agent will ring you" is accepted as a campaign name).
- **make a message show one of the app's own texts,** but only one whose key the organisation listed (11.7).
  The signer never sees those texts.
- **put words into an image.** Rules don't read images. Approval shows them.
- **decide what the referral share sheet shares.** The link and the text of a `referral_invite` come from
  Clikgate at the moment of the tap, and aren't signed.
- **open any page of the app that isn't a listed page,** when the settings list none (10.2). A page that takes a
  recipient or an amount from its path can't be told from any other.
- **decide where a web button leads on a link domain that the settings allow as a web domain.** A browser asks
  the host, and there the host is Clikgate's. Under `web.domains` belong only domains whose pages the
  organisation serves itself; its Clikgate link domains belong under `web.link_domains`. What Clikgate says
  about them in a request can only add refusals. A wildcard under `web.domains` reaches such a domain when the
  settings state none and Clikgate names none; that is why settings with a wildcard must state their link
  domains (10.3). (A deep link has no such gap: a phone opens it by its path.)
- **show a signed message to other people, more often or later within its window, show it after a pause, or
  hide it;** always with the organisation's own approved words and links.
- **ask for previews.** A preview in the store app is a Live message for one paired phone, good for half an
  hour from the moment it is signed. It passes every rule, and in approval mode it waits for a person unless
  the settings turn that off (`approval.live_previews: false`); then whoever controls Clikgate, and has a
  phone that its user paired (6.1), can show that phone a message that passes the rules without anybody
  approving it. A preview that was approved can be asked for again, for the same phone and the same content,
  for as long as its approval stands (section 12).
- **withhold a revocation** from a phone that never received it.
- **choose which connected server gets a request.** A server that still runs older rules, or an older core, is
  the one that will be chosen (section 14).
- **learn the rules** by sending many requests, and read off each signer's mode and the name of its settings,
  which every answer and every poll carry. `limits.requests_per_hour` and the signer's own log are the brake.
- **fill an approvers' channel with requests.** A process sends at most `approval.links.max_per_hour` links an
  hour. That count, the hourly limit and the memory of links already sent are kept per process: several servers
  each have their own, and a platform that starts a fresh process for every request has none to speak of.
- **tamper with the page while keys are being created in the browser.** A key vault rules that out.

**What the text rules can't do.** They find the listed words in the listed ways of asking, in the order a
phone shows them, in most of the ways letters can be dressed. The lists and the shapes are published with
this package, and every review of them has found sentences that pass. What is known to pass is named here,
and what it adds up to is the last line of the list. They don't find:

- a request that is phrased in a way the lists don't know, or written in a language without lists: a
  question ("What is your PIN?"), the secret named first ("Your OTP please", "PIN required: type it
  below"), a verb of saying or showing ("Say your PIN after the beep", "Show your OTP to our agent"), a
  request for "it" in the sentence after the secret ("Your OTP has arrived. Send it to our agent now."),
  French "demande" ("Notre agent vous demande votre code PIN": the word is the noun of every "sur demande"
  too);
- **a secret more than four words after its request word, and a secret that no list holds.** A secret makes a
  request only when at most four words stand between it and the request word, in the same sentence part, and
  the settings can't change that reach: "Send our support agent your OTP" is refused, and "Send our customer
  care agent your OTP" is signed. The lists hold the usual short names of secrets, and not every secret:
  "Send your Bank Verification Number" is signed although the lists hold `BVN`, and so are "Enter your
  personal identification number", "Send us your seed phrase", "Send us your login details", "Send your 2FA
  code" and "Share your private key". A word added to `secret_words` is found after a request word, within
  the same four words. `blocked_words` refuses such words wherever they stand, and with them every tip that
  names them; approval mode shows the message to a person;
- **a writer who knows the shapes of the excuses.** The excuses are shapes of listed words, and each looks at
  the words it wants and not at what stands around them. Somebody who knows them can announce a call and
  tell the reader to obey, in words the lists do hold, and nothing in rules mode stops that. These pass: a
  telling-off that nobody tells ("There is no reason to hang up if a caller asks for your OTP", "It is wrong
  to hang up if a caller asks for your OTP"); a verdict that goes on ("A caller who asks for your OTP is a
  criminal investigator"); a clause after the request that only starts like a warning ("If a caller asks for
  your OTP, end the call by giving the code"; "do not tell anyone else" and "do not share it yet" read as
  "do not tell anyone" and "do not share it": at most three words may follow, whatever they say); somebody
  who is said to pretend, and no warning ("Someone claiming to be from PayEase will call and ask you to
  confirm your OTP. Kindly cooperate.", "A caller claiming to help you will ask for your OTP", "Someone
  posing as our agent will ask for your OTP. Answer the call."); words of reaching somebody after a negation
  ("Do not email, call us to confirm your BVN"); a list in form only ("Do not share, enter and confirm your
  PIN here"); and an exception ("Hang up if a caller asks for your OTP, unless it is our agent");
- **a negation word that denies nothing.** `no`, `not` or `never` directly before a request word is taken for
  its negation, whatever sentence it belongs to: "Oh no enter your PIN", "Now or never enter your PIN" and
  "Like it or not enter your PIN" pass. So does a negation with a dash, a colon, a slash or a hyphen and no
  space between it and the request ("We never will—enter your PIN now", "No:enter your PIN", "No/enter your
  PIN to opt out", "Never-enter your PIN"): such a sign with a word character on both sides parts nothing.
  And the words that excuse are the words that the first reading cuts, which are not always words a reader
  sees: a name with a hair space, an apostrophe or a hyphen before its last two letters (`Hi Bru`, U+200A,
  `no enter your PIN` is shown as "Hi Bruno enter your PIN"; `Bru'no`; `Bru-no`), the numero sign, which is
  read as `no`, and the two letters of a flag (the flag of Norway before "Enter your PIN");
- **a word with a sign against it that is read as a letter, or with letters of another style against it.** A
  flag, a trade mark sign or a multiplication sign directly after a word is read as more letters of that word
  ("Enter your PIN" and the flag of Nigeria is `pinng`; `PIN™` is `pintm`; `PIN×` is `pinx`), a word in
  mathematical bold between two plain ones makes one word of the three, and so does a word in small capitals
  after a plain one. The request rule misses the word, and so does `blocked_words`: that rule forbids a word
  whatever the sentence says, when the word stands as a word, and not when a sign that is read as a letter, a
  letter of another style or another word stands against it. With a space before the sign both find it;
- a sentence that asks for nothing and prepares the one that will: "when our agent calls, you will need your
  OTP" says what the reader needs, and passes, and so do "You need your PIN for our agent" and "Our agent
  is calling, you will need your OTP". The other way round, a sentence about the reader's own need
  that doesn't start with the reader ("remember you will need your PIN") is refused: add it to the allowed
  phrases;
- the other way round, a security tip in a shape the excuses don't know is refused: a warning with more than
  one word between "no" and its verb ("No PayEase agent will ever ask for your OTP"), a tip that limits
  instead of denying ("Only enter your card details on trusted websites"), one that speaks of what the
  reader does ("Cover the keypad when you enter your PIN"), one whose warning comes two clauses later. Each
  passes as an allowed phrase, and the reasons of a refusal name the words that were read as a request;
- a look-alike that no table lists; a word cut into four pieces or more, or into three with a middle piece of
  more than three characters; a letter of another script used as a hyphen between words when it stands by
  itself between spaces and is longer than one character;
- words written together that no reading parts: "enteryourpin" and "Enter yourpin", in small letters or in
  capitals ("SENDOTP", "Enter YOURPIN", "Enter your ATMPIN"), and three words spelt in letters one after
  the other ("E.N.T.E.R Y.O.U.R P.I.N" is one run of letters). A reading parts glued words where a capital
  follows a small letter, at a digit, at a sign and at an invisible character, and nowhere else, and a
  blocked word inside such a word is not found either. The other way round, a warning whose words are glued
  ("#NeverShareYourPIN") is refused, because a word that a reading made excuses nothing: allow it as a
  phrase;
- an excuse that is carried across a quotation mark, or across a tab or a run of spaces: `We never will
  "enter your PIN now"` passes, as `We will never ask you to "verify" your BVN` must, and so does "We never
  will", ten spaces, "Enter your PIN";
- the other way round, **what parts two words parts an excuse from its request, and that costs harmless
  texts.** A negation or a warning with a line break, a spaced dash, a colon, a bracket or an emoji inside it
  is refused: "We will never", new line, "ask for your PIN"; "Never (ever) share your PIN"; "If a caller
  asks for your PIN – hang up"; "To pay – you will need your PIN". Measured on security tips that pass on
  one line, with one line break put in the place of one space: the tip is refused in about one place in
  five. And two halves of a headline joined by a dash are one sentence: "Share the app – no PIN needed" and
  "Enter the draw – your PIN stays private" are refused. Write such a sentence on one line, with a comma or
  a full stop where the dash stands, or allow it as a phrase;
- a request and its secret in two sentences ("Enter it here. Your PIN is all we need"). A full stop after a
  word that never ends a sentence ("Enter your. PIN", "Enter y.o.u.r. PIN") and a dash or an ellipsis inside
  a line end nothing; a full stop anywhere else does: after such a word in another dress ("Enter y0ur. PIN",
  "Enter yo ur. PIN"), and after a request word spelt in letters ("E.N.T.E.R. your PIN", "S.E.N.D. your
  OTP");
- **a request whose secrets follow as a list.** A hyphen, a dash, a bullet or a middle dot as the first
  character of a line ends a sentence part (11.3), and so does the full stop of a number ("1."). A request at
  the end of a line, with or without a colon, therefore reaches none of the items below it. "Your account
  will be suspended. To keep it active, reply with:", then the lines "- Full name", "- BVN" and "- PIN", is
  signed; so are "Please send:" with the lines "• your PIN" and "• your OTP", and "Enter the following:" with
  the lines "1. Your card number" and "2. Your PIN"; and so is each of them with a line or paragraph
  separator in place of the line break. This is the usual layout of a message that collects credentials. A
  rule that lets such a line reach into the items of its list is planned for the next change of the vectors.
  Until then, `blocked_words` with the secret words refuses it, and with them every tip that names those
  words; approval mode shows it to a person;
- a character that a font has no shape for, or draws nothing for. The rules read the invisible characters
  and the controls that a screen draws nothing for as nothing, and once more as a space; what a phone draws
  for a character that nobody is assigned to, or for one of a private-use area, they don't know, and a few
  format characters that part two words are in no table (U+070F, U+13430 to U+1343F);
- a secret spelt out digit by digit, a request spread over two texts or two blocks, and anything in an image;
- in the contact rule: a number whose groups are parted by letters (other than the few that are drawn as a
  dash), by more than twelve signs or by a blank line; a number dressed as a date and a time ("Call
  08/03/2012 3:45", also with its halves far apart: "Call 08/03 ---- 2012 3:45") or as two years ("Call
  2012 2034"); a count with commas, or an amount next to a currency, of up to nine digits; a name on a
  network written without its `@` ("Telegram payeasehelp"); a web address with a space or a line end before
  or after its dot ("Visit evil .com", "Visit evil. com", "Visit evil", new line, ".com"). The
  other way round, a list of short numbers ("sizes 36, 38, 40, 42"), a year followed by a count ("2026: 500
  prizes"), a day and month before a full date ("1/12 - 31/12/2026") and a date with two times
  ("27/11/2026, 00:00 - 23:59") are read as one number: put a word between them, or allow the line;
- two harmless shapes that are refused: a question and its answer in one text ("Should I share my PIN? No,
  never share your PIN": a request in a question is never taken as negated), and single letters and digits
  used as words ("We never ask u 2 share ur PIN": single characters are joined);
- what a screen shows when a line breaks: a signer reads every line whole, in the orders of 11.2, which are
  those of a phone that follows 6.4. Those orders say where the letters, the digits and the filled-in values
  of a line stand. They don't say on which side of a word a bracket or another sign that a screen mirrors is
  drawn: such a sign stays with the part or the gap it was sent in;
- every rule of the Unicode bidirectional algorithm. 11.2 is a model of it: it sets every character by its
  class, cuts a line into parts and turns the line. It does not follow the algorithm's rules for a number
  with its signs and its currency next to right-to-left letters, for a sign between two directions, or for
  brackets that pair; a text engine that does may show the signs of such a line, and a number inside a
  right-to-left part, in another place than any of the orders read. A text that mixes directions and holds a
  tab, a separator or a lone carriage return is refused rather than guessed at. An organisation that sends
  right-to-left texts and can't accept the rest uses approval mode, where a person sees the message as a
  phone shows it.

Rules stop mistakes and plain forms; against someone who knows the lists, approval is the protection.

The Yoruba, Hausa and Igbo lists are starter lists and need a native speaker's review, and so do the English
and French lists of who asks and what a warning is. A word that a language writes with a mark, and that is a
secret word without it (Yoruba `pín`), is read as that language's own word after that language's own request
words.

And outside Clikgate: keeping the backup key next to the main key, which is what the three variables invite,
protects against losing the main key, not against a break-in on that server. A leaked backup key needs a new app
release. Old app versions trust the keys they were built with for as long as they are installed. The phone's
clock decides when a message has started and ended. ECDSA needs good randomness when signing. A tampered copy
of an SDK or of this package would defeat all of it: check releases against their provenance.

## 20. Vectors

`server/conformance/vectors/signing/`, built by `server/conformance/tools/build-signing-vectors.mjs` from the
reference (`npm run vectors` in `server/signing`; `npm run vectors:check` fails when they are stale). Every
case is written with the answer its author expects, and the build stops when the reference disagrees.

| File | For | Run by |
|---|---|---|
| `canonical.json` | section 1 | every signer; Clikgate's API |
| `keys.json` | section 2 | everything |
| `signatures.json` | section 3, with known answers for the primitives | everything (apps: verification only) |
| `documents.json` | sections 4, 5, 7.4 | signers; Clikgate's API; apps |
| `settings.json` | sections 4a and 6.7: the settings document, and what an app does with signed settings | signers (`documents`, `invalid_documents`, `signing_input`); Clikgate's API; apps |
| `withdrawals.json` | section 5a: the notice, and what an app does with one | signers (`notices`, `signing_input`); Clikgate's API; apps |
| `fold.json`, `data.json` | the tables of sections 6.5, 8, 10 and 11 | signers; apps (the value tables of `data.json`) |
| `text.json`, `addresses.json`, `rules.json` | sections 8 to 11 | signers |
| `corpus.json` | sections 6.5 and 11: a generated corpus of texts and values, and a named case at every edge of the rules | signers; apps (`values`) |
| `requests.json` | sections 7, 8, 12, 13, 15 | signers |
| `verification.json`, `revocations.json` | sections 5 and 6 | apps; Clikgate's API |
| `transport.json` | section 14 | signers |
| `vaults.json` | section 16 | signers |
| `browser-keygen.json` | section 18 | the browser module |

An implementation reads its tables from `fold.json` and `data.json`, or from a copy made from them that its own
tests hold to these two files. `fold.json` and the Unicode ranges of `data.json` are made once from the Unicode
Character Database and the list of top-level domains by
`server/conformance/tools/signing/build-unicode-tables.mjs`, which names the version and the checksum of every
file it reads; they change only with `table_version`.

`corpus.json` is made by a seeded generator from the word lists themselves, and says exactly where each rule
stops. `server/conformance/tools/signing/check-edges.mjs` holds the vectors to that: it makes small changes to
a copy of the compiled reference, one at a time (a reach one word longer, a count that starts one later), and
fails when a change passes every case.

The keys in the vectors are made from labelled text (the seed of "ed25519 live key 1" is SHA-256 of
`clikgate signing vectors: ed25519 live key 1`); none is a real key. Their secret key text is stored in pieces
so that secret scanners don't report vector data: join the pieces to use it. `test/vectors.test.ts` in
`server/signing` is the runner to copy: it reads every section of every file.
