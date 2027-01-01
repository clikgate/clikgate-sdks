<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One free 8-character referral code (`referralCodes->suggest()`). */
final class ReferralCodeSuggestion extends Model
{
    public readonly string $object;
    public readonly string $code;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->code = self::string($data, 'code');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
