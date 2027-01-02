<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The result of `creatorProgramme->getMilestones()` (`object` `list`, not paged). */
final class CreatorMilestoneList extends Model
{
    public readonly string $object;
    /** @var list<CreatorMilestoneSetting> */
    public readonly array $data;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = \array_map(static fn(array $x): CreatorMilestoneSetting => new CreatorMilestoneSetting($x), self::maps($data, 'data'));
    }
}
