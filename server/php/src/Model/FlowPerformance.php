<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The flow map: every step and arrow with its numbers. */
final class FlowPerformance extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly ?string $versionId;
    public readonly ?string $dateFrom;
    public readonly ?string $dateTo;
    /** @var list<StepPerformance> */
    public readonly array $steps;
    /** @var list<ArrowPerformance> */
    public readonly array $arrows;
    public readonly ?string $biggestDropStepId;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->versionId = self::str($data, 'version_id');
        $this->dateFrom = self::str($data, 'date_from');
        $this->dateTo = self::str($data, 'date_to');
        $this->steps = \array_map(static fn(array $x): StepPerformance => new StepPerformance($x), self::maps($data, 'steps'));
        $this->arrows = \array_map(static fn(array $x): ArrowPerformance => new ArrowPerformance($x), self::maps($data, 'arrows'));
        $this->biggestDropStepId = self::str($data, 'biggest_drop_step_id');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('steps', $wire)) {
            $out['steps'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->steps);
        }
        if (\array_key_exists('arrows', $wire)) {
            $out['arrows'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->arrows);
        }

        return $out;
    }
}
