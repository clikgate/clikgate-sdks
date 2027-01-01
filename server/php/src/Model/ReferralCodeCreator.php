<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Who made a custom referral code. */
final class ReferralCodeCreator extends Model
{
    /** The kind of creator (e.g. `user`), as the API sends it. */
    public readonly string $type;
    public readonly ?string $id;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->type = self::string($data, 'type');
        $this->id = self::str($data, 'id');
    }
}
