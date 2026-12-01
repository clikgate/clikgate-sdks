<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * A decimal number of a canonical document, carried as its text (`0.95`), never as a float, so it is written back
 * exactly as it was read.
 */
final class Decimal
{
    public function __construct(public readonly string $text)
    {
        if (!Canonical::isCanonicalNumber($text) || !str_contains($text, '.')) {
            throw new CanonicalException('invalid_number');
        }
    }

    public function __toString(): string
    {
        return $this->text;
    }
}
