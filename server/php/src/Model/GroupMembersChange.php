<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The result of `segments->addMembers()` and `segments->removeMembers()`. */
final class GroupMembersChange extends Model
{
    /** Added (or removed) now. */
    public readonly int $changed;
    /** Already in the group (or not in it). */
    public readonly int $unchanged;
    /** No customer with that ID in the Customer Trail. */
    public readonly int $notFound;
    /** Members now; null when fewer than 10. */
    public readonly ?int $size;
    public readonly string $sizeText;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->changed = self::int($data, 'changed') ?? 0;
        $this->unchanged = self::int($data, 'unchanged') ?? 0;
        $this->notFound = self::int($data, 'not_found') ?? 0;
        $this->size = self::int($data, 'size');
        $this->sizeText = self::string($data, 'size_text');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
