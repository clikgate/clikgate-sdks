<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/** @internal The mail server said no at one step. */
final class SmtpRefused extends \RuntimeException
{
    public function __construct(public readonly int $reply, public readonly string $step)
    {
        parent::__construct("{$reply} {$step}");
    }
}
