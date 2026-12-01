// The key vault adapters against stand-ins for the three vaults: each fake holds a real key, answers the vault's
// own REST shapes, and checks what it is sent the way the real service would.
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign as cryptoSign } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { FetchLike } from '../src/approval.js';
import { sha256 } from '../src/bytes.js';
import { canonicalize } from '../src/canonical.js';
import { SigningConfigurationError, SigningUnavailableError, createSigner } from '../src/engine.js';
import { P256_ORDER } from '../src/keys.js';
import { ecdsaRawToDer, verifyDocument } from '../src/signature.js';
import { signAwsRequest, vaultResolver } from '../src/vault/index.js';
import { NOW, ORG, key, memoryLogger, type VectorKey } from './helpers.js';

// Deterministic ECDSA over a digest, as a vault computes it (the vector builder's own helper)
const { p256SignDigest } = (await import(pathToFileURL(join(process.cwd(), '..', 'conformance', 'tools', 'signing', 'p256.mjs')).href)) as {
  p256SignDigest: (secret: Uint8Array, digest: Uint8Array, options?: { lowS?: boolean }) => Uint8Array;
};

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const EC_SPKI = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');
const spki = (item: VectorKey): Buffer => Buffer.concat([item.algorithm === 'ed25519' ? ED_SPKI : EC_SPKI, Buffer.from(item.publicKey.bytes)]);
const pem = (item: VectorKey): string => `-----BEGIN PUBLIC KEY-----\n${spki(item).toString('base64')}\n-----END PUBLIC KEY-----\n`;
const edSign = (item: VectorKey, message: Uint8Array): Uint8Array =>
  new Uint8Array(cryptoSign(null, message, createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(item.secret)]), format: 'der', type: 'pkcs8' })));
// The vaults return whichever of the two valid ECDSA forms they like: these fakes return the larger S
const ecSign = (item: VectorKey, digest: Uint8Array): Uint8Array => p256SignDigest(item.secret, digest, { lowS: false });

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

const ok = (body: unknown) => ({ status: 200, text: () => Promise.resolve(JSON.stringify(body)) });
const error = (status: number, body: unknown) => ({ status, text: () => Promise.resolve(JSON.stringify(body)) });

function fakeGcp(keys: Record<string, VectorKey>, calls: Call[], options: { wrongSigner?: VectorKey } = {}): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body });
    if (url.startsWith('http://metadata.google.internal/')) {
      return init.headers['Metadata-Flavor'] === 'Google' ? ok({ access_token: 'gcp-token-1', expires_in: 3600 }) : error(403, {});
    }
    if (init.headers.Authorization !== 'Bearer gcp-token-1') return error(401, { error: { status: 'UNAUTHENTICATED' } });
    const name = url.replace('https://cloudkms.googleapis.com/v1/', '').replace(/(\/publicKey|:asymmetricSign)$/, '');
    const item = keys[name];
    if (item === undefined) return error(403, { error: { status: 'PERMISSION_DENIED', message: 'Permission cloudkms.cryptoKeyVersions.viewPublicKey denied' } });
    if (url.endsWith('/publicKey')) return ok({ pem: pem(item), algorithm: item.algorithm === 'ed25519' ? 'EC_SIGN_ED25519' : 'EC_SIGN_P256_SHA256' });
    const body = JSON.parse(init.body ?? '{}') as { data?: string; digest?: { sha256?: string } };
    const signer = options.wrongSigner ?? item;
    if (item.algorithm === 'ed25519') {
      assert.ok(body.data !== undefined && body.digest === undefined, 'Ed25519 gets the signing input itself');
      return ok({ signature: Buffer.from(edSign(signer, Buffer.from(body.data, 'base64'))).toString('base64') });
    }
    assert.ok(body.digest?.sha256 !== undefined && body.data === undefined, 'P-256 gets a digest');
    return ok({ signature: Buffer.from(ecdsaRawToDer(ecSign(signer, Buffer.from(body.digest.sha256, 'base64')))).toString('base64') });
  };
}

function fakeAws(keys: Record<string, VectorKey>, calls: Call[], now: number): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body });
    assert.equal(url, 'https://kms.eu-west-1.amazonaws.com/');
    // The fake checks the request's signature as AWS does: by signing the same request itself
    const expected = signAwsRequest({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': init.headers['x-amz-target'] as string },
      body: init.body ?? '',
      region: 'eu-west-1',
      service: 'kms',
      credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret', sessionToken: 'session-1' },
      now,
    });
    if (init.headers.authorization !== expected.authorization || init.headers['x-amz-security-token'] !== 'session-1') return error(400, { __type: 'InvalidSignatureException' });
    const body = JSON.parse(init.body ?? '{}') as { KeyId: string; Message?: string; MessageType?: string; SigningAlgorithm?: string };
    const item = keys[body.KeyId];
    if (item === undefined) return error(400, { __type: 'NotFoundException' });
    if (init.headers['x-amz-target'] === 'TrentService.GetPublicKey') {
      return ok({ PublicKey: spki(item).toString('base64'), KeySpec: item.algorithm === 'ed25519' ? 'ECC_NIST_EDWARDS25519' : 'ECC_NIST_P256', KeyUsage: 'SIGN_VERIFY' });
    }
    const message = Buffer.from(body.Message ?? '', 'base64');
    if (item.algorithm === 'ed25519') {
      assert.deepEqual([body.MessageType, body.SigningAlgorithm], ['RAW', 'ED25519_SHA_512']);
      assert.ok(message.length <= 4096);
      return ok({ Signature: Buffer.from(edSign(item, message)).toString('base64') });
    }
    assert.deepEqual([body.MessageType, body.SigningAlgorithm, message.length], ['DIGEST', 'ECDSA_SHA_256', 32]);
    return ok({ Signature: Buffer.from(ecdsaRawToDer(ecSign(item, message))).toString('base64') });
  };
}

function fakeAzure(keys: Record<string, VectorKey>, calls: Call[]): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body });
    if (url.startsWith('http://identity.local/token')) {
      assert.equal(init.headers['X-IDENTITY-HEADER'], 'identity-secret');
      assert.ok(url.includes('resource=https%3A%2F%2Fvault.azure.net'));
      return ok({ access_token: 'azure-token-1', expires_on: String(NOW + 3600) });
    }
    if (init.headers.Authorization !== 'Bearer azure-token-1') return error(401, { error: { code: 'Unauthorized' } });
    const match = /^https:\/\/payease\.vault\.azure\.net\/keys\/([^/]+)\/([0-9a-f]{32})(\/sign)?\?api-version=7\.4$/.exec(url);
    const item = match === null ? undefined : keys[match[1] as string];
    if (match === null || item === undefined) return error(404, { error: { code: 'KeyNotFound' } });
    if (match[3] === undefined) {
      const bytes = Buffer.from(item.publicKey.bytes);
      return ok({ key: { kid: url, kty: 'EC', crv: 'P-256', x: bytes.subarray(0, 32).toString('base64url'), y: bytes.subarray(32).toString('base64url') } });
    }
    const body = JSON.parse(init.body ?? '{}') as { alg: string; value: string };
    assert.equal(body.alg, 'ES256');
    return ok({ value: Buffer.from(ecSign(item, Buffer.from(body.value, 'base64url'))).toString('base64url') });
  };
}

const document = canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version: 1, variant: null, preview: false, not_before: null, not_after: NOW + 86400, message: { schema_version: 1 } });
const request = { protocol: 1, id: 'sgr_1', purpose: 'publish', organization_id: ORG, mode: 'live', created_at: NOW, expires_at: NOW + 900, publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents: [document] };
const isLowS = (sig: string): boolean => BigInt(`0x${Buffer.from(sig, 'base64url').subarray(32).toString('hex')}`) <= P256_ORDER >> 1n;

const GCP = 'projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys';
const AWS_ID = '1234abcd-12ab-34cd-56ef-1234567890ab';
const AZURE_VERSION = '0123456789abcdef0123456789abcdef';

for (const algorithm of ['ed25519', 'p256'] as const) {
  test(`Google Cloud KMS signs with a ${algorithm} key that never leaves it`, async () => {
    const main = key(`${algorithm} live key 1`);
    const spare = key(`${algorithm} backup key 1`);
    const calls: Call[] = [];
    const fetch = fakeGcp({ [`${GCP}/live/cryptoKeyVersions/1`]: main, [`${GCP}/backup/cryptoKeyVersions/2`]: spare }, calls);
    const signer = await createSigner({ key: `gcp-kms://${GCP}/live`, backupKey: `gcp-kms://${GCP}/backup/cryptoKeyVersions/2`, vault: vaultResolver({ fetch, env: {}, now: () => NOW * 1000 }), env: {}, now: () => NOW * 1000, logger: memoryLogger() });
    assert.ok(signer);
    assert.deepEqual(signer.status().keys.map((item) => [item.key_id, item.role, item.source]), [[main.publicKey.keyId, 'live', 'gcp-kms'], [spare.publicKey.keyId, 'backup', 'gcp-kms']]);
    const response = await signer.handle(request);
    assert.equal(response.status, 'signed');
    if (response.status !== 'signed') return;
    const [first, second] = response.signatures[0] as [{ kid: string; sig: string }, { kid: string; sig: string }];
    assert.ok(verifyDocument(main.publicKey, 'inapp-message', utf8(document), first));
    assert.ok(verifyDocument(spare.publicKey, 'inapp-message', utf8(document), second));
    if (algorithm === 'p256') assert.ok(isLowS(first.sig) && isLowS(second.sig), 'the vault answered with the larger S; the signer writes the smaller');
    await signer.handle({ ...request, id: 'sgr_2' });
    assert.equal(calls.filter((call) => call.url.includes('metadata.google.internal')).length, 1, 'one token for all of it');
    // The vault saw a digest or the short signing input, never the message
    assert.ok(calls.every((call) => !(call.body ?? '').includes('inapp_message')));
  });

  test(`AWS KMS signs with a ${algorithm} key, each call signed with Signature Version 4`, async () => {
    const main = key(`${algorithm} live key 1`);
    const calls: Call[] = [];
    const env = { AWS_ACCESS_KEY_ID: 'AKIDTEST', AWS_SECRET_ACCESS_KEY: 'test-secret', AWS_SESSION_TOKEN: 'session-1' };
    const fetch = fakeAws({ [AWS_ID]: main, [`arn:aws:kms:eu-west-1:123456789012:key/${AWS_ID}`]: main }, calls, NOW * 1000);
    for (const reference of [`aws-kms://eu-west-1/${AWS_ID}`, `aws-kms://arn:aws:kms:eu-west-1:123456789012:key/${AWS_ID}`]) {
      const signer = await createSigner({ key: reference, vault: vaultResolver({ fetch, env, now: () => NOW * 1000 }), env: {}, now: () => NOW * 1000, logger: memoryLogger() });
      assert.ok(signer);
      assert.equal(signer.status().keys[0]?.source, 'aws-kms');
      const response = await signer.handle(request);
      assert.equal(response.status, 'signed');
      if (response.status === 'signed') {
        const signature = response.signatures[0]?.[0] as { kid: string; sig: string };
        assert.ok(verifyDocument(main.publicKey, 'inapp-message', utf8(document), signature));
        if (algorithm === 'p256') assert.ok(isLowS(signature.sig));
      }
    }
    assert.ok(calls.every((call) => !JSON.stringify(call).includes('test-secret')), 'the secret access key never travels');
  });
}

test('Azure Key Vault signs with a P-256 key through the managed identity', async () => {
  const main = key('p256 live key 1');
  const calls: Call[] = [];
  const env = { IDENTITY_ENDPOINT: 'http://identity.local/token', IDENTITY_HEADER: 'identity-secret' };
  const fetch = fakeAzure({ 'clikgate-live': main }, calls);
  for (const reference of [`azure-kv://payease.vault.azure.net/keys/clikgate-live/${AZURE_VERSION}`, `azure-kv://payease/clikgate-live/${AZURE_VERSION}`]) {
    const signer = await createSigner({ key: reference, vault: vaultResolver({ fetch, env, now: () => NOW * 1000 }), env: {}, now: () => NOW * 1000, logger: memoryLogger() });
    const response = await signer?.handle(request);
    assert.equal(response?.status, 'signed');
    if (response?.status === 'signed') {
      const signature = response.signatures[0]?.[0] as { kid: string; sig: string };
      assert.ok(verifyDocument(main.publicKey, 'inapp-message', utf8(document), signature) && isLowS(signature.sig));
    }
  }
  const signCall = calls.find((call) => call.url.includes('/sign?'));
  assert.equal(Buffer.from((JSON.parse(signCall?.body ?? '{}') as { value: string }).value, 'base64url').length, 32, 'the vault is sent a SHA-256 digest');
});

test('a vault problem at start is a configuration error that names the reason and no credential', async () => {
  const calls: Call[] = [];
  const fetch = fakeGcp({}, calls);
  await assert.rejects(
    createSigner({ key: `gcp-kms://${GCP}/live`, vault: vaultResolver({ fetch, env: {}, now: () => NOW * 1000 }), env: {}, logger: memoryLogger() }),
    (problem: unknown) => problem instanceof SigningConfigurationError && problem.code === 'signing_vault_unavailable' && problem.message.includes('PERMISSION_DENIED') && !problem.message.includes('gcp-token-1'),
  );
  for (const reference of ['gcp-kms://projects/payease/cryptoKeys/live', 'aws-kms://nowhere', 'azure-kv://payease/key']) {
    await assert.rejects(createSigner({ key: reference, vault: vaultResolver({ fetch, env: {} }), env: {}, logger: memoryLogger() }), (problem: unknown) => problem instanceof SigningConfigurationError && problem.code === 'signing_vault_unavailable');
  }
});

test('the key in the vault must be one of public_keys in the settings file', async () => {
  const main = key('ed25519 live key 1');
  const fetch = fakeGcp({ [`${GCP}/live/cryptoKeyVersions/1`]: main }, []);
  const vault = vaultResolver({ fetch, env: {}, now: () => NOW * 1000 });
  const settings = (listed: string) => `keys:\n  live: gcp-kms://${GCP}/live\npublic_keys: [${listed}]\n`;
  const readFile = (path: string): string => (path === 'good.yaml' ? settings(main.publicKey.text) : settings(key('ed25519 live key 2').publicKey.text));
  const good = await createSigner({ rules: 'good.yaml', readFile, vault, env: {}, logger: memoryLogger() });
  assert.equal(good?.status().keys_from, 'the settings file');
  await assert.rejects(createSigner({ rules: 'wrong.yaml', readFile, vault, env: {}, logger: memoryLogger() }), (problem: unknown) => problem instanceof SigningConfigurationError && problem.code === 'signing_key_not_listed');
});

test('a vault that answers with another key\'s signature, or is down, never yields a signed answer', async () => {
  const main = key('ed25519 live key 1');
  const calls: Call[] = [];
  const lying = fakeGcp({ [`${GCP}/live/cryptoKeyVersions/1`]: main }, calls, { wrongSigner: key('ed25519 live key 2') });
  const logger = memoryLogger();
  const signer = await createSigner({ key: `gcp-kms://${GCP}/live`, vault: vaultResolver({ fetch: lying, env: {}, now: () => NOW * 1000 }), env: {}, now: () => NOW * 1000, logger });
  await assert.rejects(signer?.handle(request) ?? Promise.resolve(), SigningUnavailableError);
  assert.ok(logger.lines.some((line) => line.code === 'signing_failed' && line.level === 'error'));
  let down = false;
  const flaky: FetchLike = (url, init) => (down && url.includes(':asymmetricSign') ? Promise.resolve(error(503, { error: { status: 'UNAVAILABLE' } })) : fakeGcp({ [`${GCP}/live/cryptoKeyVersions/1`]: main }, calls)(url, init));
  const second = await createSigner({ key: `gcp-kms://${GCP}/live`, vault: vaultResolver({ fetch: flaky, env: {}, now: () => NOW * 1000 }), env: {}, now: () => NOW * 1000, logger: memoryLogger() });
  down = true;
  await assert.rejects(second?.handle(request) ?? Promise.resolve(), SigningUnavailableError);
  down = false;
  assert.equal((await second?.handle(request))?.status, 'signed');
});

test('public keys are read from what the vaults return', () => {
  const ed = key('ed25519 live key 1');
  const ec = key('p256 live key 1');
  for (const item of [ed, ec]) {
    const object = createPublicKey({ key: spki(item), format: 'der', type: 'spki' });
    assert.equal(object.asymmetricKeyType, item.algorithm === 'ed25519' ? 'ed25519' : 'ec');
  }
  assert.equal(sha256(utf8('')).length, 32);
});

test('AWS: a web identity token is sent in a body, never in an address, and each region has its own domain', async () => {
  const { awsCredentials, awsKmsKey } = await import('../src/vault/aws.js');
  const calls: Array<{ url: string; method: string; body: string }> = [];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, method: init.method, body: init.body ?? '' });
    return Promise.resolve({
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ AssumeRoleWithWebIdentityResponse: { AssumeRoleWithWebIdentityResult: { Credentials: { AccessKeyId: 'AKIDEXAMPLE', SecretAccessKey: 'secret', SessionToken: 'session', Expiration: NOW + 3600 } } } })),
    });
  };
  const env = { AWS_WEB_IDENTITY_TOKEN_FILE: '/var/run/token', AWS_ROLE_ARN: 'arn:aws:iam::123456789012:role/clikgate-signer' };
  const seams = { fetch, env, now: () => NOW * 1000, readFile: () => 'the-web-identity-token\n' };
  assert.equal((await awsCredentials(seams, 'eu-west-1')()).accessKeyId, 'AKIDEXAMPLE');
  assert.equal((await awsCredentials(seams, 'cn-north-1')()).accessKeyId, 'AKIDEXAMPLE');
  assert.deepEqual(calls.map((call) => [call.method, call.url]), [['POST', 'https://sts.eu-west-1.amazonaws.com/'], ['POST', 'https://sts.cn-north-1.amazonaws.com.cn/']]);
  assert.ok(calls.every((call) => call.body.includes('WebIdentityToken=the-web-identity-token') && !call.url.includes('token')));
  // A KMS endpoint of one's own is https
  await assert.rejects(awsKmsKey({ region: 'eu-west-1', keyId: 'k', partition: 'aws' }, 'live', { ...seams, env: { AWS_ENDPOINT_URL_KMS: 'http://kms.payease.internal/' } }), /AWS_ENDPOINT_URL_KMS must be an https address/);
});
