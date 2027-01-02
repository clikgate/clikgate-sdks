<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** What Clikgate took of a list of opt-outs or delivery reports, and what it refused, by position. */
final class MessageReportResult extends Model
{
    public readonly int $accepted;
    /** @var list<array{index: int, code: string}> */
    public readonly array $rejected;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->accepted = self::int($data, 'accepted') ?? 0;
        $this->rejected = \array_map(static fn(array $x): array => ['index' => self::int($x, 'index') ?? 0, 'code' => self::string($x, 'code')], self::maps($data, 'rejected'));
    }
}
