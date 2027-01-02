<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A flow's results split by a category. */
final class FlowBreakdown extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly string $category;
    public readonly ?string $dateFrom;
    public readonly ?string $dateTo;
    /** @var list<BreakdownRow> */
    public readonly array $rows;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->category = self::string($data, 'category');
        $this->dateFrom = self::str($data, 'date_from');
        $this->dateTo = self::str($data, 'date_to');
        $this->rows = \array_map(static fn(array $x): BreakdownRow => new BreakdownRow($x), self::maps($data, 'rows'));
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('rows', $wire)) {
            $out['rows'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->rows);
        }

        return $out;
    }
}
