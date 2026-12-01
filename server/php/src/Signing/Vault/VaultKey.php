<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

use Clikgate\Signing\Bytes;
use Clikgate\Signing\Hidden;
use Clikgate\Signing\Keys;
use Clikgate\Signing\PublicKey;
use Clikgate\Signing\Signatures;
use Clikgate\Signing\SigningKey;

/**
 * A key that stays in a key vault. `signRaw` gets what the vault must sign (the signing input for Ed25519, its
 * SHA-256 for P-256) and returns the vault's answer as it came: 64 raw bytes, or DER for ECDSA.
 *
 * @internal
 */
final class VaultKey implements SigningKey
{
    private readonly PublicKey $publicKey;

    /**
     * @param callable(string): array{signature: string, der: bool} $signRaw
     */
    public function __construct(private readonly string $source, string $role, private readonly string $algorithm, string $publicBytes, callable $signRaw)
    {
        $this->publicKey = Keys::makePublicKey($role, $algorithm, $publicBytes);
        // The closure holds the vault sign-in: kept outside the object's properties
        Hidden::set($this, 'signRaw', \Closure::fromCallable($signRaw));
    }

    public function publicKey(): PublicKey
    {
        return $this->publicKey;
    }

    public function source(): string
    {
        return $this->source;
    }

    public function sign(string $input): string
    {
        $answer = self::answer(Hidden::closure($this, 'signRaw')('ed25519' === $this->algorithm ? $input : Bytes::sha256($input)));
        if ('ed25519' === $this->algorithm) {
            return $answer['signature'];
        }
        $raw = $answer['der'] ? Signatures::ecdsaDerToRaw($answer['signature']) : $answer['signature'];
        if (null === $raw || 64 !== \strlen($raw)) {
            throw new VaultException("{$this->source} returned a signature that can't be read");
        }

        return Keys::lowS($raw);
    }

    /** @return array{signature: string, der: bool} */
    private static function answer(mixed $value): array
    {
        if (!\is_array($value) || !\is_string($value['signature'] ?? null) || !\is_bool($value['der'] ?? null)) {
            throw new VaultException('the key vault returned an answer that can\'t be read');
        }

        return ['signature' => $value['signature'], 'der' => $value['der']];
    }

    /** @return array<string, string> */
    public function __debugInfo(): array
    {
        return ['key_id' => $this->publicKey->keyId, 'role' => $this->publicKey->role, 'source' => $this->source];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
