<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** A PHP extension a key or a rule needs isn't loaded. The message names what to enable. */
final class MissingExtensionException extends \RuntimeException
{
    public function __construct(public readonly string $extension, string $message)
    {
        parent::__construct($message);
    }
}
