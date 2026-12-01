<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * A signing request from Clikgate, read and checked. `publisher` and `approver` are Clikgate's claims, never proof.
 *
 * @phpstan-type Person array{type: string, id?: string, email?: string, role?: string, api_key_prefix?: string}
 */
final class SigningRequest
{
    /**
     * @param string       $purpose     `publish`, `preview` or `setup_check`
     * @param string       $mode        `live` or `test`
     * @param Person       $publisher
     * @param Person|null  $approver
     * @param list<string> $documents   the canonical text of each document: 1 to 10
     * @param list<string> $approvals   approval tokens handed in by the organisation's approval page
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
    ) {}
}
