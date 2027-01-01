<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Whether a referral code is free to use (`referralCodes->check()`). */
final class ReferralCodeCheck extends Model
{
    public readonly string $object;
    /** The code as the API reads it (upper case). */
    public readonly string $code;
    public readonly bool $available;
    /** `taken`, `invalid` or null when available. */
    public readonly ?string $reason;
    public readonly ?string $message;
    /** @var list<string> 3 free codes when not available */
    public readonly array $suggestions;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->code = self::string($data, 'code');
        $this->available = self::bool($data, 'available') ?? false;
        $this->reason = self::str($data, 'reason');
        $this->message = self::str($data, 'message');
        $this->suggestions = self::strings($data, 'suggestions');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
