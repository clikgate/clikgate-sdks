<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** An email to send: `$message->email` is its filled content. */
final class EmailMessage extends Message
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
        public readonly EmailContent $email,
    ) {
        parent::__construct($id, 'email', $customerId, $livemode, $flowId, $stepId, $purpose, $expiresAt, $contact);
    }
}
