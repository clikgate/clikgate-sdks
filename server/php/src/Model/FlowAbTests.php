<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Every A/B test in a flow. */
final class FlowAbTests extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly ?string $dateFrom;
    public readonly ?string $dateTo;
    /** @var list<AbTestResult> */
    public readonly array $tests;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->dateFrom = self::str($data, 'date_from');
        $this->dateTo = self::str($data, 'date_to');
        $this->tests = \array_map(static fn(array $x): AbTestResult => new AbTestResult($x), self::maps($data, 'tests'));
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('tests', $wire)) {
            $out['tests'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->tests);
        }

        return $out;
    }
}
