<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The answer to `discountCodeLists->addCodes()`: counts and row numbers, never the codes. */
final class DiscountCodeUpload extends Model
{
    public readonly string $object;
    public readonly int $added;
    public readonly int $duplicates;
    public readonly int $refused;
    /** @var array<string, mixed> Refused codes by reason, e.g. `looks_personal`. */
    public readonly array $refusedByReason;
    /** @var array<string, mixed> Row numbers (from 1) of the refused codes, by reason. */
    public readonly array $refusedRows;
    public readonly ?DiscountCodeList $list;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->added = self::int($data, 'added') ?? 0;
        $this->duplicates = self::int($data, 'duplicates') ?? 0;
        $this->refused = self::int($data, 'refused') ?? 0;
        $this->refusedByReason = self::map($data, 'refused_by_reason') ?? [];
        $this->refusedRows = self::map($data, 'refused_rows') ?? [];
        $m = self::map($data, 'list');
        $this->list = null === $m ? null : new DiscountCodeList($m);
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['refused_by_reason'] ?? null)) {
            $out['refused_by_reason'] = new \stdClass();
        }
        if ([] === ($wire['refused_rows'] ?? null)) {
            $out['refused_rows'] = new \stdClass();
        }
        if (null !== $this->list) {
            $out['list'] = $this->list->toArray();
        }

        return $out;
    }
}
