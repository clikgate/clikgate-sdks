<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Every segment, with the plan's limit (`limit`, null when unlimited) and how many are `used`. */
final class SegmentList extends Model
{
    /** @var list<Segment> */
    public readonly array $data;
    /** Segments the plan allows (ready-made ones don't count), or null. */
    public readonly ?int $limit;
    public readonly int $used;

    /** @param array<string, mixed> $wire */
    public function __construct(array $wire)
    {
        parent::__construct($wire);
        $this->data = \array_map(static fn(array $s): Segment => new Segment($s), self::maps($wire, 'data'));
        $this->limit = self::int($wire, 'limit');
        $this->used = self::int($wire, 'used') ?? 0;
    }

    protected function derived(): array
    {
        return ['data' => \array_map(static fn(Model $m): array => $m->toArray(), $this->data)];
    }
}
