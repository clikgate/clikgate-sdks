<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One page of `flows->listPage()`, with the period totals. */
final class FlowPage extends Model
{
    public readonly string $object;
    /** @var list<FlowListItem> */
    public readonly array $data;
    public readonly bool $hasMore;
    public readonly ?string $nextCursor;
    public readonly ?int $liveFlows;
    /** Live flows the plan allows; null when agreed with you. */
    public readonly ?int $liveFlowLimit;
    public readonly ?bool $stopped;
    public readonly ?string $periodFrom;
    public readonly ?string $periodTo;
    public readonly ?int $conversions;
    public readonly ?string $conversionsText;
    public readonly ?int $revenue;
    public readonly ?string $currency;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = \array_map(static fn(array $x): FlowListItem => new FlowListItem($x), self::maps($data, 'data'));
        $this->hasMore = self::bool($data, 'has_more') ?? false;
        $this->nextCursor = self::str($data, 'next_cursor');
        $this->liveFlows = self::int($data, 'live_flows');
        $this->liveFlowLimit = self::int($data, 'live_flow_limit');
        $this->stopped = self::bool($data, 'stopped');
        $this->periodFrom = self::str($data, 'period_from');
        $this->periodTo = self::str($data, 'period_to');
        $this->conversions = self::int($data, 'conversions');
        $this->conversionsText = self::str($data, 'conversions_text');
        $this->revenue = self::int($data, 'revenue');
        $this->currency = self::str($data, 'currency');
        $this->hidden = self::hiddenMap($data);
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('data', $wire)) {
            $out['data'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->data);
        }
        if ([] === ($wire['hidden'] ?? null)) {
            $out['hidden'] = new \stdClass();
        }

        return $out;
    }
}
