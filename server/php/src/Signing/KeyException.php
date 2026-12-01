<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** A key that can't be read. The message never contains the key. */
final class KeyException extends \RuntimeException
{
    public function __construct(public readonly string $errorCode, string $message)
    {
        parent::__construct($message);
    }
}
