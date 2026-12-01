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
- **Which words are fixed.** The refusal sentences (7.3), the start-up line and the two warnings (13) are part of
  this specification. The wording of other errors is not: only their codes are, and for the settings file the
  line. The vectors hold the reference's wording of settings errors, and a port SHOULD use it.
- A `path` is a JSON pointer (RFC 6901).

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
| `not_after` | `null` or Unix seconds | **at and after this the app never shows the message**; `null` is no end. A preview always has an end |
| `message` | object | everything the app draws and does |

IDs are 1 to 64 characters from `A-Z a-z 0-9 _ -`; identifiers 1 to 255 from `A-Z a-z 0-9 . _ -`; a variant 1
to 20 from `a-z 0-9 _`; a preview ID 16 to 64 from `A-Z a-z 0-9 _ -`; `version` is from 1 to 2147483647; times
are from 0 to 253402300799; when both times are set, `not_before` is earlier. A number here is a JSON integer:
`true`, `"1"` and `1.5` are not.

**Previews.** `preview` has the same shape in both modes: `false`, or an object with exactly the key `device`.
A preview is shown at once and for a short time: its `not_before` is null and its `not_after` is set. A preview
in a test build is a Test document, signed with the test key. A preview in the store app is a Live
document: it is signed with the live key like any Live message, with every rule applied, and its `not_after` is
at most 30 minutes after it is signed (section 8). A preview is delivered to nobody but the phone it names, is
never counted, and never changes the version an app remembers.

`message` MUST hold an integer `schema_version` from 1 to 2147483647. A signer looks at these parts of it; the
rest is signed as it is:

| Key | |
|---|---|
| `content` | the layout. Every object under a key `action` or `tap_action`, anywhere in it, is an action. A text under a key `asset_id` or `image` names an asset. A key `translation_key` names a text of the app's own (11.7) |
| `translations` | `{language: {text ID: text}}`: every text of the message that the app can show |
| `placeholder_fallbacks` | `{placeholder: {language: text}}`: what is shown when a value can't be filled in |
| `assets` | `{asset ID: {…, "variants": {density: {"sha256": 64 lowercase hex, "bytes": integer, …}}}}`: the app takes checksums from here and nowhere else |
| `image_overrides` | `{language: {block ID: asset ID}}`: the images that differ by language |
| `links` | `{link ID: {"deep_link": {"path", "data"} or null, "web_url": string or null}}`: where each Clikgate link a button opens leads, fixed when the message was published. The app opens only these |

**Signed:** the organisation, the mode, the apps, the message ID, version and variant, the one phone a preview
is for, the time window, the whole layout, every action, every language, every asset checksum, every Clikgate
link's destination, and (in the signing input) the key ID.

**Not signed,** because Clikgate decides it when it delivers: who receives a message, in which order, how
often, and whether it is paused. Stopping a message never needs a signature.

Reading a document reports the first problem, in this order: the text isn't canonical (`not_canonical`, with the
reader's code); it isn't an object (`invalid_document`); `v` or `type` (`unsupported_document`, at `/v` or
`/type`); the set of keys (`invalid_document`); then each key in the table's order (`invalid_document`, with a
pointer to the key). Inside `apps` the pointer is `/apps` for the list itself, `/apps/<index>` for an entry that
isn't an object with exactly its three keys, then `/apps/<index>/id`, `/platform` and `/identifier`. `preview` is
reported at `/preview` when it is neither `false` nor an object with exactly the key `device`, and at
`/preview/device` when that isn't a preview ID. A window that doesn't end after it starts is reported at
`/not_after`; then a preview with a start, at `/not_before`; then a preview without an end, at `/not_after`;
`schema_version` at `/message/schema_version`.

Whoever makes a document MUST put into it everything the app will open, as it will be opened:

- tracking parameters are written into web addresses before signing;
- a Clikgate link is listed under `links` with the destination it has at that moment;
- a Clikgate link (an address that Clikgate resolves, on one of its own link domains or on the organisation's,
  10.3) is never written as a `web` or `deep_link` action. It goes in as a `clikgate_link` action with its
  destination listed, because where such an address leads is decided when it is opened, not when it is signed.
  A signer refuses it otherwise. A page of the app may be written as an app link in its web form (10.2): that
  is not a Clikgate link, because a phone opens the page by its path and asks nobody where the address leads.

Vectors: `documents.json`.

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

## 6. Checking a message in the app

### 6.1 What the app holds

- **Trusted keys:** the `cgpk_…` texts given at setup, read once, in order (key ID, algorithm, role, bytes). A
  text that isn't a public key is left out. Of two texts for the same key ID the first counts, with its role.
  The first 8 that remain are the trusted keys.
- **Mode**, from the SDK key the app was built with. **Platform and identifier**, from the operating system.
- **Its preview ID,** when the phone is paired for previews. The phone makes it itself when it is paired, from
  at least 128 random bits; Clikgate learns it and never chooses it, so one signed preview can't be meant for
  two phones. A phone that isn't paired has none.
- **The revoked set** and **the version memory** (`{message ID: highest version seen}`), both kept for good, and
  kept apart for each mode.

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

For each manifest: take in its `revocations` (section 5), then check each entry, in this order:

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

### 6.5 Values filled in on the phone

Text may hold placeholders that the app fills with values Clikgate sends at delivery. Those values aren't
signed, so an app MUST treat them as untrusted: it accepts a value only in the shape below, uses the signed
fallback text otherwise, and writes a value into an address only percent-encoded as one component. Everything
here is decided by the tables of `data.json` (`value_shapes`, `value_letters`, `value_marks`, `value_max_marks`,
`value_secret_words`, `skeleton`, `currency_signs`, `currency_words`, `currency_prefixes`), never by the
platform's own idea of a letter.

| Placeholder | Accepted |
|---|---|
| `first_name_of_referrer`, `campaign_name`, `partner_display_name` | a **name**, with the limits of `value_shapes` |
| `reward_amount` | an **amount** |
| `goal_progress` | made by the app from its own numbers; never taken from outside |
| any other name | never |

**A name** has 1 to `max_characters` characters. Each character, looked at in this order, is:

- **a space** (U+0020): not first, not last, not after another space. Spaces part the words, and a name has at
  most `max_words` of them;
- **a digit:** at most `max_digits` in all;
- **a punctuation character** of the shape's `punctuation`;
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

*A secret word.* Read the name as a list of units:

- a space or a punctuation character ends the unit;
- a digit adds what `skeleton` reads it as, or itself;
- a letter adds its base, each character of it read through `skeleton`. Before it is added: when the letter is
  `A` to `Z` and the character before it was a letter `a` to `z`, the unit ends ("EnterPIN" is `enter`, `pin`);
  when the letter is `a` to `z` and the two or more characters before it were letters `A` to `Z`, the last of
  those is taken off the unit, the unit ends, and that letter is a unit by itself ("PINcode" is `pi`, `n`,
  `code`). Marks are passed over when looking back;
- a mark adds nothing.

The name is refused when, at any unit, one of these equals a one-word entry of `value_secret_words`, or that
entry followed by `s` or `es`: the unit; the unit joined with the next one; or, where a run of two or more
one-character units begins, that whole run joined. It is also refused when the units from there on are the
words of an entry of several words, each with the same two endings allowed.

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
above, more than four digits in a name, or a number of seven or more digits that isn't marked as money. It can
still carry a few ordinary words: up to two in a first name, up to five in a campaign or partner name ("Your
account is blocked" is accepted as a campaign name). Rules that need more than that refuse the placeholder
(`text.placeholders`, section 9); see section 19.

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

A request is JSON (RFC 8259), **read by value**: a number is its value, so `1.0` and `1e0` are the integer 1,
and of two equal keys in one object the last one counts. `NaN`, `Infinity`, an escape for half of a surrogate
pair, and a byte order mark before the text are not JSON: a reader that would let one of them through puts its
own check in front. Anything below that is missing or of the wrong kind makes the request `invalid_request`.

- `protocol` is `1`. A larger whole number is `unsupported_protocol`.
- `id` and `organization_id` are IDs (section 4). `mode` is `live` or `test`.
- `purpose` is `publish`, `preview` or `setup_check`.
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
  signer uses two parts of it: `link_domains` (10.3) and `asset_urls` (section 12). Clikgate sets `reason` to
  `"revocation"` when it asks for a message to be signed again after a key was revoked (section 5), and to
  `"renewal"` when it asks again before a signature runs out (section 8). Such a request carries the message's
  original publisher, and goes through every check like any other.
- `approvals` is a list of at most 5 texts, or absent; `signer_state` is a text, `null` or absent. Each text
  is at most 4,096 characters (section 12).
- Other keys are ignored.
- A request is at most 4,194,304 bytes.

### 7.2 Answer

```json
{"protocol":1,"id":"sgr_…","status":"signed","signatures":[[{"kid":"…","sig":"…"}]],"signer":{…}}
{"protocol":1,"id":"sgr_…","status":"refused","reasons":[{"code":"…","message":"…","document":0,"path":"…"}],"signer":{…}}
{"protocol":1,"id":"sgr_…","status":"held","hold":{"code":"waiting_for_approval","message":"…","retry_after":30},"signer_state":"…","signer":{…}}
```

`signatures[i]` are the signatures of `documents[i]`, one per signing key: every main key that isn't revoked,
in the order given, then the backup key when it is loaded. `signer` is `{"core", "sdk", "mode", "rules",
"tables"}`: the versions of the core and of the SDK it runs in, the mode, `built-in` or `sha256:<hex>` of the
settings (section 9), and the version of the tables the text rules use (`<unicode_version>-<table_version>` of
`data.json`, such as `18.0.0-1`). The `id` of an answer to a request whose `id` can't be read is `""`.

**What Clikgate does with a `signed` answer.** For each document:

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
refused and never the organisation's lists. A `value`, and every part of a request repeated in a sentence, is
cut to its first 120 characters followed by `…`. An answer carries at most 20 reasons. The codes and the
sentences are fixed (`src/reasons.ts`; the vectors hold every sentence):

| | Codes |
|---|---|
| The request | `invalid_request`, `unsupported_protocol`, `request_expired`, `organization_mismatch`, `mode_not_served`, `publisher_not_allowed`, `rate_limited`, `no_key_for_mode`, `signing_key_revoked` |
| The document | `not_canonical`, `unsupported_document`, `invalid_document`, `mode_mismatch`, `already_ended`, `preview_too_long`, `window_too_long`, `unsupported_schema_version`, `asset_not_listed`, `invalid_asset`, `link_not_listed`, `invalid_link` |
| The rules | `domain_not_allowed`, `clikgate_link_required`, `invalid_address`, `parameter_not_allowed`, `path_not_allowed`, `scheme_not_allowed`, `custom_action_not_allowed`, `unknown_action`, `invalid_action`, `address_outside_action`, `text_direction`, `secret_request`, `blocked_word`, `contact_details`, `placeholder_not_allowed`, `translation_key_not_allowed`, `language_not_allowed` |
| Approval | `refused_by_approver`, `approval_timed_out` |

In a sentence, a language is named in English when its code, in lowercase, or the part of it before the first
`-`, is in `language_names` (`data.json`); otherwise by its code.

### 7.4 Setup check

A request with purpose `setup_check` carries one document
`{"mode":"…","nonce":"…","org":"…","type":"setup_check","v":1}`, whose `nonce` is 16 to 64 characters from
`A-Z a-z 0-9 _ -`. The signer signs it with purpose `setup-check`, with every key for that mode. The publisher,
the rules and approval don't apply to it; every other check of section 8 does.

Vectors: `requests.json`.

## 8. Checks before signing

In this order; the first step that refuses ends the request:

1. The request reads (7.1): `invalid_request`, or `unsupported_protocol`.
2. `expires_at` is not before now: `request_expired`.
3. The settings name no other organisation: `organization_mismatch`.
4. The request's mode is one this signer takes from this caller: `mode_not_served`. A signer on the outgoing
   connection takes only the modes its API key covers (section 14); the signing route takes both.
5. Unless the mode of the settings is `automatic` or the purpose is `setup_check`: the publisher is allowed
   (`publisher_not_allowed`). With no `publishers` setting everybody is. `publishers.roles` lists the roles of
   users who may publish, and the word `api_key` for API keys; `publishers.email_domains` lists the domains of
   the users' email addresses, compared with the part of the address after its `@`, in lowercase. As soon as
   either is set, an API key publishes only when `roles` lists `api_key`.
6. The hourly limit (`rate_limited`). With `limits.requests_per_hour` above 0, a signer counts the distinct
   request IDs that reached this step in the last 3,600 seconds, in this process. A request that was counted is
   not counted again, and a request that comes back with this signer's own state token for the same request,
   mode and documents (section 12) is never counted. A new request is refused once the count has reached the
   limit.
7. **Every document,** in order, each reporting its first problem among the following, until the answer holds
   20 reasons:
   1. it reads (section 4). A setup check where a message belongs is `invalid_document` at `/type`;
   2. its `org` is the request's `organization_id`: `organization_mismatch` at `/org`;
   3. its `mode` is the request's: `mode_mismatch` at `/mode`;
   4. `preview` is an object exactly when the purpose is `preview`: `invalid_document` at `/preview`;
   5. `not_after` is null or later than now: `already_ended` at `/not_after`;
   6. a preview in a Live document ends at most 1,860 seconds from now (30 minutes, and 60 seconds for clocks
      that differ): `preview_too_long` at `/not_after`. This holds in every mode, `automatic` too;
   7. unless the mode is `automatic`: `not_after` isn't null, and `not_after − max(now, not_before)` is at most
      `limits.max_days × 86,400` seconds: `window_too_long` at `/not_after`, with the number of days as its
      value. A signature lets a message show for a limited time; Clikgate asks again before it is over, with an
      ordinary request for the same version and a later `not_after`, and the rules as they are then apply;
   8. the message checks below.

   For a `setup_check` instead: exactly one document (`invalid_request`), which reads as a setup check and
   whose `org` and `mode` are the request's.
8. A key is loaded for the mode: `no_key_for_mode`, or `signing_key_revoked` when the mode is Live and a main
   key of this signer was revoked.
9. In `approval` mode: the approval (section 12). A Live request waits. A Live preview waits unless
   `approval.live_previews` is false. A Test request waits only when `approval.test_messages` is true. A setup
   check never waits.
10. Sign: every document with every key for the mode, each signature verified (section 3). When a key can't
    sign, nothing is answered (section 13).

**The message checks,** in this order: the layout version is one the signer knows (`schema_versions` of
`data.json`; otherwise `unsupported_schema_version` at `/message/schema_version`, and nothing else is checked);
`links`; then the other keys of `message` in canonical order; then `assets`.

**What a document may cost.** A signer MUST bound its work for a request, and these bounds hold in every mode:

- a text is at most 5,000 characters (`invalid_document` at the text);
- a document holds at most 2,000 texts and 100,000 characters of text, and at most 200 actions. The text or the
  action that passes a bound is reported once (`invalid_document`) and the check of that document ends there;
- a document's check ends when it has found 20 reasons.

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

Checked in `rules` and `approval` mode, with the organisation's settings (section 9): where every address
leads (section 10), custom actions, every text (section 11), and:

- **languages:** with a `languages` setting, a language of `translations` is allowed when its code, in
  lowercase, is a listed code or starts with a listed code and `-` (`language_not_allowed` at the language;
  its texts are still checked);
- **placeholders:** every `{name}` in a text of `translations`, in a text value of a custom action or of a
  link's `data`, and in a parameter value of an address, is one of `text.placeholders`
  (`placeholder_not_allowed`). A fallback text is shown as it is and fills nothing in.

| Action `type` | Fields | Rule |
|---|---|---|
| `deep_link` | `path` (a text); optional `fallback`: null, `{"path"}` or `{"url"}`, one key only | 10.2; a fallback `path` like the path, a fallback `url` like a `web` action's |
| `web` | `url` (a text); optional `open_in` (`in_app`, `browser`) and `add_utm` (true, false) | 10.1 |
| `clikgate_link` | `link_id` (an ID) | the link's destinations follow 10.1 and 10.2 |
| `custom` | `key`; optional `values`: null, or an object of names to texts of at most 500 characters, numbers, true or false | a `key` and a name are a letter `a` to `z` and up to 59 of `a-z 0-9 _`. The key must be listed (`custom_action_not_allowed`), and each name unless the entry allows any (`parameter_not_allowed`); text values follow section 11 |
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
- lists as `- value` lines, or `[a, b]` on one line; a single value where a list is expected is a list of one;
- values plain, in single quotes (`''` for a quote) or in double quotes (`\"`, `\\`, `\/`, `\n`, `\t`,
  `\uXXXX`; two `\uXXXX` may form a pair). Spaces and tabs at the end of a line are dropped;
- comments from `#` at the start of a line or after a space; an optional first line `---`.

Everything else stops the load, with the line: a line that starts, after its indentation, with a tab or with a
character of `other_spaces` (`data.json`); anchors, aliases, tags, text over several lines, mappings in braces,
lists of groups, a second document, a setting given twice, an escape for half of a pair, and **any setting the
schema doesn't know**. Values have the type the schema gives them, not the type they look like: `no` in a list
of words is the word "no". A whole number is `0`, or up to nine digits that don't start with `0`. A flag is
`true` or `false`.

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
  timeout_hours: 72
  webhook: { … }                  # or links: { … }

limits:
  requests_per_hour: 0            # 0: no limit
  max_days: 90                    # how long one signature lets a message show (1 to 90)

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
| `web.domains` | also: not one of Clikgate's own link domains or a host under one (`clikgate_link_domains`), and not a pattern that is in `web.link_domains` too. A wildcard may reach over a link domain; the link domain then wins (10.3) |
| `web.parameters` | names of 1 to 100 characters from `A-Z a-z 0-9 . _ ~ -` |
| `app.schemes` | a letter `a` to `z` and up to 31 of `a-z 0-9 + . -`; not one of `unsafe_schemes` |
| `app.paths`, `custom_actions` | patterns (10.2, section 8) |
| `text.secret_requests.languages` | codes of `request_languages` |
| `secret_words`, `request_words`, `blocked_words`, `allowed_phrases`, `contact_details` | entries of 1 to 200 characters that aren't only spaces and tabs |
| `text.placeholders` | names of `placeholders` |
| `text.translation_keys` | 1 to 120 characters from `A-Z a-z 0-9 _ . -`, with an optional `*` at the end |
| `languages` | language codes (section 8), kept in lowercase |
| `publishers.email_domains`, `publishers.roles` | host names; role names (7.1) |
| `approval.timeout_hours` | 1 to 720 |
| `approval.webhook` | `url` and `secret_env` |
| `approval.links` | `base_url`, and `slack_webhook_env` or `notify_webhook` or both; `notify_webhook` needs `notify_secret_env`; optional `image_hosts` and `max_per_hour` (1 to 1000, default 30). `webhook` and `links` can't both be set |
| `limits.requests_per_hour`, `limits.max_days` | 0 to 1,000,000; 1 to 90 |
| `keys.live`, `keys.backup`, `keys.test` | key vault references (section 16). A text that starts with `cgsk_` stops the load |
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
2. then every run of more than 60 characters that holds no space, tab, line break, `"`, `'` or `` ` `` is cut to
   its first 12 characters and `…`.

The path of a settings file that was read is not a secret. Where a signer names it (the start-up line, its
status) only point 1 applies, and the path is shown whole however long it is. In the error for a file that
can't be read both points apply, because what stands in that setting may be a key.

**With no file, the built-in rules apply:** no web domain is allowed; any app path is allowed without
parameters and without seven or more digits; no app link scheme; no custom action; requests for secrets and
contact details are refused; the five placeholders are allowed; none of the app's own texts; a signature lets a
message show for at most 90 days; the mode is `rules`.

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

- A path that matches no pattern: with `other_paths: refuse` it is refused (`path_not_allowed`). Otherwise it
  may carry no parameter (`parameter_not_allowed`) and, counted over the whole path, fewer than seven digits
  (`path_not_allowed`).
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
  them. Of its texts the first 50 count, and those that aren't host names are passed over.

Only the organisation's own settings allow: `web.domains`, and `web.link_domains` with `app.paths`. What
Clikgate reports, and Clikgate's own link domains, can only add refusals.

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

A text is looked at in this order: its length (section 8); its placeholders (11.7); it is folded (11.1), and a
text that folds to more than 10,000 characters is refused (`invalid_document`); its direction marks (11.2),
which may end the check; requests for secrets (11.4); blocked words (11.5); contact details (11.6).

### 11.1 Folding

A text is folded before anything is looked for in it, so that capitals, accents, look-alike letters and the
digits of every script compare as one thing. Folding uses the table of `fold.json` and nothing else: no
normalisation and no case mapping of the runtime. For each character, in order:

1. below U+0080: `A` to `Z` become `a` to `z`; every other character stays;
2. in a range of `remove`: it is dropped (invisible characters, direction marks, variation selectors, tags);
3. from U+AC00 to U+D7A3, a Hangul syllable: it comes apart by arithmetic. With `i` its distance from U+AC00,
   it becomes U+1100 + `i div 588`, U+1161 + `(i mod 588) div 28` and, when `i mod 28` isn't 0,
   U+11A7 + `i mod 28`;
4. otherwise: it is replaced by what `map` gives for it, or kept when it isn't there.

Then every run of marks (`marks` of `data.json`) in the result is put in ascending order, so the order marks
were typed in doesn't matter.

`map` takes composed and compatibility forms apart, reads look-alikes as the letter or digit they stand for
(small capitals, enclosed and squared letters, mathematical alphabets, letters of other scripts that copy
Latin ones), lowercases, and turns the digits and numerals of every script into `0` to `9`. It was made once
from the Unicode data of `unicode_version` and is then fixed: a character that isn't in it is kept as it is,
whatever a newer runtime knows about it. The pair `<unicode_version>-<table_version>` names the tables, and a
signer reports it (7.2).

### 11.2 Hidden direction marks

Looked at in the text as it was sent:

- `refused`: the text holds a character of `direction_overrides`, or a character of `direction_marks` and no
  character of `right_to_left`. Such a text is refused (`text_direction`) and no other text rule looks at it:
  what the rules would read is not what is shown;
- `mixed`: it holds a direction mark and a right-to-left letter. Its words are also read in reverse (11.3);
- `plain`: anything else.

### 11.3 Words

**Words.** In a folded text a **word character** is `a` to `z`, a digit, or a character from U+0080 that isn't
in `separators`. A **word** is a run of word characters. A word of marks only is no word. A word is compared in
three forms: as it is (`raw`), without its marks (`bare`), and without its marks with each character read
through `skeleton` (`key`: `p1n`, `pln` and `p!n` are all `pin`).

**Between words.**

- A character of `clause_ends` ends a **sentence part**, unless a word character stands directly before and
  directly after it (`3.5`, `U.S.A`, `your.pin`). When that character is one of `question_marks`, every word of
  the part it ends is in a question.
- Two or more line breaks (`line_breaks`; a carriage return and its line feed are one) with nothing but spaces
  and tabs between them end a sentence part. One line break is a space.
- A character of `commas` puts a comma between the words around it.

**Readings.** A text is read in up to eight ways, and what is found in any of them counts:

1. with a run of `inner_signs` characters (`@ $ ! |`) taken as part of a word when a letter `a` to `z` or a
   digit stands directly before and after the run (`p@ss`, `p!n`);
2. when the first reading has such a word: with those characters as separators instead;
3. each of these again with every run of two or more one-character words (one letter `a` to `z` or one digit
   each, marks aside, whatever stands between them) joined into one word (`p i n`, `o.t.p`), when there is such
   a run;
4. for a `mixed` text: each of these again with its words in reverse order. What stood between two words stays
   between them.

**List entries.** An entry is folded and split into words like a text in its first reading, so a sign between
two letters belongs to the entry's word. An entry without a word is ignored, and of two entries with the same
words the first counts. Written with a leading `=` it is **exact**; otherwise, when
it holds a character of `unspaced_scripts`, **unspaced**; otherwise **loose**.

An entry matches at a word when each of its words matches in turn, all inside one sentence part:

- **exact:** the text word is the entry's word, marks and all (`raw`);
- **loose:** the text word's `key` is the entry word's `key`; or the keys of two neighbouring text words, with
  no sentence end and no comma between them, joined, are (`pass word`). For secret words and blocked words the
  text may also end in `s` or `es` (`passwords`). One text word is tried before two;
- **unspaced** entries are used for blocked words only (11.5).

Some lists are compared **strictly**: a plain entry by the word without its marks (`bare`), an exact entry
marks and all, with no look-alikes, no plural and no joining. These are the allowed phrases and every list of
11.4 other than `requests`, `after` and the secret words.

### 11.4 Requests for secrets (`secret_request`)

A text is refused when it **asks** the reader for a secret. A text that only mentions one passes: "Set your
transaction PIN" and "We'll never ask for your PIN or OTP" pass; "Enter your PIN to continue" doesn't.

**The lists** (`data.json`). The secret words are `secret_words.all`, then the list of each chosen language in
the order the languages are chosen, then the organisation's `secret_words`. Each chosen language of
`request_words` is a group of its own: `requests` (to which the organisation's `request_words` are added),
`after`, `negations`, `bridges`, `voidBefore`, `conditions`, `ask`, `objects`, `to`, `hostile`, `neutral`,
`warnings`, `voidAfter`, `firstPerson`. All but `requests`, `after`, `negations` and `conditions` hold single
words, and an entry of several words in one of them is ignored. In a request entry `...` parts the entry into
pieces, between which up to `request_gap` other words may stand, all in one sentence part.

**The secrets of a reading.** At each word, the first secret word in list order that matches there.

**A request.** In each reading and for each group:

1. at each word, take the request entry with the most words that matches there (of two with as many, the first
   in the list). A secret that starts 0 to `request_reach` words after its end, in the same sentence part, makes
   a request; the nearest one counts. It is reported as `<request entry> … <secret word>`, in the lists' own
   spelling;
2. for each secret, an entry of `after` that starts 0 to `request_gap` words after its end, in the same
   sentence part, makes a request, reported as `<secret word> … <entry>`.

**A language's own marked words.** A language may have a word that is written with a mark and would read as a
secret word without it: Yoruba `pín`, "share". Such words are the one-word exact entries with a mark in the
group's `requests`, `after`, `negations`, `bridges` and `conditions`. For that group a text word that is
exactly one of them is not a secret. So "Tẹ ibí láti pín" passes, and "Enter your pín", an English request,
doesn't.

**Excuses.** A request passes when a group that found it, at the same word of the same reading, finds one of:

1. **It is inside an allowed phrase:** the words from the request to the end of the secret (or, for an `after`
   request, from the secret to the end of the entry) lie within one match of an entry of `allowed_phrases`.
2. **It is negated,** and isn't in a question. Going left from the request word, at most `negation_reach`
   words, without leaving the sentence part, an entry of `negations` is reached. On the way only words of
   `bridges` and words of the group's request entries are passed, and a comma is crossed only right after one
   of those request words ("never share, send or give"). A negation with a word of `voidBefore` directly before
   it is none ("why not"). And a negation is none when an entry of `conditions` stands left of it, at most
   `condition_reach` words away, in the same sentence part and with no comma between: "If you don't verify
   your BVN, …" is a threat, and the request stands.
3. **It is someone else's, in a warning.** Directly left of the request word stands a word of `to`; left of
   that, after any words of `objects` and `bridges`, a word of `ask`; no word of `firstPerson` stands between
   that and the request word. Then, going left from the `ask` word at most `report_reach` words, in the same
   sentence part and before any word of `firstPerson`:
   - a word of `hostile` ("scammers") makes it a warning;
   - the first word of `neutral` ("anyone", "a call") makes it one only when the text says so: a warning stands
     in the up to `warning_reach` words before it, in its sentence part; or an entry of `conditions` stands
     left of it as in point 2 and a warning stands in the up to `warning_reach` words after the secret, in the
     same sentence part.

   A **warning** is a word of `warnings` with no negation directly before it, or an entry of `negations` that
   isn't followed, as its next word or the one after, by a word of `voidAfter` ("don't hesitate").

Each request that isn't excused is reported once.

The Yoruba, Hausa and Igbo lists are starter lists. No word rule finds a request written in an image, spelt
out digit by digit, spread over two texts, or phrased in a way the lists don't know: see section 19.

### 11.5 Blocked words (`blocked_word`)

`text.blocked_words` are the organisation's own entries that may never appear, matched as in 11.3 in every
reading. An occurrence whose words lie inside one match of an allowed phrase doesn't count; other occurrences
in the same text do. An unspaced entry is looked for anywhere in the text's words (without their marks) run
together, after every unspaced allowed phrase has been cut out of that run. The entries found are reported in
the order of the list, each once.

A plain entry also matches a word that carries marks. To block `pin` in a text that may hold the Yoruba verb,
write `=pin`, or allow `=pín` among the phrases.

### 11.6 Contact details (`contact_details`)

Found in the folded text with its marks taken out, each refused unless it is allowed. What is allowed:
`text.contact_details`, each entry folded, without marks and trimmed; and `web.domains`.

Used below: a **label character** is `a` to `z`, a digit, `-`, or a word character from U+0080. A **host** at a
place is the longest run of labels joined by single dots. The **top-level domains** are `top_level_domains`
and each of `unicode_top_level_domains`, folded and without marks. A host is **allowed** when it matches a
pattern of `web.domains`, or is, or lies under, an entry that is itself a host name. **Up to the next space**
means up to the next space, tab, line break or U+2029, and at most 200 characters.

Looked for in this order. What is found as an email address, a web address or a dial code is taken, and a
number isn't looked for in it.

1. **`email_address`:** at each `@`, the run of `a-z 0-9 . _ % + -` before it and the host after it, when the
   run isn't empty, the host has two or more labels, and its last label is a top-level domain or two or more
   letters `a` to `z`. Allowed when the whole address is an entry.
2. **`web_address`:**
   - at `://` after a letter `a` to `z`: from the start of the run of `a-z 0-9 + . -` before it up to the next
     space. Allowed only when the scheme is `https` and the host after it has two or more labels and is
     allowed;
   - at a label character that doesn't follow a label character, `.` or `@`: the host there, when it has two or
     more labels, its label before the last holds something other than digits and `-`, and its first label is
     `www` or its last label is a top-level domain. When a `/` follows the host, the address runs up to the
     next space. Allowed when the host is allowed.
3. **`social_handle`:** at an `@` that isn't taken and doesn't follow `a` to `z` or a digit: the run of
   `a-z 0-9 _ .` after it, without the dots at its end, when it has three or more characters. Allowed when
   `@` and the run are an entry.
4. **`ussd_code`:** `*` or `#`, digits, any number of further `*` or `#` and digits, and a closing `#`. Allowed
   when it is an entry.
5. **Letters written for digits.** In each longest run of digits and the letters of `digit_letters` that has
   three or more characters, at least one digit and at least one letter, and no letter `a` to `z` or digit
   directly before or after it, the letters are read as their digits (`o8o3 l23 4567`).
6. **`phone_or_account_number`:** a number is one or more groups of digits. Between two groups may stand any
   number of spaces and tabs, at most one line break, and at most three characters of `number_separators`. A
   `+` directly before the first group belongs to the number. A number of fewer than 10 digits doesn't run
   over a line break: each line's part is looked at by itself. A number is found when it has seven or more
   digits, no part of it is taken, and none of this holds:
   - it has no `+` and no bracket, and is **comma-grouped** (`5,000,000`): a first group of one to three digits
     that doesn't start with `0`, then groups of exactly three, all parted by commas;
   - it has no `+` and no bracket, and is a **date**: two years (four digits, 1900 to 2100); or day, month and
     year in either order of the first two; or year, month and day;
   - it has no `+` and no bracket, is **shaped like an amount** and stands **next to a currency**. Shaped like
     an amount: one group of at most nine digits without a leading zero; or groups of three after a first group
     of one to three digits that doesn't start with `0`, all parted by the same one of `,`, `.` and a space.
     Next to a currency: directly before it, or one space before it, stands a character of `currency_signs`,
     or a word of letters `a` to `z` that is one of `currency_words` and has no digit directly before it; or a
     word of `currency_prefixes` directly before the digits (`n2500000`); or the same after it, without the
     prefixes;
   - its digits are exactly the digits of an entry that has seven or more.

   Between two groups, a run of spaces, tabs and a line break counts as one space. Before the comma grouping
   and the amount shape are judged, a last group of one or two digits after a `.` or a `,` is set aside as a
   decimal part, when the number has two groups or its first separator is a different one.

Each kind and value is reported once, in the order found, with the folded text as its value.

### 11.7 Placeholders, and texts of the app's own

- **`placeholder_not_allowed`:** every `{…}` in a text that holds no other brace is a placeholder, and its name
  must be one of `text.placeholders` (section 8 says in which texts).
- **`translation_key_not_allowed`:** a layout may name one of the app's own texts by its key. The signer never
  sees that text, so a key is allowed only when the organisation listed it in `text.translation_keys`: as the
  key itself, or as a start followed by `*`. By default none is.

Vectors: `text.json`; `fold.json` and `data.json` for the tables.

## 12. Approval

In `approval` mode a request that passed the rules waits until a person in the organisation's own system
approves it (section 8 says which requests wait).

**Every decision names the documents it is for.** `documents_sha256` is SHA-256 over the SHA-256 of each
document of the request, in order, in lowercase hex. A decision that doesn't carry the value for the documents
in front of the signer is no decision. Otherwise whoever controls Clikgate could send a harmless message, wait
for the approval, and offer the same request ID again with other documents.

The signer asks for a decision each time the request is offered, in one of three ways:

- **A callback** in the organisation's own code. It is given the request (`id`, `purpose`, `mode`,
  `organization_id`, `publisher`, `approver`, `info`, `documents`, `documents_sha256`) and two ready answers
  for exactly these documents, `approve()` and `refuse()`. It answers with one of them, or with
  `{"decision": "approved" | "refused", "documents_sha256", "approver"?}`, or `pending`.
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
`<base64url of canonical JSON>.<key ID>.<signature>`, signed with purpose `approval` by the first key the
request would be signed with. Clikgate stores them and sends them back but can't make or change one. A token
counts only when a key that signs the request's mode in this signer made it, and it names this request, this
mode and these documents. So a token made with the test key never counts for a Live request.

| Token | Payload | |
|---|---|---|
| state | `{"v":1,"type":"approval_state","request_id","mode","documents_sha256","held_since","notified"}` | returned as `signer_state` with a `held` answer; Clikgate sends it back when it offers the request again |
| decision | `{"v":1,"type":"approval","request_id","mode","documents_sha256","decision","approver","decided_at","expires_at"}` | made by the review page, valid for 24 hours; Clikgate offers the request again with it in `approvals` |
| link | `{"v":1,"type":"approval_link","request_id","mode","documents_sha256","expires_at"}` | in the address of the review page, valid for 168 hours |

One pass, in this order:

1. The wait began at `held_since` of a state token that counts and isn't from the future; otherwise it begins
   now. A wait longer than `timeout_hours` is refused (`approval_timed_out`).
2. Of `approvals`, in order, the first decision token that counts and hasn't expired decides: `approved` goes on
   to signing, `refused` is `refused_by_approver`.
3. The callback when there is one, else the webhook, else the links.
4. No decision: `held`, with a new state token. `retry_after` is how many seconds Clikgate waits before it
   offers the request again: 30; with links, 300 once the link is sent and 60 until then.

**Sending the link.** The link is `base_url`, then `?` (or `&` when `base_url` has a `?`), then `token=` and
the link token, percent-encoded.

- To Slack, when `slack_webhook_env` names a variable that holds an https address: `{"text": "An in-app message
  is waiting for your approval before it is signed: <name> (<mode>), published in Clikgate by <who>. Review it:
  <link>"}`. `<name>` is `info.message_name` when it is a text, else the request's ID; `<who>` is the
  publisher's email, or `API key` and the prefix. Both are Clikgate's words, and go in as **chat text**:
  control characters (U+0000 to U+001F, U+007F) and backticks become spaces, the text is cut to 120
  characters, `&`, `<` and `>` become `&amp;`, `&lt;` and `&gt;`, and the result stands between backticks (a
  text of spaces only is `-`). So nothing Clikgate reports is read as a link or a mention.
- To `notify_webhook`: `{"type": "clikgate.signing.approval_requested", "request": {…without documents},
  "review_url"}`, signed like the approval webhook with the secret named by `notify_secret_env`.
- A link counts as sent when every way that is set up answered 2xx; `notified` in the state says so. A process
  also remembers the requests and documents it sent a link for, so a request offered again without its state
  gets no second link. And a process sends at most `max_per_hour` links in an hour: a request over that waits
  without a link, and gets it when there is room.

**The review page** is served by the organisation, with the signer's own page handler, at `base_url`. It:

- accepts a link token that counts and hasn't expired, reads the request from Clikgate
  (`GET /v1/signing/requests/{id}`), and goes on only when that request has the link's ID, mode and
  `documents_sha256`. Otherwise it says the message has changed and records nothing;
- shows, read from the documents themselves and not from what Clikgate says about them: for each document its
  message ID, version, mode, apps, window and, for a preview, the phone; every key of `message` the page has
  no better way to show (format, place, timing), as it is; every text of every language; every fallback text;
  every key of the app's own texts, saying that the text itself isn't shown; every action and what it opens (a
  Clikgate link with its listed destination; a referral invite with the note that what it shares isn't
  signed); every image; the images that differ by language; and the exact text that would be signed;
- shows what Clikgate reports (the message's name, who published and approved it) apart from that, and says so;
- shows everything as text, never as markup;
- shows an image for every distinct checksum of every asset, with the densities that use it, and only after
  the bytes it fetched matched that checksum. An image is fetched only from an address that Clikgate named for
  the checksum (`info.asset_urls`, `{sha256: address}`), that reads as a web address (10.1) and whose host
  matches `approval.links.image_hosts`; at most 1,048,576 bytes each, 12 per page, PNG, WebP, JPEG or GIF;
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

Vectors: `requests.json` (`cases` named `approval.…`, `chat_texts`).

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
- **Two warnings,** each once after the line. In `automatic` mode: "Clikgate signing is in automatic mode:
  every request from Clikgate is signed without being checked. That protects you from attacks on the network,
  not from misuse of a Clikgate account or of Clikgate itself." Otherwise, while `app.paths` is empty and
  `other_paths` is `allow`: "Clikgate signing: your signing settings list no app pages, so a message may open
  any page of your app, with whatever its path holds. If a page of your app takes a value from its path (a
  recipient, an amount), list your pages under "app.paths" and set "app.other_paths: refuse"."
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
  caller: the signer must then be reachable only through that proxy.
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
`CLIKGATE_SIGNING_TRUSTED_PROXIES`, `CLIKGATE_API_KEY`, `CLIKGATE_BASE_URL` and `PORT`, and refuses to start
when it has no key or no way to receive requests. Approval links need `CLIKGATE_API_KEY`, because the review
page reads the request from Clikgate. `deploy/` holds a container image, and entry points for Google Cloud Run,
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
| show a preview on any phone but the one it names, or after its half hour | the phone is named in the signed bytes; a preview in the store app ends 30 minutes after it is signed |
| make, fake or undo a revocation | only a backup key signs one; an app never forgets one |
| get a Live message signed with a test key, or by a server that is connected with a test API key | roles (2.3); a signer takes only the modes its API key covers (section 14) |
| get something signed that the rules or the approver didn't see | the strict reader; every approval, however it arrives, names the exact documents |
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
- **keep a message showing until its signature runs out,** also after it was ended in the dashboard: at most
  `limits.max_days` (90 by default).
- **put words into a signed text through placeholder values.** Apps accept only narrow shapes (6.5): a few
  ordinary words in a name, never a number to call, an address or a built-in secret word. The settings can
  refuse placeholders.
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
  about them in a request can only add refusals. (A deep link has no such gap: a phone opens it by its path.)
- **show a signed message to other people, more often or later within its window, show it after a pause, or
  hide it;** always with the organisation's own approved words and links.
- **ask for previews.** A preview in the store app is a Live message for one paired phone and half an hour. It
  passes every rule, and in approval mode it waits for a person unless the settings turn that off
  (`approval.live_previews: false`); then whoever controls Clikgate, and gets a phone paired, can show that
  phone a message that passes the rules without anybody approving it.
- **withhold a revocation** from a phone that never received it.
- **choose which connected server gets a request.** A server that still runs older rules, or an older core, is
  the one that will be chosen (section 14).
- **learn the rules** by sending many requests, and read off each signer's mode and the name of its settings,
  which every answer and every poll carry. `limits.requests_per_hour` and the signer's own log are the brake.
- **fill an approvers' channel with requests.** A process sends at most `approval.links.max_per_hour` links an
  hour. That count, the hourly limit and the memory of links already sent are kept per process: several servers
  each have their own, and a platform that starts a fresh process for every request has none to speak of.
- **tamper with the page while keys are being created in the browser.** A key vault rules that out.

**What the text rules can't do.** They find the listed words in the listed ways of asking, however the letters
are dressed. They don't find a request that is phrased in a way the lists don't know, spelt out digit by digit,
spread over two texts or two blocks, or written in a language without lists; `blocked_words` forbids a word
whatever the sentence. The Yoruba, Hausa and Igbo lists are starter lists and need a native speaker's review. A
word that a language writes with a mark, and that is a secret word without it (Yoruba `pín`), is read as that
language's own word after that language's own request words.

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
| `fold.json`, `data.json` | the tables of sections 6.5, 8, 10 and 11 | signers; apps (the value tables of `data.json`) |
| `text.json`, `addresses.json`, `rules.json` | sections 8 to 11 | signers |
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

The keys in the vectors are made from labelled text (the seed of "ed25519 live key 1" is SHA-256 of
`clikgate signing vectors: ed25519 live key 1`); none is a real key. Their secret key text is stored in pieces
so that secret scanners don't report vector data: join the pieces to use it. `test/vectors.test.ts` in
`server/signing` is the runner to copy: it reads every section of every file.
