// AWS KMS (SPEC.md, "Key vaults"). The key stays in KMS; this sends it the signing input (Ed25519) or its SHA-256
// (P-256) and reads the signature back. Plain HTTPS calls with AWS Signature Version 4, no client library.
import { asciiLower, hexEncode, hmacSha256, sha256, trimSpaces, utf8 } from '../bytes.js';
import type { KeyRole, SigningKey } from '../keys.js';
import { base64, cached, fromBase64, json, vaultKey, VaultError, type VaultSeams } from './shared.js';
import { readSpki } from './spki.js';

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/**
 * AWS Signature Version 4 for one request. Returns the headers to send: the given ones plus `x-amz-date`,
 * `x-amz-security-token` (with a session token) and `authorization`. The host header is signed but left for the
 * HTTP client to send.
 */
export function signAwsRequest(request: {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  region: string;
  service: string;
  credentials: AwsCredentials;
  /** Milliseconds since 1970. */
  now: number;
}): Record<string, string> {
  const url = new URL(request.url);
  const stamp = new Date(request.now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = stamp.slice(0, 8);
  const headers: Record<string, string> = { ...request.headers, 'x-amz-date': stamp };
  if (request.credentials.sessionToken !== undefined) headers['x-amz-security-token'] = request.credentials.sessionToken;
  const signed: Record<string, string> = { host: url.host };
  // Header names in lowercase and values with their spaces drawn together: ASCII only, as everywhere in the core
  for (const [name, value] of Object.entries(headers)) signed[asciiLower(name)] = trimSpaces(value).replace(/[ \t]+/g, ' ');
  const names = Object.keys(signed).sort();
  const query = [...url.searchParams.entries()]
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .sort()
    .join('&');
  const canonical = [request.method, url.pathname, query, ...names.map((name) => `${name}:${signed[name] as string}`), '', names.join(';'), hexEncode(sha256(utf8(request.body)))].join('\n');
  const scope = `${day}/${request.region}/${request.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, hexEncode(sha256(utf8(canonical)))].join('\n');
  let key = hmacSha256(utf8(`AWS4${request.credentials.secretAccessKey}`), utf8(day));
  for (const part of [request.region, request.service, 'aws4_request']) key = hmacSha256(key, utf8(part));
  const signature = hexEncode(hmacSha256(key, utf8(toSign)));
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${request.credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return headers;
}

const read = (value: unknown): AwsCredentials & { expiresAt: number | null } => {
  const item = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const id = item.AccessKeyId;
  const secret = item.SecretAccessKey;
  const token = item.Token ?? item.SessionToken;
  if (typeof id !== 'string' || typeof secret !== 'string') throw new VaultError('AWS returned no credentials');
  const expires = typeof item.Expiration === 'string' ? Date.parse(item.Expiration) : typeof item.Expiration === 'number' ? item.Expiration * 1000 : NaN;
  return { accessKeyId: id, secretAccessKey: secret, ...(typeof token === 'string' ? { sessionToken: token } : {}), expiresAt: Number.isNaN(expires) ? null : expires };
};

/** The domain of AWS's services for a region: the China regions have their own. */
const awsDomain = (region: string): string => (region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com');

/**
 * AWS credentials from where the process runs, the first that applies: the environment (Lambda and plain keys),
 * a web identity token (EKS), the container credentials address (ECS, Fargate, EKS Pod Identity), then the
 * instance metadata service (EC2).
 */
export function awsCredentials(seams: VaultSeams, region: string): () => Promise<AwsCredentials> {
  const { env } = seams;
  return cached(async () => {
    const hour = seams.now() + 3_600_000;
    if (env.AWS_ACCESS_KEY_ID !== undefined && env.AWS_SECRET_ACCESS_KEY !== undefined && env.AWS_ACCESS_KEY_ID !== '') {
      const value: AwsCredentials = { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY };
      if (env.AWS_SESSION_TOKEN !== undefined && env.AWS_SESSION_TOKEN !== '') value.sessionToken = env.AWS_SESSION_TOKEN;
      return { value, expiresAt: hour };
    }
    if (env.AWS_WEB_IDENTITY_TOKEN_FILE !== undefined && env.AWS_ROLE_ARN !== undefined) {
      const token = seams.readFile(env.AWS_WEB_IDENTITY_TOKEN_FILE).trim();
      // The token goes in the body of a POST, as AWS's own clients send it: an address is what proxies and logs keep
      const form = `Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleSessionName=clikgate-signing&RoleArn=${encodeURIComponent(env.AWS_ROLE_ARN)}&WebIdentityToken=${encodeURIComponent(token)}`;
      const answer = await json(
        await seams.fetch(`https://sts.${region}.${awsDomain(region)}/`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form }),
        'AWS sign-in',
      );
      const result = (answer.AssumeRoleWithWebIdentityResponse as { AssumeRoleWithWebIdentityResult?: { Credentials?: unknown } } | undefined)?.AssumeRoleWithWebIdentityResult?.Credentials;
      const found = read(result);
      return { value: found, expiresAt: found.expiresAt ?? hour };
    }
    const full = env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
    const relative = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
    if (full !== undefined || relative !== undefined) {
      const headers: Record<string, string> = {};
      const file = env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE;
      const token = file !== undefined ? seams.readFile(file).trim() : env.AWS_CONTAINER_AUTHORIZATION_TOKEN;
      if (token !== undefined && token !== '') headers.Authorization = token;
      const found = read(await json(await seams.fetch(full ?? `http://169.254.170.2${relative as string}`, { method: 'GET', headers, timeoutMs: 5000 }), 'the AWS container credentials address'));
      return { value: found, expiresAt: found.expiresAt ?? hour };
    }
    const metadata = 'http://169.254.169.254/latest';
    const session = await seams.fetch(`${metadata}/api/token`, { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '21600' }, timeoutMs: 3000 });
    if (session.status !== 200) throw new VaultError('no AWS credentials were found for the key vault');
    const header = { 'X-aws-ec2-metadata-token': (await session.text()).trim() };
    const role = await seams.fetch(`${metadata}/meta-data/iam/security-credentials/`, { method: 'GET', headers: header, timeoutMs: 3000 });
    if (role.status !== 200) throw new VaultError('no AWS credentials were found for the key vault');
    const name = ((await role.text()).split('\n')[0] ?? '').trim();
    const found = read(await json(await seams.fetch(`${metadata}/meta-data/iam/security-credentials/${encodeURIComponent(name)}`, { method: 'GET', headers: header, timeoutMs: 3000 }), 'the AWS instance metadata service'));
    return { value: found, expiresAt: found.expiresAt ?? hour };
  }, seams.now, 300_000);
}

/** The signing key for an AWS KMS key. Reads its public key once, now. */
export async function awsKmsKey(
  reference: { region: string; keyId: string; partition: string },
  role: KeyRole,
  seams: VaultSeams,
  credentials: () => Promise<AwsCredentials> = awsCredentials(seams, reference.region),
): Promise<SigningKey> {
  const custom = seams.env.AWS_ENDPOINT_URL_KMS;
  // An endpoint of one's own (a VPC endpoint) is https; plain http only for a stand-in on this machine
  if (custom !== undefined && custom !== '' && !/^https:\/\//.test(custom) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(custom)) {
    throw new VaultError('AWS_ENDPOINT_URL_KMS must be an https address');
  }
  const url = custom !== undefined && custom !== '' ? custom : `https://kms.${reference.region}.${reference.partition === 'aws-cn' ? 'amazonaws.com.cn' : 'amazonaws.com'}/`;
  const call = async (target: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const text = JSON.stringify(body);
    const headers = signAwsRequest({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `TrentService.${target}` },
      body: text,
      region: reference.region,
      service: 'kms',
      credentials: await credentials(),
      now: seams.now(),
    });
    return json(await seams.fetch(url, { method: 'POST', headers, body: text }), 'AWS KMS');
  };
  const info = await call('GetPublicKey', { KeyId: reference.keyId });
  const algorithm = info.KeySpec === 'ECC_NIST_EDWARDS25519' ? 'ed25519' : info.KeySpec === 'ECC_NIST_P256' ? 'p256' : null;
  if (algorithm === null || info.KeyUsage !== 'SIGN_VERIFY') throw new VaultError('the AWS KMS key must be a signing key: ECC_NIST_EDWARDS25519 or ECC_NIST_P256 with the usage SIGN_VERIFY');
  const key = readSpki(fromBase64(info.PublicKey));
  if (key.algorithm !== algorithm) throw new VaultError("the AWS KMS key's public key doesn't match its key spec");
  return vaultKey('aws-kms', role, algorithm, key.bytes, async (message) => {
    // Ed25519: the raw signing input (far below KMS's 4,096-byte limit). P-256: its SHA-256, as a digest
    const answer = await call('Sign', {
      KeyId: reference.keyId,
      Message: base64(message),
      MessageType: algorithm === 'ed25519' ? 'RAW' : 'DIGEST',
      SigningAlgorithm: algorithm === 'ed25519' ? 'ED25519_SHA_512' : 'ECDSA_SHA_256',
    });
    return { signature: fromBase64(answer.Signature), der: algorithm === 'p256' };
  });
}
