<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** `send_request.failed`: a message for your own server that wasn't sent, and won't be tried again. */
final class SendRequestFailure extends Model
{
    public readonly string $object;
    /** The message's ID (`srq_…`): `$message->id` in your send function. */
    public readonly string $id;
    /** `email`, `sms` or `push`. */
    public readonly string $channel;
    public readonly string $status;
    /** Why: `provider_rejected`, `missing_variable`, `no_contact`, … */
    public readonly string $code;
    public readonly string $flowId;
    public readonly string $stepId;
    public readonly string $failedAt;
    /** Your customer ID; null for a person without one, and in private mode. Never log it. */
    public readonly ?string $customerId;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->channel = self::string($data, 'channel');
        $this->status = self::string($data, 'status');
        $this->code = self::string($data, 'code');
        $this->flowId = self::string($data, 'flow_id');
        $this->stepId = self::string($data, 'step_id');
        $this->failedAt = self::string($data, 'failed_at');
        $this->customerId = self::str($data, 'customer_id');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
