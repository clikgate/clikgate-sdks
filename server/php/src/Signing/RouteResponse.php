<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** What the signing route answers: a status, headers and a JSON (or HTML) body. */
final class RouteResponse
{
    /**
     * @param array<string, string> $headers
     */
    public function __construct(public readonly int $status, public readonly array $headers, public readonly string $body) {}
}
