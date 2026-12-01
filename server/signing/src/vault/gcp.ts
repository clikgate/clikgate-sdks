// Google Cloud KMS (SPEC.md, "Key vaults"). The key stays in KMS; this sends it the signing input (Ed25519) or its
// SHA-256 (P-256) and reads the signature back. REST calls only, no client library.
import { createSign } from 'node:crypto';
import type { KeyRole, SigningKey } from '../keys.js';
import { base64, cached, fromBase64, json, vaultKey, VaultError, type VaultSeams } from './shared.js';
import { readSpki } from './spki.js';

const SCOPE = 'https://www.googleapis.com/auth/cloudkms';
const METADATA = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

/**
 * An access token for Cloud KMS, from (in this order) a service account file named by
 * `GOOGLE_APPLICATION_CREDENTIALS`, or the metadata server of Cloud Run, GKE and Compute Engine.
 */
export function gcpAccessToken(seams: VaultSeams): () => Promise<string> {
  return cached(async () => {
    const file = seams.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (file !== undefined && file !== '') {
      let account: { type?: string; client_email?: string; private_key?: string; token_uri?: string };
      try {
        account = JSON.parse(seams.readFile(file)) as typeof account;
      } catch {
        throw new VaultError("the Google credentials file can't be read");
      }
      if (account.type !== 'service_account' || typeof account.client_email !== 'string' || typeof account.private_key !== 'string') {
        throw new VaultError('the Google credentials file is not a service account key; pass your own access token instead');
      }
      const issued = Math.floor(seams.now() / 1000);
      const audience = account.token_uri ?? 'https://oauth2.googleapis.com/token';
      const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
      const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: account.client_email, scope: SCOPE, aud: audience, iat: issued, exp: issued + 3600 })}`;
      const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(account.private_key).toString('base64url')}`;
      const body = `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${assertion}`;
      const answer = await json(await seams.fetch(audience, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }), 'Google sign-in');
      if (typeof answer.access_token !== 'string') throw new VaultError('Google sign-in returned no access token');
      return { value: answer.access_token, expiresAt: seams.now() + Number(answer.expires_in ?? 3600) * 1000 };
    }
    const answer = await json(await seams.fetch(METADATA, { method: 'GET', headers: { 'Metadata-Flavor': 'Google' }, timeoutMs: 5000 }), 'the Google metadata server');
    if (typeof answer.access_token !== 'string') throw new VaultError('the Google metadata server returned no access token');
    return { value: answer.access_token, expiresAt: seams.now() + Number(answer.expires_in ?? 3600) * 1000 };
  }, seams.now);
}

/** The signing key for `projects/…/cryptoKeyVersions/N`. Reads its public key once, now. */
export async function gcpKmsKey(name: string, role: KeyRole, seams: VaultSeams, accessToken: () => Promise<string> = gcpAccessToken(seams)): Promise<SigningKey> {
  const base = `https://cloudkms.googleapis.com/v1/${name}`;
  const headers = async (): Promise<Record<string, string>> => ({ Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' });
  const info = await json(await seams.fetch(`${base}/publicKey`, { method: 'GET', headers: await headers() }), 'Google Cloud KMS');
  const algorithm = info.algorithm === 'EC_SIGN_ED25519' ? 'ed25519' : info.algorithm === 'EC_SIGN_P256_SHA256' ? 'p256' : null;
  if (algorithm === null || typeof info.pem !== 'string') {
    throw new VaultError('the Google Cloud KMS key must be an asymmetric signing key: EC_SIGN_ED25519 or EC_SIGN_P256_SHA256');
  }
  const key = readSpki(info.pem);
  if (key.algorithm !== algorithm) throw new VaultError("the Google Cloud KMS key's public key doesn't match its algorithm");
  return vaultKey('gcp-kms', role, algorithm, key.bytes, async (message) => {
    const body = algorithm === 'ed25519' ? { data: base64(message) } : { digest: { sha256: base64(message) } };
    const answer = await json(await seams.fetch(`${base}:asymmetricSign`, { method: 'POST', headers: await headers(), body: JSON.stringify(body) }), 'Google Cloud KMS');
    return { signature: fromBase64(answer.signature), der: algorithm === 'p256' };
  });
}
