<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One entry of a customer's timeline. */
final class TimelineEntry extends Model
{
    /** `click`, `install`, `app_open`, `link_arrival`, `goal`, `payment`, `referred`, `referral_made`, `inapp_seen`, `inapp_tapped`, `signed_up`, `status_changed`, `segment_entered`, `segment_left`, `attributes_changed`, `custom_event`, or a newer type. */
    public readonly string $type;
    public readonly string $occurredAt;
    /** The UTC day, for grouping. */
    public readonly string $day;
    /** `app`, `web`, `server`, `payment_provider` or `clikgate`. */
    public readonly string $source;
    /** Anonymous activity that joined at sign-up. */
    public readonly bool $beforeSignUp;
    public readonly bool $afterFirstPayment;
    /** @var array<string, mixed> IDs only */
    public readonly array $details;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->type = self::string($data, 'type');
        $this->occurredAt = self::string($data, 'occurred_at');
        $this->day = self::string($data, 'day');
        $this->source = self::string($data, 'source');
        $this->beforeSignUp = self::bool($data, 'before_sign_up') ?? false;
        $this->afterFirstPayment = self::bool($data, 'after_first_payment') ?? false;
        $this->details = self::map($data, 'details') ?? [];
    }
}
