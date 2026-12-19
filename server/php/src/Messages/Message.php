<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/**
 * What a send function gets: an {@see EmailMessage}, an {@see SmsMessage} or a {@see PushMessage}. Printed, logged or
 * made into JSON, it shows its ID and channel only.
 */
abstract class Message implements \JsonSerializable, \Stringable
{
    /** @internal made by the SDK from a send request */
    public function __construct(
        /** The request's ID (`srq_…`). It never changes for one message: give it to a provider that takes an idempotency key. */
        public readonly string $id,
        /** `email`, `sms` or `push`. */
        public readonly string $channel,
        #[\SensitiveParameter]
        public readonly string $customerId,
        /** False for a Test request. */
        public readonly bool $livemode,
        public readonly ?string $flowId,
        public readonly ?string $stepId,
        /** `marketing` or `service`. */
        public readonly ?string $purpose,
        public readonly string $expiresAt,
        /** What `onContact` returned; null without one. */
        #[\SensitiveParameter]
        public readonly mixed $contact,
    ) {}

    /** @return array{id: string, channel: string} */
    public function jsonSerialize(): array
    {
        return ['id' => $this->id, 'channel' => $this->channel];
    }

    /** @return array{id: string, channel: string} */
    public function __debugInfo(): array
    {
        return $this->jsonSerialize();
    }

    public function __toString(): string
    {
        return "Message(id: {$this->id}, channel: {$this->channel})";
    }
}
