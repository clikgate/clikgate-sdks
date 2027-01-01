<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A referral code: a custom code made by hand, or a programme code (read-only here). */
final class ReferralCode extends Model
{
    public readonly string $object;
    /** `cod_…` */
    public readonly string $id;
    public readonly string $code;
    /** `custom` or `program`. */
    public readonly string $origin;
    /** `active` or `disabled`. */
    public readonly string $status;
    public readonly string $programId;
    public readonly ReferralCodeOwnerInfo $owner;
    public readonly ?string $label;
    public readonly ?string $validFrom;
    public readonly ?string $validUntil;
    public readonly ?int $maxUses;
    /** @var list<string> `ios`, `android`, `web`; empty: every platform */
    public readonly array $platforms;
    /** @var list<string> ISO 3166-1 alpha-2 codes; empty: every country */
    public readonly array $countries;
    public readonly int $uses;
    public readonly ?string $firstUsedAt;
    /** True after the first use: `code` and `programId` can't change any more. */
    public readonly bool $locked;
    public readonly ?string $linkId;
    /** The short link. */
    public readonly ?string $url;
    /** The programme's code URL for this code, or null. */
    public readonly ?string $codeUrl;
    public readonly ?string $qrPath;
    /** Null for programme codes. */
    public readonly ?ReferralCodeCreator $createdBy;
    public readonly ?string $createdAt;
    public readonly ?string $updatedAt;
    /** Null when the answer doesn't carry stats. */
    public readonly ?ReferralCodeStats $stats;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->code = self::string($data, 'code');
        $this->origin = self::string($data, 'origin');
        $this->status = self::string($data, 'status');
        $this->programId = self::string($data, 'program_id');
        $this->owner = new ReferralCodeOwnerInfo(self::map($data, 'owner') ?? []);
        $this->label = self::str($data, 'label');
        $this->validFrom = self::str($data, 'valid_from');
        $this->validUntil = self::str($data, 'valid_until');
        $this->maxUses = self::int($data, 'max_uses');
        $this->platforms = self::strings($data, 'platforms');
        $this->countries = self::strings($data, 'countries');
        $this->uses = self::int($data, 'uses') ?? 0;
        $this->firstUsedAt = self::str($data, 'first_used_at');
        $this->locked = self::bool($data, 'locked') ?? false;
        $this->linkId = self::str($data, 'link_id');
        $this->url = self::str($data, 'url');
        $this->codeUrl = self::str($data, 'code_url');
        $this->qrPath = self::str($data, 'qr_path');
        $createdBy = self::map($data, 'created_by');
        $this->createdBy = null === $createdBy ? null : new ReferralCodeCreator($createdBy);
        $this->createdAt = self::str($data, 'created_at');
        $this->updatedAt = self::str($data, 'updated_at');
        $stats = self::map($data, 'stats');
        $this->stats = null === $stats ? null : new ReferralCodeStats($stats);
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
