<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The tags in use, most used first (up to 200). */
final class TagList extends Model
{
    /** @var list<TagCount> */
    public readonly array $data;

    /** @param array<string, mixed> $wire */
    public function __construct(array $wire)
    {
        parent::__construct($wire);
        $this->data = \array_map(static fn(array $m): TagCount => new TagCount($m), self::maps($wire, 'data'));
    }

    protected function derived(): array
    {
        return ['data' => \array_map(static fn(Model $m): array => $m->toArray(), $this->data)];
    }
}
