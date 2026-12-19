<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** What `onValues` gets: whose values, and which names the message uses. Printed, it doesn't show the customer ID. */
final class ValuesRequest
{
    /**
     * @param list<string> $needed  the names the message uses
     * @param string       $channel `email`, `sms` or `push`
     */
    public function __construct(#[\SensitiveParameter] public readonly string $customerId, public readonly array $needed, public readonly string $channel) {}

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['needed' => $this->needed, 'channel' => $this->channel];
    }
}
