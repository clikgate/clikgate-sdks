<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** An SMS to send: `$message->sms` is its filled content. */
final class SmsMessage extends Message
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
        public readonly SmsContent $sms,
    ) {
        parent::__construct($id, 'sms', $customerId, $livemode, $flowId, $stepId, $purpose, $expiresAt, $contact);
    }
}
