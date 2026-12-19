<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** @internal What became of a request: an outcome to answer with, nothing to answer, or a start that Clikgate refused. */
final class Handled
{
    /** @param array{status: string, code?: string, retry_after_seconds?: int}|null $outcome */
    private function __construct(public readonly ?array $outcome, public readonly bool $startRefused) {}

    /** @param array{status: string, code?: string, retry_after_seconds?: int} $outcome */
    public static function outcome(array $outcome): self
    {
        return new self($outcome, false);
    }

    public static function nothing(): self
    {
        return new self(null, false);
    }

    public static function startRefused(): self
    {
        return new self(null, true);
    }
}
