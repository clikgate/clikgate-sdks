<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One page of question answers, newest first. */
final class QuestionAnswerPage extends Model
{
    /** @var list<QuestionAnswer> */
    public readonly array $data;
    public readonly bool $hasMore;
    public readonly ?string $nextCursor;

    /** @param array<string, mixed> $wire */
    public function __construct(array $wire)
    {
        parent::__construct($wire);
        $this->data = \array_map(static fn(array $m): QuestionAnswer => new QuestionAnswer($m), self::maps($wire, 'data'));
        $this->hasMore = self::bool($wire, 'has_more') ?? false;
        $this->nextCursor = self::str($wire, 'next_cursor');
    }

    protected function derived(): array
    {
        return ['data' => \array_map(static fn(Model $m): array => $m->toArray(), $this->data)];
    }
}
