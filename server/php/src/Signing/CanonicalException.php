<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** A text that isn't canonical JSON, or a value that has no canonical form. `code` is the reader's or writer's code. */
final class CanonicalException extends \RuntimeException
{
    public function __construct(public readonly string $errorCode, public readonly int $offset = -1)
    {
        parent::__construct($offset >= 0 ? "not canonical JSON: {$errorCode} at {$offset}" : "not canonical JSON: {$errorCode}");
    }
}
