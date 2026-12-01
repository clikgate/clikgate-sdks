<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

/**
 * Key vault references: `gcp-kms://…`, `aws-kms://…`, `azure-kv://…`.
 */
final class Reference
{
    private const PART = '[A-Za-z0-9_-]+';
    private const AZURE_HOSTS = ['.vault.azure.net', '.managedhsm.azure.net', '.vault.azure.cn', '.vault.usgovcloudapi.net', '.vault.microsoftazure.de'];

    public static function isReference(string $text): bool
    {
        return 1 === preg_match('/^(gcp-kms|aws-kms|azure-kv):\/\//', $text);
    }

    /**
     * Reads a key vault reference. Null when it isn't one of:
     * - `gcp-kms://projects/P/locations/L/keyRings/R/cryptoKeys/K[/cryptoKeyVersions/N]` (version 1 when left out);
     * - `aws-kms://<key or alias ARN>`, `aws-kms://REGION/KEY-ID`, `aws-kms://REGION/alias/NAME`;
     * - `azure-kv://VAULT.vault.azure.net/keys/NAME/VERSION`, `azure-kv://VAULT/NAME/VERSION`.
     *
     * @return array<string, string|bool>|null
     */
    public static function read(string $text): ?array
    {
        $part = self::PART;
        if (1 === preg_match("/^gcp-kms:\\/\\/(projects\\/{$part}\\/locations\\/{$part}\\/keyRings\\/{$part}\\/cryptoKeys\\/{$part})(?:\\/cryptoKeyVersions\\/([1-9][0-9]*))?$/D", $text, $m)) {
            return ['vault' => 'gcp-kms', 'name' => $m[1] . '/cryptoKeyVersions/' . ($m[2] ?? '1')];
        }
        if (1 === preg_match('/^aws-kms:\/\/(arn:(aws|aws-cn|aws-us-gov):kms:([a-z0-9-]+):[0-9]{12}:(?:key|alias)\/[A-Za-z0-9\/_-]+)$/D', $text, $m)) {
            return ['vault' => 'aws-kms', 'region' => $m[3], 'keyId' => $m[1], 'partition' => $m[2]];
        }
        if (1 === preg_match('/^aws-kms:\/\/([a-z]{2}(?:-[a-z]+)+-[0-9])\/((?:alias\/)?[A-Za-z0-9\/_-]+)$/D', $text, $m)) {
            $region = $m[1];
            $partition = str_starts_with($region, 'cn-') ? 'aws-cn' : (str_starts_with($region, 'us-gov-') ? 'aws-us-gov' : 'aws');

            return ['vault' => 'aws-kms', 'region' => $region, 'keyId' => $m[2], 'partition' => $partition];
        }
        if (1 === preg_match('/^azure-kv:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/keys\/([A-Za-z0-9-]{1,127})\/([0-9a-f]{32})$/D', $text, $m)) {
            $host = $m[1];
            $known = false;
            foreach (self::AZURE_HOSTS as $suffix) {
                if (str_ends_with($host, $suffix)) {
                    $known = true;
                }
            }
            if (!$known) {
                return null;
            }

            return ['vault' => 'azure-kv', 'vaultUrl' => "https://{$host}", 'name' => $m[2], 'version' => $m[3], 'managedHsm' => str_contains($host, '.managedhsm.')];
        }
        if (1 === preg_match('/^azure-kv:\/\/([a-z0-9-]{3,24})\/([A-Za-z0-9-]{1,127})\/([0-9a-f]{32})$/D', $text, $m)) {
            return ['vault' => 'azure-kv', 'vaultUrl' => "https://{$m[1]}.vault.azure.net", 'name' => $m[2], 'version' => $m[3], 'managedHsm' => false];
        }

        return null;
    }
}
