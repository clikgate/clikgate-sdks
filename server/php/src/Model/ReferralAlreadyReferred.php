<?php

declare(strict_types=1);

namespace Clikgate\Model;

/**
 * A new user's later referral attempt in another programme, as `referral.already_referred` webhooks show it: the IDs
 * only. A new user is credited in one programme only, the first whose link or code they used.
 */
final class ReferralAlreadyReferred extends Model
{
    /** `ref_…`: this attempt (final, earns nothing). */
    public readonly string $id;
    public readonly string $programId;
    public readonly string $referrerId;
    /** `already_referred`. */
    public readonly string $status;
    /** `already_referred`. */
    public readonly string $reason;
    /** The referral that got the credit. */
    public readonly string $winningReferralId;
    /** The programme that got the credit. */
    public readonly string $winningProgramId;
    public readonly ?string $createdAt;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->programId = self::string($data, 'program_id');
        $this->referrerId = self::string($data, 'referrer_id');
        $this->status = self::string($data, 'status');
        $this->reason = self::string($data, 'reason');
        $this->winningReferralId = self::string($data, 'winning_referral_id');
        $this->winningProgramId = self::string($data, 'winning_program_id');
        $this->createdAt = self::str($data, 'created_at');
    }
}
