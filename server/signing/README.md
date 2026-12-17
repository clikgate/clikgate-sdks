# @clikgate/signing

The Clikgate message signing core. **Your own server signs every in-app message before it can be published, and
your app shows only messages your server signed.** Clikgate stores and delivers them but has no signing key, so
not even Clikgate can add a message to your app or change one.

This package is:

- the **reference implementation** of [SPEC.md](SPEC.md), which every Clikgate server SDK follows (Node, Python,
  PHP and Laravel, Java and Spring Boot, .NET, Go) and which the mobile SDKs check signatures against;
- the **standalone Clikgate Signing Service**, for backends without a Clikgate server SDK and for teams that keep
  signing apart from their main servers;
- the **browser module** that creates signing keys in your own browser.

No runtime dependencies. Node 18 or later. MIT.

Most backends don't use this package directly: a Clikgate server SDK turns signing on by itself when
`CLIKGATE_SIGNING_KEY` is set. Read on if you run the standalone service or want to see exactly what signs.

## Keys

You create three keys: a **live** key, a **backup** key (kept somewhere separate, for the day the live key is
lost or exposed) and a **test** key. Clikgate never has them.

- **In the dashboard** (Settings › In-app messages › Signing › Create signing keys): the keys are made in your
  browser, shown once, and only their public halves are sent to Clikgate.
- **In your key vault** (Google Cloud KMS, AWS KMS, Azure Key Vault): `npx @clikgate/setup signing init --vault`.
  The keys can't be copied out, even if a server is broken into.

A secret key looks like `cgsk_live_…`, a public key like `cgpk_live_…`. Public keys go into your app
(`Clikgate.configure(signingKeys: [...])`) and into the dashboard. A key vault key is used through its reference
(`gcp-kms://…`, `aws-kms://…`, `azure-kv://…`) wherever a secret key would be.

## The standalone service

```bash
docker build -f server/signing/deploy/Dockerfile -t clikgate-signing server/signing
docker run --rm -p 8080:8080 \
  -e CLIKGATE_SIGNING_KEY -e CLIKGATE_SIGNING_BACKUP_KEY -e CLIKGATE_SIGNING_TEST_KEY \
  -e CLIKGATE_SIGNING_REQUEST_KEY \
  -v "$PWD/clikgate-signing.yaml:/config/clikgate-signing.yaml:ro" -e CLIKGATE_SIGNING_RULES=/config/clikgate-signing.yaml \
  clikgate-signing
```

| Variable | |
|---|---|
| `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY` | secret keys or key vault references |
| `CLIKGATE_SIGNING_RULES` | the path of your settings file; without it the built-in rules apply |
| `CLIKGATE_SIGNING_REQUEST_KEY` | the request key from the dashboard: Clikgate calls `POST /sign` with it |
| `CLIKGATE_SIGNING_ALLOWED_IPS`, `CLIKGATE_SIGNING_TRUSTED_PROXIES` | optional: answer only Clikgate's published addresses |
| `CLIKGATE_API_KEY` | instead of a request key: the service connects out to Clikgate, and needs no inbound traffic |
| `PORT` | default 8080 |

[`deploy/`](deploy/) has the container image, Google Cloud Run (`cloud-run.yaml`), AWS Lambda (`aws-lambda/`),
Azure Functions (`azure-functions/`) and a starter settings file (`clikgate-signing.yaml`).

When it starts, the service prints one line that says signing is on and which keys and rules are loaded. Keys
appear as key IDs, never as keys:

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), no backup key, test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules built-in; mode rules; signing route
```

## Your rules

Your settings file says what your server will sign. With no file, the built-in rules apply:

| | Built-in |
|---|---|
| Web pages a button may open | none until you list your domains |
| Links on a domain that Clikgate serves (`ciz.to`, your own link domain) | only as a Clikgate link button, so that where the link leads is signed with the message. A page of your app may also be written as its app link there, once you list the domain and the page: phones open the page by its path and ask nobody where the address leads |
| App pages | any page, without parameters and without long numbers |
| Custom actions | none until you list them |
| Text that asks for a PIN, OTP, password, card number, CVV or BVN | refused in the ways letters are usually dressed (accents, look-alike letters, split words, hidden marks) and in the order a phone shows the words; text that only mentions one passes. No list of words catches every phrasing: see below |
| Phone numbers, account numbers, emails, web addresses, handles and dial codes in text | refused unless you list them |
| Placeholders (a name, an amount that Clikgate fills in when a message is delivered) | allowed as words of their own. Every text is read as a phone shows it, with a placeholder taken for whatever a phone may be given |
| Texts built into your app that a message shows by their key | none until you list the keys |
| How long one signature lets a message show | 90 days, and it is made at most 30 days before the message starts; Clikgate asks again before they are over |

When your server refuses a message, the person who published it sees why ("Link not on your allowed domains:
example.org").

List only domains whose pages you serve yourself under `web.domains`; your Clikgate link domains go under
`web.link_domains`. With a wildcard among your web domains (`"*.example.com"`) the file must say which domains
those are, if only `link_domains: []`. If any page of your app takes a value from its path (`/pay/ada`, `/send/ada/5000`), list
your pages under `app.paths` and set `app.other_paths: refuse`: no rule can tell such a page from any other, and
the service says so when it starts.

Three modes:

- **`rules`** (the default): check, then sign.
- **`approval`**: check, then wait until a person in your own system approves. Recommended for banks, lenders
  and other financial services.
- **`automatic`**: sign every request without checking it. That protects you from attacks on the network, not
  from misuse of a Clikgate account or of Clikgate itself.

To forbid words altogether, whatever the sentence:

```yaml
text:
  blocked_words: [pin, otp, password]
```

### Approval

Your people can be asked in three ways: your own code (`approve`), a webhook to your approval tool, or a link
to a review page that you serve.

- **An answer counts only for the exact content it names.** Every request carries `documents_sha256`. Keep
  what a person approved by that value, never by the request's ID alone, and answer with the value you kept:
  `request.approve(storedHash)` in code, `{"decision": "approved", "documents_sha256": "…"}` from a webhook.
  The answer counts when it is the hash of the documents in front of your server; the bare word "approved" is
  not an answer.
- **The review page shows what a phone shows:** the layout block by block, each block with its words in every
  language, its image and what a tap on it does; every text as a phone draws it, with its fallback texts
  filled in and in the order a phone shows its words; the apps, the dates, and the exact text that would be
  signed. When something can't be shown, it offers no approval. Images are fetched only from the hosts you
  list (`approval.links.image_hosts`).
- **A preview waits like a message, and loses nothing by waiting:** your server writes a preview's end when it
  signs it, half an hour from then.
- **Serve the review page behind your own sign-in.** The link is all a person needs to decide for as long as it
  is valid. Pass who is signed in to the page, and the decision carries that name.

## In code

```ts
import { createSigner, nodeRoute } from '@clikgate/signing';

const signer = await createSigner({ rules: './clikgate-signing.yaml' });   // keys from the environment
signer?.announce('signing route');
app.post('/clikgate/sign', nodeRoute(signer));   // without keys the route answers 503 signing_off
```

A signer never shows a key: `console.log(signer)` and `JSON.stringify(signer)` give key IDs, the mode and the
rules, and every configuration error has anything that could be a key taken out of it.

```ts
import { trustedKeys, verifyMessage, newAppState } from '@clikgate/signing';

// What an app does with a signed message (the mobile SDKs do this for you)
const result = verifyMessage(entry, { keys: trustedKeys(['cgpk_live_…']), mode: 'live', platform: 'ios', identifier: 'com.example.app' }, newAppState(), now);
```

## What this protects against

Someone in full control of Clikgate can't make a signature, change a word, image, link or button of a signed
message, move a signed message to another app or from Test to Live, show it after its end, or bring back an
older version.

They could still **ask your server to sign something new**, as if a team member had published it: a new
message, or one that already passed, again, for more apps or for longer. Your rules bound what any message can
say and open (harmful links, actions, requests for secrets, contact details) and how long one signature lasts;
**approval** puts a person from your team in front of every message.

Two things to know about text. The text rules work from lists of words: they find the listed ways of asking
for the listed secrets, and no list holds every phrasing or every language. And values that Clikgate fills in
when a message is delivered (a name, an amount) are not signed: apps accept them only in narrow shapes, and
your server reads every text with a placeholder taken for the worst a phone may be given, but a campaign name
of a few ordinary words is still words of Clikgate's choosing. If that is more than you can accept, remove the
names from `text.placeholders`.
[SPEC.md, section 19](SPEC.md#19-what-this-protects-against-and-what-it-doesnt) lists everything that remains.

Every server that holds your live key must run the same settings and the same version: whoever controls
Clikgate chooses which of them is asked.

## Develop

```bash
npm ci
npm test                 # unit tests and the vector files
npm run vectors:check    # the vectors are what the reference produces
npm run build && node scripts/keygen-artifact.mjs --check
node scripts/run-tests.mjs --compile-only && node ../conformance/tools/signing/check-edges.mjs   # the vectors pin every edge (a few minutes)
```

The text rules never ask the runtime about Unicode: folding, look-alikes and letter classes come from fixed
tables (`src/unicode-data.ts`, `src/tlds.ts`), made once by
`server/conformance/tools/signing/build-unicode-tables.mjs` from the Unicode Character Database and the list of
top-level domains, and shipped to every port as `fold.json` and `data.json`.

The vectors every implementation is held to are in
[`server/conformance/vectors/signing/`](../conformance/vectors/signing/); `test/vectors.test.ts` is the runner to
copy when porting.
