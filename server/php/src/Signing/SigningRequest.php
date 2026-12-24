<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * A signing request from Clikgate, read and checked. `publisher` and `approver` are Clikgate's claims, never proof.
 *
 * @phpstan-type Person array{type: string, id?: string, email?: string, role?: string, api_key_prefix?: string}
 * @phpstan-type Renews array{documents: list<string>, signatures: list<list<array{kid: string, sig: string}>>}
 */
final class SigningRequest
{
    /**
     * @param string       $purpose     `publish`, `preview`, `setup_check`, `settings` or `withdraw`
     * @param string       $mode        `live` or `test`
     * @param Person       $publisher
     * @param Person|null  $approver
     * @param list<string> $documents   the canonical text of each document: 1 to 10
     * @param list<string> $approvals   approval tokens handed in by the organisation's approval page
     * @param Renews|null  $renews      for a renewal: the documents it renews, as they were signed, and their
     *                                  signatures; null when the request brought none, or one that doesn't read
     * @param Renews|null  $withdraws   for a withdrawal: the message it takes away, as it was signed, and its
     *                                  signatures (one document); null when the request brought none, or one
     *                                  that doesn't read
     */
    public function __construct(
        public readonly string $id,
        public readonly string $purpose,
        public readonly string $organizationId,
        public readonly string $mode,
        public readonly int $createdAt,
        public readonly int $expiresAt,
        public readonly array $publisher,
        public readonly ?array $approver,
        public readonly array $documents,
        public readonly JsonObject $info,
        public readonly array $approvals,
        public readonly ?string $signerState,
        public readonly ?array $renews = null,
        public readonly ?array $withdraws = null,
    ) {}
}
