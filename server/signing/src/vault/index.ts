// Key vault signing (SPEC.md, "Key vaults"): a reference in place of a key. The key never leaves the vault; the
// signer asks the vault for each signature and checks every answer with the key's public half before using it.
import { readFileSync } from 'node:fs';
import { nodeFetch } from '../api.js';
import type { FetchLike } from '../approval.js';
import type { VaultResolver } from '../engine.js';
import type { KeyRole, SigningKey } from '../keys.js';
import { awsCredentials, awsKmsKey, type AwsCredentials } from './aws.js';
import { azureAccessToken, azureKeyVaultKey } from './azure.js';
import { gcpAccessToken, gcpKmsKey } from './gcp.js';
import { readVaultReference } from './reference.js';
import { VaultError, type VaultSeams } from './shared.js';

export interface VaultOptions {
  fetch?: FetchLike;
  env?: Record<string, string | undefined>;
  /** Milliseconds since 1970. */
  now?: () => number;
  readFile?: (path: string) => string;
  /** Your own Google access token, instead of the service account file or the metadata server. */
  gcpAccessToken?: () => Promise<string>;
  /** Your own AWS credentials, instead of the environment, the web identity, the container or the instance. */
  awsCredentials?: () => Promise<AwsCredentials>;
  /** Your own Azure access token for Key Vault, instead of the managed identity or the environment. */
  azureAccessToken?: () => Promise<string>;
}

/** Turns `gcp-kms://…`, `aws-kms://…` and `azure-kv://…` references into keys that sign inside the vault. */
export function vaultResolver(options: VaultOptions = {}): VaultResolver {
  const seams: VaultSeams = {
    fetch: options.fetch ?? nodeFetch(),
    env: options.env ?? process.env,
    now: options.now ?? Date.now,
    readFile: options.readFile ?? ((path: string): string => readFileSync(path, 'utf8')),
  };
  // One sign-in per vault (and per AWS region, per Azure resource), shared by every key of this resolver
  const signIns = new Map<string, () => Promise<unknown>>();
  const shared = <T>(name: string, make: () => () => Promise<T>): (() => Promise<T>) => {
    let found = signIns.get(name);
    if (found === undefined) {
      found = make();
      signIns.set(name, found);
    }
    return found as () => Promise<T>;
  };
  return (text: string, role: KeyRole): Promise<SigningKey> => {
    const reference = readVaultReference(text);
    if (reference === null) {
      return Promise.reject(new VaultError('the key vault reference is not written correctly (gcp-kms://projects/…/cryptoKeys/…, aws-kms://<key ARN>, azure-kv://<vault>/keys/<name>/<version>)'));
    }
    if (reference.vault === 'gcp-kms') return gcpKmsKey(reference.name, role, seams, options.gcpAccessToken ?? shared('gcp', () => gcpAccessToken(seams)));
    if (reference.vault === 'aws-kms') return awsKmsKey(reference, role, seams, options.awsCredentials ?? shared(`aws:${reference.region}`, () => awsCredentials(seams, reference.region)));
    const resource = reference.managedHsm ? 'https://managedhsm.azure.net' : 'https://vault.azure.net';
    return azureKeyVaultKey(reference, role, seams, options.azureAccessToken ?? shared(`azure:${resource}`, () => azureAccessToken(seams, resource)));
  };
}

export { readVaultReference, isVaultReference, type VaultReference } from './reference.js';
export { VaultError } from './shared.js';
export { signAwsRequest, type AwsCredentials } from './aws.js';
