<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** Clikgate answered a signing call with an error. */
final class ApiException extends \RuntimeException
{
    public function __construct(public readonly int $status, public readonly string $errorCode)
    {
        parent::__construct("Clikgate answered {$status} {$errorCode}");
    }
}
