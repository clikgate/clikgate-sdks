<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Signatures: what exactly is signed, and how a signature is checked.
 *
 * A key never signs a document directly. It signs a short "signing input" that names the purpose, the key and the
 * SHA-256 of the document, so it fits every key vault and a vault only ever sees a digest.
 *
 * Purposes: `inapp-message`, `revocation`, `approval`, `setup-check`, `inapp-settings`, `withdrawal`. A signature made
 * for one never verifies for another. On the wire a signature is `['kid' => <key ID>, 'sig' => <64 bytes in base64url>]`.
 */
final class Signatures
{
    public const PURPOSES = ['inapp-message', 'revocation', 'approval', 'setup-check', 'inapp-settings', 'withdrawal'];

    /** `clikgate-signature-v1 LF <purpose> LF <key ID> LF <SHA-256 of the document, lowercase hex> LF` */
    public static function signingInput(string $purpose, string $keyId, string $document): string
    {
        return "clikgate-signature-v1\n{$purpose}\n{$keyId}\n" . bin2hex(Bytes::sha256($document)) . "\n";
    }

    /**
     * Signs a document for a purpose. The signature is checked with the key's public half before it is returned.
     *
     * @return array{kid: string, sig: string}
     */
    public static function signDocument(SigningKey $key, string $purpose, string $document): array
    {
        $public = $key->publicKey();
        $input = self::signingInput($purpose, $public->keyId, $document);
        $bytes = $key->sign($input);
        if (64 !== \strlen($bytes)) {
            throw new \RuntimeException('the key returned a signature that is not 64 bytes');
        }
        // A key (a vault, above all) that answers with something else must never reach a phone as "signed"
        if (!self::verifyBytes($public, $input, $bytes)) {
            throw new \RuntimeException('the key returned a signature that does not verify with its own public key');
        }

        return ['kid' => $public->keyId, 'sig' => Bytes::base64UrlEncode($bytes)];
    }

    private static function verifyBytes(PublicKey $key, string $input, string $signature): bool
    {
        if (64 !== \strlen($signature)) {
            return false;
        }
        try {
            if ('ed25519' === $key->algorithm) {
                Keys::requireSodium();
                $public = $key->bytes;
                if ('' === $public) {
                    return false;
                }

                return sodium_crypto_sign_verify_detached($signature, $input, $public);
            }
            Keys::requireOpenssl();
            $result = openssl_verify($input, self::ecdsaRawToDer($signature), Keys::p256PublicKey($key->bytes), \OPENSSL_ALGO_SHA256);
            while (false !== openssl_error_string()) {
                // drain OpenSSL's error queue
            }

            return 1 === $result;
        } catch (MissingExtensionException $e) {
            throw $e;
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * True only when `$signature` is this key's signature of `$document` for `$purpose`. The key ID in the
     * signature must be the key's own. Never throws (except for a missing extension).
     */
    public static function verifyDocument(PublicKey $key, string $purpose, string $document, mixed $signature): bool
    {
        $kid = self::field($signature, 'kid');
        $sig = self::field($signature, 'sig');
        if (!\is_string($kid) || !\is_string($sig) || $kid !== $key->keyId) {
            return false;
        }
        $bytes = Bytes::base64UrlDecode($sig);
        if (null === $bytes) {
            return false;
        }

        return self::verifyBytes($key, self::signingInput($purpose, $key->keyId, $document), $bytes);
    }

    /** A field of an object given as an array, a {@see JsonObject} or a `stdClass`. */
    public static function field(mixed $value, string $name): mixed
    {
        if (\is_array($value)) {
            return $value[$name] ?? null;
        }
        if ($value instanceof JsonObject) {
            return $value->get($name);
        }
        if ($value instanceof \stdClass) {
            return $value->{$name} ?? null;
        }

        return null;
    }

    /**
     * An ECDSA signature from strict DER (a SEQUENCE of two INTEGERs, as key vaults return it) to R then S,
     * 32 bytes each. Null for anything else.
     */
    public static function ecdsaDerToRaw(string $der): ?string
    {
        $length = \strlen($der);
        if ($length < 8 || $length > 72 || 0x30 !== \ord($der[0]) || \ord($der[1]) !== $length - 2) {
            return null;
        }
        $out = '';
        $at = 2;
        for ($part = 0; $part < 2; ++$part) {
            if ($at + 1 >= $length || 0x02 !== \ord($der[$at])) {
                return null;
            }
            $size = \ord($der[$at + 1]);
            if ($size < 1 || $size > 33 || $at + 2 + $size > $length) {
                return null;
            }
            $value = substr($der, $at + 2, $size);
            $first = \ord($value[0]);
            if ($first >= 0x80) {
                return null;
            }
            if (0 === $first && $size > 1) {
                if (\ord($value[1]) < 0x80) {
                    return null;
                }
                $value = substr($value, 1);
            }
            if (\strlen($value) > 32) {
                return null;
            }
            $out .= str_pad($value, 32, "\0", \STR_PAD_LEFT);
            $at += 2 + $size;
        }

        return $at === $length ? $out : null;
    }

    /** R then S (64 bytes) to DER. */
    public static function ecdsaRawToDer(string $raw): string
    {
        if (64 !== \strlen($raw)) {
            throw new \InvalidArgumentException('an ECDSA P-256 signature is 64 bytes');
        }
        $integer = static function (string $bytes): string {
            $trimmed = ltrim($bytes, "\0");
            if ('' === $trimmed) {
                $trimmed = "\0";
            }
            if (\ord($trimmed[0]) >= 0x80) {
                $trimmed = "\0" . $trimmed;
            }

            return "\x02" . \chr(\strlen($trimmed) & 0xFF) . $trimmed;
        };
        $body = $integer(substr($raw, 0, 32)) . $integer(substr($raw, 32));

        return "\x30" . \chr(\strlen($body) & 0xFF) . $body;
    }
}
