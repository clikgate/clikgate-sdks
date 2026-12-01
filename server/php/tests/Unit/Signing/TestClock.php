<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Http\Clock;

/** A clock that only moves when told; sleeping moves it and is recorded. */
final class TestClock implements Clock
{
    /** @var list<int> */
    public array $sleeps = [];

    public function __construct(public int $ms) {}

    public function nowMs(): int
    {
        return $this->ms;
    }

    public function sleepMs(int $ms): void
    {
        $this->sleeps[] = $ms;
        $this->ms += $ms;
    }
}
