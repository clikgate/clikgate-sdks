// Key vault references (SPEC.md, "Key vault references"): `gcp-kms://…`, `aws-kms://…`, `azure-kv://…`.

export type VaultReference =
  | { vault: 'gcp-kms'; /** `projects/…/cryptoKeyVersions/N` */ name: string }
  | { vault: 'aws-kms'; region: string; /** A key ID, a key ARN, `alias/…` or an alias ARN. */ keyId: string; partition: string }
  | { vault: 'azure-kv'; /** `https://<host>` */ vaultUrl: string; name: string; version: string; managedHsm: boolean };

const PART = '[A-Za-z0-9_-]+';
const GCP = new RegExp(`^gcp-kms://(projects/${PART}/locations/${PART}/keyRings/${PART}/cryptoKeys/${PART})(?:/cryptoKeyVersions/([1-9][0-9]*))?$`);
const AWS_ARN = /^aws-kms:\/\/(arn:(aws|aws-cn|aws-us-gov):kms:([a-z0-9-]+):[0-9]{12}:(?:key|alias)\/[A-Za-z0-9/_-]+)$/;
const AWS_SHORT = /^aws-kms:\/\/([a-z]{2}(?:-[a-z]+)+-[0-9])\/((?:alias\/)?[A-Za-z0-9/_-]+)$/;
const AZURE_HOSTS = ['.vault.azure.net', '.managedhsm.azure.net', '.vault.azure.cn', '.vault.usgovcloudapi.net', '.vault.microsoftazure.de'];
const AZURE_FULL = /^azure-kv:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/keys\/([A-Za-z0-9-]{1,127})\/([0-9a-f]{32})$/;
const AZURE_SHORT = /^azure-kv:\/\/([a-z0-9-]{3,24})\/([A-Za-z0-9-]{1,127})\/([0-9a-f]{32})$/;

/** True for anything that starts like a key vault reference. */
export const isVaultReference = (text: string): boolean => /^(gcp-kms|aws-kms|azure-kv):\/\//.test(text);

/**
 * Reads a key vault reference. Null when it isn't one of:
 * - `gcp-kms://projects/P/locations/L/keyRings/R/cryptoKeys/K[/cryptoKeyVersions/N]` (version 1 when left out);
 * - `aws-kms://<key or alias ARN>`, `aws-kms://REGION/KEY-ID`, `aws-kms://REGION/alias/NAME`;
 * - `azure-kv://VAULT.vault.azure.net/keys/NAME/VERSION`, `azure-kv://VAULT/NAME/VERSION`.
 */
export function readVaultReference(text: string): VaultReference | null {
  const gcp = GCP.exec(text);
  if (gcp !== null) return { vault: 'gcp-kms', name: `${gcp[1] as string}/cryptoKeyVersions/${gcp[2] ?? '1'}` };
  const arn = AWS_ARN.exec(text);
  if (arn !== null) return { vault: 'aws-kms', region: arn[3] as string, keyId: arn[1] as string, partition: arn[2] as string };
  const short = AWS_SHORT.exec(text);
  if (short !== null) {
    const region = short[1] as string;
    return { vault: 'aws-kms', region, keyId: short[2] as string, partition: region.startsWith('cn-') ? 'aws-cn' : region.startsWith('us-gov-') ? 'aws-us-gov' : 'aws' };
  }
  const full = AZURE_FULL.exec(text);
  if (full !== null) {
    const host = full[1] as string;
    if (!AZURE_HOSTS.some((suffix) => host.endsWith(suffix))) return null;
    return { vault: 'azure-kv', vaultUrl: `https://${host}`, name: full[2] as string, version: full[3] as string, managedHsm: host.includes('.managedhsm.') };
  }
  const brief = AZURE_SHORT.exec(text);
  if (brief !== null) return { vault: 'azure-kv', vaultUrl: `https://${brief[1] as string}.vault.azure.net`, name: brief[2] as string, version: brief[3] as string, managedHsm: false };
  return null;
}
