<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Http;
use Clikgate\Signing\HttpResponse;

/** An {@see Http} that answers with a closure and keeps every call. */
final class FakeHttp implements Http
{
    /** @var list<array{0: string, 1: string, 2: array<string, string>, 3: ?string}> */
    public array $calls = [];
    /** @var \Closure(string, string, array<string, string>, ?string): HttpResponse */
    private readonly \Closure $answer;

    /** @param callable(string, string, array<string, string>, ?string): HttpResponse $answer */
    public function __construct(callable $answer)
    {
        $this->answer = \Closure::fromCallable($answer);
    }

    public function request(string $method, string $url, array $headers, ?string $body = null, float $timeout = 10.0): HttpResponse
    {
        $this->calls[] = [$method, $url, $headers, $body];

        return ($this->answer)($method, $url, $headers, $body);
    }
}
