<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

use Clikgate\Signing\Keys;

/**
 * Public keys as key vaults return them (a SubjectPublicKeyInfo structure, in DER or PEM), to raw key bytes.
 *
 * @internal
 */
final class Spki
{
    private const ED25519_PREFIX = '302a300506032b6570032100';

    /**
     * Reads an Ed25519 or P-256 public key from DER bytes or PEM text. Throws for any other key.
     *
     * @return array{algorithm: string, bytes: string}
     */
    public static function read(string $key, bool $pem): array
    {
        $der = $key;
        if ($pem) {
            $body = (string) preg_replace('/-----[A-Z ]+-----|\s+/', '', $key);
            $der = (string) base64_decode($body, true);
        }
        $prefix = (string) hex2bin(self::ED25519_PREFIX);
        if (44 === \strlen($der) && str_starts_with($der, $prefix)) {
            return ['algorithm' => 'ed25519', 'bytes' => substr($der, \strlen($prefix))];
        }
        Keys::requireOpenssl();
        $pemText = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
        $object = @openssl_pkey_get_public($pemText);
        while (false !== openssl_error_string()) {
            // drain OpenSSL's error queue
        }
        if (false !== $object) {
            try {
                return ['algorithm' => 'p256', 'bytes' => Keys::p256Point($object)];
            } catch (\Throwable) {
                // falls through
            }
        }

        throw new VaultException('the key vault key is not an Ed25519 or P-256 signing key');
    }
}
