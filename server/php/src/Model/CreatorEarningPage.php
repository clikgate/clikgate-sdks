<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One page of `creatorProgramme->listEarningsPage()`. */
final class CreatorEarningPage extends Model
{
    public readonly string $object;
    /** @var list<CreatorEarning> */
    public readonly array $data;
    public readonly bool $hasMore;
    public readonly ?string $nextCursor;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = \array_map(static fn(array $x): CreatorEarning => new CreatorEarning($x), self::maps($data, 'data'));
        $this->hasMore = self::bool($data, 'has_more') ?? false;
        $this->nextCursor = self::str($data, 'next_cursor');
    }
}
