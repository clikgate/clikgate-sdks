<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The answer to `flows->addPeople()`, `addSegment()`, `removePeople()` and `removeEveryone()`. */
final class FlowPeopleResult extends Model
{
    public readonly string $object;
    /** People asked for. */
    public readonly int $accepted;
    /** Customer IDs Clikgate doesn't know (never listed back). */
    public readonly int $unknown;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->accepted = self::int($data, 'accepted') ?? 0;
        $this->unknown = self::int($data, 'unknown') ?? 0;
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
