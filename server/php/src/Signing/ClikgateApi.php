<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The signing calls of Clikgate's API, made over the outgoing connection with the server API key.
 *
 * @phpstan-type Leased array{lease_id: string, lease_seconds: int|float, request?: mixed}
 * @phpstan-type LeaseAnswer array{requests: list<Leased>, revoked_key_ids: list<string>}
 */
interface ClikgateApi
{
    /** `live` or `test`, from the API key. */
    public function mode(): string;

    /**
     * `POST /v1/signing/requests/lease`: waits up to `wait_seconds` for requests.
     *
     * @param array<string, mixed> $body
     *
     * @return LeaseAnswer
     */
    public function lease(array $body): array;

    /**
     * `POST /v1/signing/requests/{id}/result`. Returns `accepted`, `lease_expired`, `already_completed`,
     * `signature_rejected` or `key_revoked`.
     *
     * @param array<string, mixed> $response
     */
    public function result(string $requestId, string $leaseId, array $response): string;

    /** `GET /v1/signing/requests/{id}`, for the review page. */
    public function getRequest(string $requestId): mixed;

    /** `POST /v1/signing/requests/{id}/approval`. */
    public function submitApproval(string $requestId, string $token): void;

    /**
     * `POST /v1/signing/revocations`.
     *
     * @param array{signed: string, signatures: list<array{kid: string, sig: string}>} $notice
     */
    public function submitRevocation(array $notice): void;
}
