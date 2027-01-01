<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An adjustment note on a creator's statement (`object` `partner_statement_adjustment`). The amount is shown only: nothing is collected or paid. */
final class CreatorStatementAdjustment extends Model
{
    public readonly string $object;
    /** `psa_…` */
    public readonly ?string $id;
    public readonly ?string $programId;
    public readonly ?string $partnerId;
    /** `YYYY-MM` */
    public readonly ?string $month;
    public readonly ?string $text;
    /** Signed, minor units; null when not given. */
    public readonly ?int $amountMinor;
    public readonly ?string $currency;
    public readonly ?string $createdAt;
    /** Who added the note (in a list). */
    public readonly ?string $createdBy;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::str($data, 'id');
        $this->programId = self::str($data, 'program_id');
        $this->partnerId = self::str($data, 'partner_id');
        $this->month = self::str($data, 'month');
        $this->text = self::str($data, 'text');
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->currency = self::str($data, 'currency');
        $this->createdAt = self::str($data, 'created_at');
        $this->createdBy = self::str($data, 'created_by');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
