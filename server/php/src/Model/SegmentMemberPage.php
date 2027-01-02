<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One page of `segments->members()`, with the exact number of members (`total`). */
final class SegmentMemberPage extends Model
{
    /** @var list<SegmentMember> */
    public readonly array $data;
    public readonly bool $hasMore;
    public readonly ?string $nextCursor;
    public readonly int $total;

    /** @param array<string, mixed> $wire */
    public function __construct(array $wire)
    {
        parent::__construct($wire);
        $this->data = \array_map(static fn(array $m): SegmentMember => new SegmentMember($m), self::maps($wire, 'data'));
        $this->hasMore = self::bool($wire, 'has_more') ?? false;
        $this->nextCursor = self::str($wire, 'next_cursor');
        $this->total = self::int($wire, 'total') ?? 0;
    }

    protected function derived(): array
    {
        return ['data' => \array_map(static fn(Model $m): array => $m->toArray(), $this->data)];
    }
}
