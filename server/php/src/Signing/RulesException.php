<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * A problem in the signing settings: what is wrong and on which line (0 when the settings came from code). The
 * message never holds a key: it goes through {@see RulesFile::redact()}.
 */
final class RulesException extends \RuntimeException
{
    public readonly string $reason;

    public function __construct(string $message, public readonly int $settingsLine = 0)
    {
        $this->reason = RulesFile::redact($message);
        parent::__construct(RulesFile::redact($settingsLine > 0 ? "signing settings, line {$settingsLine}: {$message}" : "signing settings: {$message}"));
    }
}
