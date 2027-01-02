<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The answer of `installations->reportPushResults()`: one outcome per item, in order. */
final class PushResults extends Model
{
    /** `push_results` */
    public readonly string $object;
    /** @var list<PushResultOutcome> */
    public readonly array $results;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->results = \array_map(static fn(array $x): PushResultOutcome => new PushResultOutcome($x), self::maps($data, 'results'));
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $out = [];
        if (\array_key_exists('results', $this->wireData())) {
            $out['results'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->results);
        }

        return $out;
    }
}
