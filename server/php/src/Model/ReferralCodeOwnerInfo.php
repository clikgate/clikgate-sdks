<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Who owns a referral code. */
final class ReferralCodeOwnerInfo extends Model
{
    /** `person`, `partner` or `campaign`. */
    public readonly string $type;
    /** The owner's referrer in the programme (`rfr_…`). */
    public readonly ?string $referrerId;
    /** For a partner owner (`prt_…`). */
    public readonly ?string $partnerId;
    public readonly ?string $displayName;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->type = self::string($data, 'type');
        $this->referrerId = self::str($data, 'referrer_id');
        $this->partnerId = self::str($data, 'partner_id');
        $this->displayName = self::str($data, 'display_name');
    }
}
