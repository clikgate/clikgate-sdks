<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Delivery counts per push step of a flow (`flows->pushResults()`). */
final class FlowPushResults extends Model
{
    /** `list` */
    public readonly string $object;
    public readonly string $flowId;
    /** @var list<FlowPushStepResult> */
    public readonly array $data;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->data = \array_map(static fn(array $x): FlowPushStepResult => new FlowPushStepResult($x), self::maps($data, 'data'));
    }

    protected function derived(): array
    {
        $out = [];
        if (\array_key_exists('data', $this->wireData())) {
            $out['data'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->data);
        }

        return $out;
    }
}
