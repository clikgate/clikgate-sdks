// Azure Key Vault and Managed HSM (SPEC.md, "Key vaults"). P-256 keys only: the vault signs the SHA-256 of the
// signing input (ES256) and returns R and S. REST calls only, no client library.
import type { KeyRole, SigningKey } from '../keys.js';
import { cached, json, vaultKey, VaultError, type VaultSeams } from './shared.js';

const API = 'api-version=7.4';

/**
 * An access token for Key Vault from where the process runs, the first that applies: the managed identity of
 * Functions and App Service, a workload identity token (AKS), a client secret from the environment, then the
 * managed identity of a virtual machine.
 */
export function azureAccessToken(seams: VaultSeams, resource: string): () => Promise<string> {
  const { env } = seams;
  const token = (answer: Record<string, unknown>): { value: string; expiresAt: number } => {
    if (typeof answer.access_token !== 'string') throw new VaultError('Azure sign-in returned no access token');
    const on = Number(answer.expires_on);
    const within = Number(answer.expires_in);
    return { value: answer.access_token, expiresAt: on > 0 ? on * 1000 : seams.now() + (within > 0 ? within : 3600) * 1000 };
  };
  return cached(async () => {
    const client = env.AZURE_CLIENT_ID;
    if (env.IDENTITY_ENDPOINT !== undefined && env.IDENTITY_HEADER !== undefined) {
      const url = `${env.IDENTITY_ENDPOINT}?api-version=2019-08-01&resource=${encodeURIComponent(resource)}${client === undefined ? '' : `&client_id=${encodeURIComponent(client)}`}`;
      return token(await json(await seams.fetch(url, { method: 'GET', headers: { 'X-IDENTITY-HEADER': env.IDENTITY_HEADER }, timeoutMs: 5000 }), 'the Azure managed identity'));
    }
    const tenant = env.AZURE_TENANT_ID;
    if (tenant !== undefined && client !== undefined && (env.AZURE_FEDERATED_TOKEN_FILE !== undefined || env.AZURE_CLIENT_SECRET !== undefined)) {
      const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: client, scope: `${resource}/.default` });
      if (env.AZURE_FEDERATED_TOKEN_FILE !== undefined) {
        form.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
        form.set('client_assertion', seams.readFile(env.AZURE_FEDERATED_TOKEN_FILE).trim());
      } else {
        form.set('client_secret', env.AZURE_CLIENT_SECRET as string);
      }
      const url = `${env.AZURE_AUTHORITY_HOST ?? 'https://login.microsoftonline.com'}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
      return token(await json(await seams.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() }), 'Azure sign-in'));
    }
    const url = `http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=${encodeURIComponent(resource)}${client === undefined ? '' : `&client_id=${encodeURIComponent(client)}`}`;
    return token(await json(await seams.fetch(url, { method: 'GET', headers: { Metadata: 'true' }, timeoutMs: 5000 }), 'the Azure managed identity'));
  }, seams.now);
}

const fromBase64Url = (text: unknown, length: number): Uint8Array => {
  const bytes = new Uint8Array(Buffer.from(typeof text === 'string' ? text : '', 'base64url'));
  if (bytes.length > length) throw new VaultError("the Azure key's public key can't be read");
  const out = new Uint8Array(length);
  out.set(bytes, length - bytes.length);
  return out;
};

/** The signing key for one version of an Azure Key Vault (or Managed HSM) key. Reads its public key once, now. */
export async function azureKeyVaultKey(
  reference: { vaultUrl: string; name: string; version: string; managedHsm: boolean },
  role: KeyRole,
  seams: VaultSeams,
  accessToken: () => Promise<string> = azureAccessToken(seams, reference.managedHsm ? 'https://managedhsm.azure.net' : 'https://vault.azure.net'),
): Promise<SigningKey> {
  const base = `${reference.vaultUrl}/keys/${reference.name}/${reference.version}`;
  const headers = async (): Promise<Record<string, string>> => ({ Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' });
  const info = await json(await seams.fetch(`${base}?${API}`, { method: 'GET', headers: await headers() }), 'Azure Key Vault');
  const key = (typeof info.key === 'object' && info.key !== null ? info.key : {}) as Record<string, unknown>;
  if ((key.kty !== 'EC' && key.kty !== 'EC-HSM') || key.crv !== 'P-256') throw new VaultError('the Azure Key Vault key must be an EC key on the curve P-256');
  const publicBytes = new Uint8Array(64);
  publicBytes.set(fromBase64Url(key.x, 32), 0);
  publicBytes.set(fromBase64Url(key.y, 32), 32);
  return vaultKey('azure-kv', role, 'p256', publicBytes, async (digest) => {
    const body = JSON.stringify({ alg: 'ES256', value: Buffer.from(digest).toString('base64url') });
    const answer = await json(await seams.fetch(`${base}/sign?${API}`, { method: 'POST', headers: await headers(), body }), 'Azure Key Vault');
    return { signature: new Uint8Array(Buffer.from(typeof answer.value === 'string' ? answer.value : '', 'base64url')), der: false };
  });
}
