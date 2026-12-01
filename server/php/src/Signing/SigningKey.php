<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Something that signs with one key: a secret key held in memory, or a key that stays inside a key vault.
 * `sign()` takes the signing input and returns the 64-byte signature: Ed25519 over the input, or ECDSA P-256 over
 * its SHA-256 as R then S, with the smaller S.
 */
interface SigningKey
{
    public function publicKey(): PublicKey;

    /** Where the key lives, for the start-up line: `secret key`, `gcp-kms`, `aws-kms`, `azure-kv`. Never the key. */
    public function source(): string;

    /** @throws \Throwable when the key can't sign (a vault that is down) */
    public function sign(string $input): string;
}
