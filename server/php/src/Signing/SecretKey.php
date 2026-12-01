<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** A secret key held in memory. Its bytes never appear in a dump, a log line or an exception. */
final class SecretKey
{
    /**
     * @param string $role      `live`, `backup` or `test`
     * @param string $algorithm `ed25519` or `p256`
     */
    public function __construct(
        public readonly string $role,
        public readonly string $algorithm,
        #[\SensitiveParameter]
        string $bytes,
    ) {
        Hidden::set($this, 'bytes', $bytes);
    }

    /** Ed25519: the 32-byte seed. P-256: the private scalar, 32 bytes, big-endian. */
    public function bytes(): string
    {
        return Hidden::string($this, 'bytes');
    }

    /** @return array<string, string> */
    public function __debugInfo(): array
    {
        return ['role' => $this->role, 'algorithm' => $this->algorithm];
    }

    /** @return array<string, string> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
