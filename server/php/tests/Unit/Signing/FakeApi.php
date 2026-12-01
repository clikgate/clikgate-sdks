<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\ClikgateApi;

/** A {@see ClikgateApi} that offers nothing and keeps what it was sent. */
final class FakeApi implements ClikgateApi
{
    /** @var list<array<string, mixed>> */
    public array $leases = [];

    public function __construct(private readonly string $mode) {}

    public function mode(): string
    {
        return $this->mode;
    }

    public function lease(array $body): array
    {
        $this->leases[] = $body;

        return ['requests' => [], 'revoked_key_ids' => []];
    }

    public function result(string $requestId, string $leaseId, array $response): string
    {
        return 'accepted';
    }

    public function getRequest(string $requestId): mixed
    {
        return null;
    }

    public function submitApproval(string $requestId, string $token): void {}

    public function submitRevocation(array $notice): void {}
}
