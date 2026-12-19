<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** A push message to send: `$message->push` is its filled content. */
final class PushMessage extends Message
{
    /** @internal made by the SDK from a send request */
    public function __construct(
        string $id,
        #[\SensitiveParameter]
        string $customerId,
        bool $livemode,
        ?string $flowId,
        ?string $stepId,
        ?string $purpose,
        string $expiresAt,
        #[\SensitiveParameter]
        mixed $contact,
        #[\SensitiveParameter]
        public readonly PushContent $push,
    ) {
        parent::__construct($id, 'push', $customerId, $livemode, $flowId, $stepId, $purpose, $expiresAt, $contact);
    }
}
