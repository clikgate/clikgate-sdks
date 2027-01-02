<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An A/B test split by a category. */
final class AbTestBreakdown extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly string $stepId;
    public readonly string $category;
    /** @var list<AbCategoryRow> */
    public readonly array $rows;
    public readonly ?string $note;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->stepId = self::string($data, 'step_id');
        $this->category = self::string($data, 'category');
        $this->rows = \array_map(static fn(array $x): AbCategoryRow => new AbCategoryRow($x), self::maps($data, 'rows'));
        $this->note = self::str($data, 'note');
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
