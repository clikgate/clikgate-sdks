<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The result of `creatorProgramme->listStatementAdjustments()` (`object` `list`, not paged). */
final class CreatorStatementAdjustmentList extends Model
{
    public readonly string $object;
    /** @var list<CreatorStatementAdjustment> */
    public readonly array $data;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = \array_map(static fn(array $x): CreatorStatementAdjustment => new CreatorStatementAdjustment($x), self::maps($data, 'data'));
    }
}
