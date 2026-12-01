<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** A {@see SigningKey} for a secret key held in memory. */
final class LocalSigningKey implements SigningKey
{
    public function __construct(private readonly SecretKey $key, private readonly PublicKey $publicKey) {}

    public function publicKey(): PublicKey
    {
        return $this->publicKey;
    }

    public function source(): string
    {
        return 'secret key';
    }

    public function sign(string $input): string
    {
        if ('ed25519' === $this->key->algorithm) {
            Keys::requireSodium();
            $seed = $this->key->bytes();
            \assert('' !== $seed);
            $pair = sodium_crypto_sign_seed_keypair($seed);
            $secret = sodium_crypto_sign_secretkey($pair);
            $signature = sodium_crypto_sign_detached($input, $secret);
            sodium_memzero($pair);
            sodium_memzero($secret);

            return $signature;
        }
        Keys::requireOpenssl();
        $der = '';
        if (!openssl_sign($input, $der, Keys::p256PrivateKey($this->key->bytes()), \OPENSSL_ALGO_SHA256)) {
            throw new \RuntimeException('the P-256 key could not sign');
        }
        $raw = \is_string($der) ? Signatures::ecdsaDerToRaw($der) : null;
        if (null === $raw) {
            throw new \RuntimeException('the P-256 signature could not be read');
        }

        return Keys::lowS($raw);
    }

    /** @return array<string, string> */
    public function __debugInfo(): array
    {
        return ['key_id' => $this->publicKey->keyId, 'role' => $this->publicKey->role, 'source' => 'secret key'];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
