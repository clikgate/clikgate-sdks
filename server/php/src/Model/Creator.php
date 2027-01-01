<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A creator of a creator programme (`object` `partner`). Unknown fields are kept. */
final class Creator extends Model
{
    public readonly string $object;
    /** `prt_…` */
    public readonly ?string $id;
    public readonly ?string $programId;
    public readonly ?string $groupId;
    /** `invited`, `applied`, `active`, `paused` or `removed`. */
    public readonly ?string $status;
    public readonly ?string $displayName;
    public readonly ?string $email;
    public readonly ?string $handle;
    /** Your accounting reference, not the linked user. */
    public readonly ?string $externalRef;
    public readonly ?string $code;
    public readonly ?string $linkUrl;
    /** The linked user of your app (your own user ID), or null. */
    public readonly ?string $externalUserId;
    public readonly ?string $joinedAt;
    public readonly ?string $createdAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::str($data, 'id');
        $this->programId = self::str($data, 'program_id');
        $this->groupId = self::str($data, 'group_id');
        $this->status = self::str($data, 'status');
        $this->displayName = self::str($data, 'display_name');
        $this->email = self::str($data, 'email');
        $this->handle = self::str($data, 'handle');
        $this->externalRef = self::str($data, 'external_ref');
        $this->code = self::str($data, 'code');
        $this->linkUrl = self::str($data, 'link_url');
        $this->externalUserId = self::str($data, 'external_user_id');
        $this->joinedAt = self::str($data, 'joined_at');
        $this->createdAt = self::str($data, 'created_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
