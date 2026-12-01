# @clikgate/signing

The Clikgate message signing core. **Your own server signs every in-app message before it can be published, and
your app shows only messages your server signed.** Clikgate stores and delivers them but has no signing key, so
not even Clikgate can add a message to your app or change one.

This package is:

- the **reference implementation** of [SPEC.md](SPEC.md), which every Clikgate server SDK follows (Node, Python,
  PHP and Laravel, Java and Spring Boot, .NET) and which the mobile SDKs check signatures against;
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
| App pages | any page, without parameters and without long numbers |
| Custom actions | none until you list them |
| Text that asks for a PIN, OTP, password, card number, CVV or BVN | refused; text that only mentions one passes |
| Phone numbers, account numbers, emails, web addresses, handles and dial codes in text | refused unless you list them |

When your server refuses a message, the person who published it sees why ("Link not on your allowed domains:
example.org").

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

## In code

```ts
import { createSigner, nodeRoute } from '@clikgate/signing';

const signer = await createSigner({ rules: './clikgate-signing.yaml' });   // keys from the environment
if (signer) {
  signer.announce('signing route');
  app.post('/clikgate/sign', nodeRoute(signer));
}
```

```ts
import { trustedKeys, verifyMessage, newAppState } from '@clikgate/signing';

// What an app does with a signed message (the mobile SDKs do this for you)
const result = verifyMessage(entry, { keys: trustedKeys(['cgpk_live_…']), mode: 'live', platform: 'ios', identifier: 'com.example.app' }, newAppState(), now);
```

## What this protects against

Someone in full control of Clikgate can't make a signature, change a word, image, link or button of a signed
message, move a message to another app or from Test to Live, show it after its end, or bring back an older
version. They could still ask your server to sign a new message as if a team member had published it: your
rules refuse harmful links, actions and requests for secrets, and **approval** puts a person from your team in
front of every message. [SPEC.md, section 19](SPEC.md#19-what-this-protects-against-and-what-it-doesnt) lists
what remains.

## Develop

```bash
npm ci
npm test                 # unit tests and the vector files
npm run vectors:check    # the vectors are what the reference produces
npm run build && node scripts/keygen-artifact.mjs --check
```

The vectors every implementation is held to are in
[`server/conformance/vectors/signing/`](../conformance/vectors/signing/); `test/vectors.test.ts` is the runner to
copy when porting.
