<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** A problem in the signing settings: what is wrong and on which line (0 when the settings came from code). */
final class RulesException extends \RuntimeException
{
    public readonly string $reason;

    public function __construct(string $message, public readonly int $settingsLine = 0)
    {
        $this->reason = $message;
        parent::__construct($settingsLine > 0 ? "signing settings, line {$settingsLine}: {$message}" : "signing settings: {$message}");
    }
}
