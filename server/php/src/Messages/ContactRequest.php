<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** What `onContact` gets. Printed, it doesn't show the customer ID. */
final class ContactRequest
{
    /** @param string $channel `email`, `sms` or `push` */
    public function __construct(#[\SensitiveParameter] public readonly string $customerId, public readonly string $channel) {}

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['channel' => $this->channel];
    }
}
