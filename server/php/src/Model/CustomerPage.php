<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One page of `customers->list()`: `data`, `hasMore`, `nextCursor`, the organisation's `columns` and `privateMode`. */
final class CustomerPage extends Model
{
    /** @var list<Customer> */
    public readonly array $data;
    public readonly bool $hasMore;
    public readonly ?string $nextCursor;
    /** @var list<string> the columns this organisation has */
    public readonly array $columns;
    public readonly bool $privateMode;

    /** @param array<string, mixed> $wire */
    public function __construct(array $wire)
    {
        parent::__construct($wire);
        $this->data = \array_map(static fn(array $c): Customer => new Customer($c), self::maps($wire, 'data'));
        $this->hasMore = self::bool($wire, 'has_more') ?? false;
        $this->nextCursor = self::str($wire, 'next_cursor');
        $this->columns = self::strings($wire, 'columns');
        $this->privateMode = self::bool($wire, 'private_mode') ?? false;
    }

    protected function derived(): array
    {
        return ['data' => \array_map(static fn(Model $m): array => $m->toArray(), $this->data)];
    }
}
