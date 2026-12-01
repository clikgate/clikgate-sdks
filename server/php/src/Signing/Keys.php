<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Signing keys as text: `cgsk_<role>_…` for a secret key, `cgpk_<role>_…` for a public key, each with its algorithm
 * and a checksum inside, plus the key ID every signature names. Ed25519 uses ext-sodium; ECDSA P-256 uses
 * ext-openssl.
 */
final class Keys
{
    public const ROLES = ['live', 'backup', 'test'];
    private const ALGORITHM_ID = ['ed25519' => 1, 'p256' => 2];
    private const ALGORITHM_BY_ID = [1 => 'ed25519', 2 => 'p256'];
    private const SECRET_BYTES = ['ed25519' => 32, 'p256' => 32];
    private const PUBLIC_BYTES = ['ed25519' => 32, 'p256' => 64];
    private const CHECKSUM_BYTES = 4;
    private const KEY_ID_BYTES = 10;
    /** The order of the P-256 group, big-endian. */
    public const P256_ORDER_HEX = 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551';
    public const P256_SPKI_PREFIX_HEX = '3059301306072a8648ce3d020106082a8648ce3d03010703420004';

    private static function checksum(string $prefix, int $algorithm, string $key): string
    {
        return substr(Bytes::sha256($prefix, \chr($algorithm & 0xFF), $key), 0, self::CHECKSUM_BYTES);
    }

    private static function format(string $kind, string $role, string $algorithm, string $key): string
    {
        $prefix = "cg{$kind}_{$role}_";
        $id = self::ALGORITHM_ID[$algorithm];

        return $prefix . Bytes::base32Encode(\chr($id) . $key . self::checksum($prefix, $id, $key));
    }

    /**
     * @return array{role: string, algorithm: string, bytes: string}
     */
    private static function read(string $text, string $kind): array
    {
        $what = 'sk' === $kind ? 'secret' : 'public';
        if (1 !== preg_match('/^cg(sk|pk)_(live|backup|test)_([a-z2-7]+)$/D', $text, $m)) {
            throw new KeyException('not_a_key', "Not a Clikgate signing key: a {$what} key starts with \"cg{$kind}\" and then \"_live_\", \"_backup_\" or \"_test_\".");
        }
        if ($m[1] !== $kind) {
            throw 'sk' === $kind
                ? new KeyException('secret_key_expected', 'This is a public key (cgpk_). A secret key (cgsk_) is needed here.')
                : new KeyException('public_key_expected', 'This is a secret key (cgsk_). Use the public key (cgpk_) here, and keep the secret key out of it.');
        }
        $role = $m[2];
        $body = Bytes::base32Decode($m[3]);
        if (null === $body || \strlen($body) < 1 + self::CHECKSUM_BYTES) {
            throw new KeyException('invalid_encoding', "The {$what} key isn't complete or has a character changed.");
        }
        $id = \ord($body[0]);
        $key = substr($body, 1, \strlen($body) - 1 - self::CHECKSUM_BYTES);
        $expected = self::checksum("cg{$kind}_{$role}_", $id, $key);
        if (!Bytes::equal($expected, substr($body, -self::CHECKSUM_BYTES))) {
            throw new KeyException('invalid_checksum', "The {$what} key has a typing or copying mistake in it (its checksum doesn't match).");
        }
        $algorithm = self::ALGORITHM_BY_ID[$id] ?? null;
        if (null === $algorithm) {
            throw new KeyException('unknown_algorithm', "The {$what} key uses an algorithm this version doesn't know. Update the Clikgate SDK.");
        }
        if (\strlen($key) !== ('sk' === $kind ? self::SECRET_BYTES : self::PUBLIC_BYTES)[$algorithm]) {
            throw new KeyException('invalid_length', "The {$what} key has the wrong length for its algorithm.");
        }

        return ['role' => $role, 'algorithm' => $algorithm, 'bytes' => $key];
    }

    /** The key ID of a public key: the first 10 bytes of SHA-256(algorithm byte, public key bytes), in base32. */
    public static function keyId(string $algorithm, string $publicBytes): string
    {
        return Bytes::base32Encode(substr(Bytes::sha256(\chr(self::ALGORITHM_ID[$algorithm]), $publicBytes), 0, self::KEY_ID_BYTES));
    }

    /** The OpenSSL key for a P-256 public key. Throws `invalid_key` when the point isn't on the curve. */
    public static function p256PublicKey(string $bytes): \OpenSSLAsymmetricKey
    {
        $der = (string) hex2bin(self::P256_SPKI_PREFIX_HEX) . $bytes;
        $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
        $key = @openssl_pkey_get_public($pem);
        while (false !== openssl_error_string()) {
            // drain OpenSSL's error queue
        }
        if (false === $key) {
            throw new KeyException('invalid_key', 'The public key is not a valid key for its algorithm.');
        }

        return $key;
    }

    /** Builds a public key from its parts. Throws {@see KeyException} when the bytes can't be a key of that algorithm. */
    public static function makePublicKey(string $role, string $algorithm, string $bytes): PublicKey
    {
        if (\strlen($bytes) !== self::PUBLIC_BYTES[$algorithm]) {
            throw new KeyException('invalid_length', 'The public key has the wrong length for its algorithm.');
        }
        if ('p256' === $algorithm) {
            self::requireOpenssl();
            self::p256PublicKey($bytes);
        }

        return new PublicKey($role, $algorithm, $bytes, self::keyId($algorithm, $bytes), self::format('pk', $role, $algorithm, $bytes));
    }

    /** Reads `cgpk_<role>_…`. Throws {@see KeyException}. */
    public static function parsePublicKey(string $text): PublicKey
    {
        $read = self::read($text, 'pk');

        return self::makePublicKey($read['role'], $read['algorithm'], $read['bytes']);
    }

    private static function checkSecret(string $algorithm, string $bytes): void
    {
        if (\strlen($bytes) !== self::SECRET_BYTES[$algorithm]) {
            throw new KeyException('invalid_length', 'The secret key has the wrong length for its algorithm.');
        }
        if ('p256' === $algorithm) {
            $order = (string) hex2bin(self::P256_ORDER_HEX);
            if (str_repeat("\0", 32) === $bytes || Bytes::compare($bytes, $order) >= 0) {
                throw new KeyException('invalid_key', 'The secret key is not a valid key for its algorithm.');
            }
        }
    }

    /** Builds a secret key from its parts. Throws {@see KeyException}. */
    public static function makeSecretKey(string $role, string $algorithm, string $bytes): SecretKey
    {
        if (!isset(self::SECRET_BYTES[$algorithm]) || !\in_array($role, self::ROLES, true)) {
            throw new KeyException('invalid_key', 'The secret key is not a valid key for its algorithm.');
        }
        self::checkSecret($algorithm, $bytes);

        return new SecretKey($role, $algorithm, $bytes);
    }

    /** Reads `cgsk_<role>_…`. Throws {@see KeyException}; the message never contains the key. */
    public static function parseSecretKey(string $text): SecretKey
    {
        $read = self::read($text, 'sk');

        return self::makeSecretKey($read['role'], $read['algorithm'], $read['bytes']);
    }

    /** `cgsk_<role>_…` for a secret key. */
    public static function formatSecretKey(SecretKey $key): string
    {
        self::checkSecret($key->algorithm, $key->bytes());

        return self::format('sk', $key->role, $key->algorithm, $key->bytes());
    }

    /** The OpenSSL private key for a P-256 scalar. */
    public static function p256PrivateKey(string $scalar): \OpenSSLAsymmetricKey
    {
        // ECPrivateKey (RFC 5915) without the public key: OpenSSL computes it
        $der = (string) hex2bin('30310201010420') . $scalar . (string) hex2bin('a00a06082a8648ce3d030107');
        $pem = "-----BEGIN EC PRIVATE KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END EC PRIVATE KEY-----\n";
        $key = @openssl_pkey_get_private($pem);
        while (false !== openssl_error_string()) {
            // drain OpenSSL's error queue
        }
        if (false === $key) {
            throw new KeyException('invalid_key', 'The secret key is not a valid key for its algorithm.');
        }

        return $key;
    }

    /** X then Y, 32 bytes each, of an OpenSSL P-256 key. */
    public static function p256Point(\OpenSSLAsymmetricKey $key): string
    {
        $details = openssl_pkey_get_details($key);
        $ec = \is_array($details) && \is_array($details['ec'] ?? null) ? $details['ec'] : [];
        $x = \is_string($ec['x'] ?? null) ? $ec['x'] : '';
        $y = \is_string($ec['y'] ?? null) ? $ec['y'] : '';
        if (\strlen($x) > 32 || \strlen($y) > 32 || ($ec['curve_name'] ?? '') !== 'prime256v1') {
            throw new KeyException('invalid_key', 'The key is not a P-256 key.');
        }

        return str_pad($x, 32, "\0", \STR_PAD_LEFT) . str_pad($y, 32, "\0", \STR_PAD_LEFT);
    }

    /** The public key of a secret key, with the same role. */
    public static function publicKeyOf(SecretKey $key): PublicKey
    {
        self::checkSecret($key->algorithm, $key->bytes());
        if ('p256' === $key->algorithm) {
            self::requireOpenssl();

            return self::makePublicKey($key->role, 'p256', self::p256Point(self::p256PrivateKey($key->bytes())));
        }
        self::requireSodium();
        $seed = $key->bytes();
        \assert('' !== $seed);
        $pair = sodium_crypto_sign_seed_keypair($seed);
        $public = sodium_crypto_sign_publickey($pair);
        sodium_memzero($pair);

        return self::makePublicKey($key->role, 'ed25519', $public);
    }

    /** ECDSA signatures have two valid forms; signers write the one with the smaller S. */
    public static function lowS(string $signature): string
    {
        if (64 !== \strlen($signature)) {
            throw new KeyException('invalid_length', 'An ECDSA P-256 signature is 64 bytes.');
        }
        $order = (string) hex2bin(self::P256_ORDER_HEX);
        $s = substr($signature, 32);
        if (Bytes::compare($s, Bytes::half($order)) <= 0) {
            return $signature;
        }

        return substr($signature, 0, 32) . Bytes::subtract($order, $s);
    }

    /** A {@see SigningKey} for a secret key held in memory. */
    public static function localSigningKey(SecretKey $key): SigningKey
    {
        return new LocalSigningKey($key, self::publicKeyOf($key));
    }

    public static function requireSodium(): void
    {
        if (!\function_exists('sodium_crypto_sign_detached')) {
            throw new MissingExtensionException('ext-sodium', 'Ed25519 signing keys need the PHP extension sodium (ext-sodium), which ships with PHP: enable it in php.ini');
        }
    }

    public static function requireOpenssl(): void
    {
        if (!\function_exists('openssl_sign')) {
            throw new MissingExtensionException('ext-openssl', 'P-256 signing keys need the PHP extension openssl (ext-openssl): enable it in php.ini');
        }
    }
}
