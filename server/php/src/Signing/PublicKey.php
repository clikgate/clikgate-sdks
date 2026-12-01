<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** A public key: its role, algorithm, bytes, key ID and text. Not secret. */
final class PublicKey
{
    /**
     * @param string $role      `live`, `backup` or `test`
     * @param string $algorithm `ed25519` or `p256`
     * @param string $bytes     Ed25519: the 32-byte public key. P-256: X then Y, 32 bytes each, big-endian.
     * @param string $keyId     16 characters, the same for this key whatever its role
     * @param string $text      `cgpk_<role>_…`
     */
    public function __construct(
        public readonly string $role,
        public readonly string $algorithm,
        public readonly string $bytes,
        public readonly string $keyId,
        public readonly string $text,
    ) {}
}
