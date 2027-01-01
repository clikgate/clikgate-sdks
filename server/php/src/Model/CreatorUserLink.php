<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The link between a creator and a user of your app (`object` `partner_user_link`). */
final class CreatorUserLink extends Model
{
    public readonly string $object;
    public readonly ?string $partnerId;
    public readonly ?string $programId;
    public readonly bool $linked;
    /** Your own user ID, or null when unlinked. */
    public readonly ?string $externalUserId;
    /** `per_…`, or null. */
    public readonly ?string $personId;
    public readonly ?string $linkedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->partnerId = self::str($data, 'partner_id');
        $this->programId = self::str($data, 'program_id');
        $this->linked = self::bool($data, 'linked') ?? false;
        $this->externalUserId = self::str($data, 'external_user_id');
        $this->personId = self::str($data, 'person_id');
        $this->linkedAt = self::str($data, 'linked_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
