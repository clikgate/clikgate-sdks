// Runs every vector file against the core, the way a port does: this is the runner to copy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CanonicalError,
  KeyError,
  RulesError,
  SigningWorker,
  acceptPlaceholderValue,
  acceptRevocation,
  addressAllowed,
  backoffMs,
  blockedWords,
  canonicalize,
  checkMessage,
  checkRequestSignature,
  clientAddress,
  contactAllowances,
  contactDetails,
  createSigner,
  documentsDigest,
  domainAllowed,
  ecdsaDerToRaw,
  fold,
  isCanonicalNumber,
  loadRules,
  lowS,
  makePublicKey,
  makeSecretKey,
  formatSecretKey,
  newAppState,
  parseCanonical,
  parsePublicKey,
  parseRules,
  parseSecretKey,
  pathParameters,
  placeholdersIn,
  publicKeyOf,
  readActionPattern,
  readAddressRange,
  readAppLink,
  readAppPath,
  readDomainPattern,
  readMessageDocument,
  readPathPattern,
  readRevocationNotice,
  readSetupCheck,
  readVaultReference,
  readWebAddress,
  routeHandler,
  schemeOf,
  secretRequestRules,
  secretRequests,
  signAwsRequest,
  signDocument,
  signingInput,
  trustedKeys,
  verifyDocument,
  verifyManifest,
  verifyMessage,
  wordList,
  type CanonicalValue,
} from '../src/index.js';
import { encodeSigningKey, readPublicKey } from '../src/browser/keygen.js';
import { KEYS, key, vectors } from './helpers.js';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const fromHex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** {"$decimal": "1.5"} back to the number it stands for. */
function decode(value: any): CanonicalValue {
  if (Array.isArray(value)) return value.map(decode);
  if (typeof value === 'object' && value !== null) {
    if (typeof value.$decimal === 'string') return Number(value.$decimal);
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, decode(item)]));
  }
  return value as CanonicalValue;
}
const codeOf = (run: () => unknown): string => {
  try {
    run();
    return 'accepted';
  } catch (error) {
    return error instanceof CanonicalError || error instanceof KeyError ? error.code : 'threw';
  }
};

test('canonical.json', () => {
  const file = vectors('canonical.json');
  for (const item of file.valid) {
    assert.equal(canonicalize(decode(item.value)), item.text, item.name);
    assert.deepEqual(plain(parseCanonical(item.text)), plain(decode(item.value)), item.name);
    assert.deepEqual(plain(parseCanonical(utf8(item.text))), plain(decode(item.value)), item.name);
  }
  for (const item of file.invalid) assert.equal(codeOf(() => parseCanonical(item.text)), item.error, item.name);
  for (const item of file.invalid_bytes) assert.equal(codeOf(() => parseCanonical(new Uint8Array(Buffer.from(item.bytes_base64, 'base64')))), item.error, item.name);
  for (const item of file.sizes) assert.equal(codeOf(() => parseCanonical(`"${item.unit.repeat(item.times)}"`)), item.error ?? 'accepted', item.name);
  for (const item of file.numbers) assert.equal(isCanonicalNumber(item.literal), item.canonical, item.literal);
  const special: Record<string, number> = { NaN: Number.NaN, Infinity: Number.POSITIVE_INFINITY, '-0': -0, '0.30000000000000004': 0.1 + 0.2, '9007199254740992': 9007199254740992 };
  for (const item of file.writer_refuses) {
    const value = typeof item.value === 'string' ? item.value : special[item.value.$special];
    assert.equal(codeOf(() => canonicalize({ value })), item.error, item.name);
  }
});

test('keys.json', () => {
  const file = vectors('keys.json');
  for (const item of file.keys) {
    const secret = makeSecretKey(item.role, item.algorithm, fromHex(item.secret_hex));
    const text = item.secret_parts.join('');
    assert.match(text, new RegExp(`^${file.secret_scanning_pattern}$`), item.name);
    assert.equal(formatSecretKey(secret), text, item.name);
    assert.deepEqual(parseSecretKey(text), secret, item.name);
    const publicKey = publicKeyOf(secret);
    assert.equal(hex(publicKey.bytes), item.public_hex, item.name);
    assert.equal(publicKey.text, item.public, item.name);
    assert.equal(publicKey.keyId, item.key_id, item.name);
    assert.deepEqual(parsePublicKey(item.public), makePublicKey(item.role, item.algorithm, fromHex(item.public_hex)), item.name);
  }
  for (const item of file.invalid_secret) assert.equal(codeOf(() => parseSecretKey(item.text_parts.join(''))), item.error, item.name);
  for (const item of file.invalid_public) assert.equal(codeOf(() => parsePublicKey(item.text_parts.join(''))), item.error, item.name);
});

test('signatures.json', async () => {
  const file = vectors('signatures.json');
  for (const item of file.signing_inputs) {
    assert.equal(Buffer.from(signingInput(item.purpose, item.key_id, utf8(item.document))).toString('utf8'), item.signing_input);
  }
  for (const item of file.signed) {
    const made = await signDocument(key(item.key).signingKey, item.purpose, utf8(item.document));
    if (item.deterministic) assert.deepEqual(made, item.signature, item.key);
    assert.equal(verifyDocument(key(item.key).publicKey, item.purpose, utf8(item.document), made), true, item.key);
    assert.equal(verifyDocument(key(item.key).publicKey, item.purpose, utf8(item.document), item.signature), true, item.key);
  }
  for (const item of file.verify) assert.equal(verifyDocument(parsePublicKey(item.public_key), item.purpose, utf8(item.document), item.signature), item.valid, item.name);
  for (const item of file.ecdsa_der) {
    const raw = ecdsaDerToRaw(fromHex(item.der_hex));
    assert.equal(raw === null ? null : hex(raw), item.raw_hex, item.name);
  }
  for (const item of file.low_s) assert.equal(hex(lowS(fromHex(item.signature_hex))), item.low_s_hex);
});

test('documents.json', () => {
  const file = vectors('documents.json');
  for (const item of file.messages) {
    assert.equal(canonicalize(decode(item.document)), item.text, item.name);
    assert.equal(readMessageDocument(item.text).ok, true, item.name);
  }
  for (const item of file.invalid_messages) {
    const read = readMessageDocument(item.text);
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  for (const item of file.revocations) {
    const read = readRevocationNotice(item.text);
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  for (const item of file.setup_checks) {
    const read = readSetupCheck(item.text);
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  for (const item of file.digests) assert.equal(documentsDigest(item.documents), item.documents_sha256);
});

test('browser-keygen.json', async () => {
  const file = vectors('browser-keygen.json');
  for (const item of file.encode) {
    const made = await encodeSigningKey(item.role, item.algorithm, fromHex(item.secret_hex), fromHex(item.public_hex));
    assert.deepEqual([made.secret, made.public, made.keyId], [item.secret_parts.join(''), item.public, item.key_id]);
  }
  for (const item of file.read_public_key) {
    const read = await readPublicKey(item.text_parts.join(''));
    assert.deepEqual(read === null ? null : { role: read.role, algorithm: read.algorithm, key_id: read.keyId }, item.result, item.name);
  }
});

test('text.json', () => {
  const file = vectors('text.json');
  for (const item of file.fold) assert.equal(fold(item.text), item.folded);
  const everything = secretRequestRules(vectors('data.json').request_languages);
  const none = wordList([], []);
  for (const item of file.secret_requests) assert.deepEqual(secretRequests(item.text, everything, none), item.found, item.text);
  for (const item of file.secret_requests_tuned) {
    assert.deepEqual(secretRequests(item.text, secretRequestRules(item.languages, item.secret_words, item.request_words), wordList([], item.allowed_phrases)), item.found, item.name);
  }
  for (const item of file.blocked_words) assert.deepEqual(blockedWords(item.text, wordList(item.blocked_words, item.allowed_phrases)), item.found, item.text);
  for (const item of file.contact_details) assert.deepEqual(contactDetails(item.text, contactAllowances(item.allow, item.domains)), item.found, item.text);
  for (const item of file.placeholders) assert.deepEqual(placeholdersIn(item.text), item.found);
});

test('addresses.json', () => {
  const file = vectors('addresses.json');
  for (const item of file.web) {
    const read = readWebAddress(item.address);
    assert.deepEqual(read.ok ? read.value : read.problem, item.read ?? item.problem, item.address);
  }
  for (const item of file.app_paths) {
    const read = readAppPath(item.path);
    assert.deepEqual(read.ok ? read.value : read.problem, item.read ?? item.problem, item.path);
  }
  for (const item of file.app_links) {
    assert.equal(schemeOf(item.link), item.scheme, item.link);
    const read = readAppLink(item.link);
    assert.deepEqual(read.ok ? read.value : read.problem, item.read ?? item.problem, item.link);
  }
  const domains = file.domain_patterns.map((item: string) => readDomainPattern(item));
  for (const item of file.domains) assert.equal(domainAllowed(item.host, domains), item.allowed, item.host);
  for (const item of file.invalid_domain_patterns) assert.equal(readDomainPattern(item), null, item);
  const patterns = file.path_patterns.map((item: string) => readPathPattern(item));
  for (const item of file.path_matches) {
    const read = readAppPath(item.path);
    assert.ok(read.ok);
    assert.deepEqual(pathParameters(read.value.segments, patterns), item.parameters, item.path);
  }
  for (const item of file.invalid_path_patterns) assert.equal(readPathPattern(item), null, item);
  for (const item of file.action_patterns) assert.deepEqual(readActionPattern(item.pattern), item.read, item.pattern);
});

test('rules.json', () => {
  const file = vectors('rules.json');
  for (const item of file.settings) assert.doesNotThrow(() => parseRules(item.yaml), item.name);
  for (const item of file.invalid_settings) {
    const yaml = item.yaml ?? item.yaml_parts.join('');
    assert.throws(
      () => parseRules(yaml),
      (error: unknown) => error instanceof RulesError && error.line === item.error.line && error.message === item.error.message,
      item.name,
    );
  }
  for (const item of file.checks) {
    const read = readMessageDocument(item.document);
    assert.ok(read.ok, item.name);
    const rules = item.settings === null ? loadRules(null) : parseRules(item.settings);
    assert.deepEqual(plain(checkMessage(read.document, rules, 0, item.enforce)), item.reasons, item.name);
  }
});

test('requests.json', async () => {
  const file = vectors('requests.json');
  for (const item of file.cases) {
    const pick = (names: string[]) => names.map((name) => key(name).signingKey);
    const signer = await createSigner({
      key: pick(item.signer.key),
      backupKey: pick(item.signer.backup_key),
      testKey: pick(item.signer.test_key),
      ...(item.signer.settings === null ? {} : { rules: parseRules(item.signer.settings) }),
      ...(item.signer.approve === null ? {} : { approve: () => item.signer.approve }),
      now: () => item.signer.now * 1000,
      env: {},
      logger: { warn() {}, error() {} },
      sdk: 'vectors',
    });
    assert.ok(signer !== null, item.name);
    signer.noteRevoked(item.signer.revoked_key_ids);
    for (let i = 0; i < item.signer.earlier_requests; i += 1) await signer.handle(item.request);
    const response = plain(await signer.handle(item.request)) as any;
    if (item.deterministic) {
      assert.deepEqual(response, item.response, item.name);
    } else {
      // ECDSA: the signatures differ every time; everything else is the same, and both sets verify
      assert.deepEqual({ ...response, signatures: null }, { ...item.response, signatures: null }, item.name);
      for (const signatures of [response.signatures, item.response.signatures]) {
        signatures.forEach((list: any[], index: number) => {
          for (const signature of list) {
            const publicKey = signer.publicKeys().find((candidate) => candidate.keyId === signature.kid);
            assert.ok(publicKey !== undefined && verifyDocument(publicKey, 'inapp-message', utf8(item.request.documents[index]), signature), item.name);
          }
        });
      }
    }
  }
  for (const item of file.startup_lines) {
    const pick = (names: string[]) => names.map((name) => key(name).signingKey);
    const signer = await createSigner({ key: pick(item.signer.key), backupKey: pick(item.signer.backup_key), testKey: pick(item.signer.test_key), ...(item.signer.settings === null ? {} : { rules: parseRules(item.signer.settings) }), env: {}, logger: { warn() {}, error() {} } });
    assert.equal(signer?.startupLine(item.transport ?? undefined), item.line);
  }
  for (const item of file.route_signatures) assert.equal(checkRequestSignature(utf8(item.body), item.header, item.request_key, item.now), item.problem, item.name);
  const base = { key: [key('ed25519 live key 1').signingKey], now: () => file.now * 1000, env: {}, logger: { warn() {}, error() {} }, sdk: 'vectors' };
  const routes: Record<string, Awaited<ReturnType<typeof createSigner>>> = {
    open: await createSigner({ ...base, requestKey: file.route_request_key }),
    address_list: await createSigner({ ...base, requestKey: file.route_request_key, allowedIps: ['203.0.113.0/24', '2001:db8::/32'], trustedProxies: 1 }),
    no_request_key: await createSigner(base),
  };
  for (const item of file.route) {
    const signer = routes[item.route];
    assert.ok(signer);
    const answer = await routeHandler(signer)({ method: item.request.method, headers: item.request.headers, body: utf8(item.request.body), remoteAddress: item.request.remote_address });
    const body = JSON.parse(answer.body);
    assert.deepEqual([answer.status, body.error?.code ?? null, answer.status === 200 ? body.status : null], [item.status, item.error, item.response_status], item.name);
    assert.equal(answer.headers['Cache-Control'], 'no-store');
  }
  const ranges = file.address_ranges.map((item: string) => readAddressRange(item));
  for (const item of file.addresses) assert.equal(addressAllowed(item.address, ranges), item.allowed, item.address);
  for (const item of file.invalid_address_ranges) assert.equal(readAddressRange(item), null, item);
  for (const item of file.client_addresses) assert.equal(clientAddress(item.remote_address, item.forwarded_for ?? undefined, item.trusted_proxies), item.address);
});

const stateOf = (state: { revoked_key_ids: string[]; versions: Record<string, number> }) => {
  const made = newAppState();
  for (const id of state.revoked_key_ids) made.revoked.add(id);
  for (const [id, version] of Object.entries(state.versions)) made.versions.set(id, version);
  return made;
};
const stateAs = (state: ReturnType<typeof newAppState>) => ({ revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) });
const resultAs = (result: ReturnType<typeof verifyMessage>) => (result.ok ? { ok: true, key_id: result.keyId } : { ok: false, failure: result.failure });

test('verification.json and revocations.json', () => {
  const file = vectors('verification.json');
  for (const item of file.cases) {
    const state = stateOf(item.state);
    const app = { keys: trustedKeys(item.app.signing_keys), mode: item.app.mode, platform: item.app.platform, identifier: item.app.identifier };
    assert.deepEqual(resultAs(verifyMessage(item.entry, app, state, item.now, { paired: item.paired })), item.result, item.name);
    assert.deepEqual(stateAs(state), item.state_after, item.name);
  }
  const app = { keys: trustedKeys(['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'].map((name) => key(name).publicKey.text)), mode: 'live' as const, platform: 'android' as const, identifier: 'com.payease.app' };
  const state = newAppState();
  for (const item of file.manifests) {
    assert.deepEqual(verifyManifest(item.manifest, app, state, vectors('requests.json').now).map(resultAs), item.results, item.name);
    assert.deepEqual(stateAs(state), item.state_after, item.name);
  }
  for (const item of file.placeholder_values) assert.equal(acceptPlaceholderValue(item.name, item.value), item.accepted, `${item.name}: ${item.value}`);
  for (const item of vectors('revocations.json').notices) {
    const fresh = newAppState();
    const trust = { keys: trustedKeys(item.signing_keys), mode: 'live' as const, platform: 'android' as const, identifier: 'com.payease.app' };
    assert.equal(acceptRevocation(item.notice, trust, fresh), item.revoked_key_id, item.name);
    assert.deepEqual([...fresh.revoked], item.revoked_key_id === null ? [] : [item.revoked_key_id], item.name);
  }
});

test('transport.json', async () => {
  const file = vectors('transport.json');
  for (const item of file.backoff) assert.equal(backoffMs(item.failures_in_a_row, item.random), item.wait_ms);
  const signer = await createSigner({ key: [key('ed25519 live key 1').signingKey], backupKey: [key('ed25519 backup key 1').signingKey], testKey: [key('ed25519 test key 1').signingKey], env: {}, logger: { warn() {}, error() {} }, sdk: 'vectors' });
  assert.ok(signer);
  for (const item of file.lease_bodies) {
    let sent: any = null;
    const worker = new SigningWorker(
      signer,
      {
        mode: item.api_key_mode,
        lease: (body) => {
          sent = body;
          return Promise.resolve({ requests: [], revoked_key_ids: [] });
        },
        result: () => Promise.resolve('accepted' as const),
        getRequest: () => Promise.resolve(null),
        submitApproval: () => Promise.resolve(),
        submitRevocation: () => Promise.resolve(),
      },
      { sdk: 'vectors' },
    );
    await worker.pollOnce();
    assert.match(sent.worker_id, /^[0-9a-f]{32}$/);
    assert.deepEqual({ ...sent, worker_id: item.body.worker_id }, item.body);
  }
});

test('vaults.json', () => {
  const file = vectors('vaults.json');
  for (const item of file.references) assert.deepEqual(readVaultReference(item.reference), item.read, item.reference);
  const signed = signAwsRequest({
    method: file.sigv4.request.method,
    url: file.sigv4.request.url,
    headers: {},
    body: '',
    region: file.sigv4.request.region,
    service: file.sigv4.request.service,
    credentials: { accessKeyId: file.sigv4.request.access_key_id, secretAccessKey: file.sigv4.request.secret_access_key_parts.join('') },
    now: Date.parse(file.sigv4.request.time),
  });
  assert.equal(signed.authorization, file.sigv4.authorization);
  assert.equal(signed['x-amz-date'], file.sigv4.x_amz_date);
  assert.ok(Object.keys(KEYS).length >= 8);
});
