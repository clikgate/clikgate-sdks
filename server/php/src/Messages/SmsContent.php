<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** The filled content of an SMS. */
final class SmsContent
{
    public function __construct(public readonly string $text) {}
}
