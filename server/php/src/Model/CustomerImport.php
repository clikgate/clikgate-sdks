<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An import of existing customers and their past payments. It runs in the background; `get()` gives its progress. */
final class CustomerImport extends Model
{
    public readonly string $object;
    /** `cim_…` */
    public readonly string $id;
    /** `csv`, `api` or `wordpress`. */
    public readonly ?string $source;
    /** `queued`, `running`, `done`, `failed` or `refused`. */
    public readonly string $status;
    public readonly int $totalRows;
    public readonly int $processedRows;
    public readonly int $customersAdded;
    public readonly int $customersUpdated;
    public readonly int $paymentsAdded;
    public readonly int $refused;
    /** @var array<string, mixed> */
    public readonly array $refusedByReason;
    /** @var array<string, mixed> */
    public readonly array $refusedRows;
    public readonly ?string $refusal;
    public readonly ?string $refusalCode;
    public readonly ?string $createdAt;
    public readonly ?string $finishedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->source = self::str($data, 'source');
        $this->status = self::string($data, 'status');
        $this->totalRows = self::int($data, 'total_rows') ?? 0;
        $this->processedRows = self::int($data, 'processed_rows') ?? 0;
        $this->customersAdded = self::int($data, 'customers_added') ?? 0;
        $this->customersUpdated = self::int($data, 'customers_updated') ?? 0;
        $this->paymentsAdded = self::int($data, 'payments_added') ?? 0;
        $this->refused = self::int($data, 'refused') ?? 0;
        $this->refusedByReason = self::map($data, 'refused_by_reason') ?? [];
        $this->refusedRows = self::map($data, 'refused_rows') ?? [];
        $this->refusal = self::str($data, 'refusal');
        $this->refusalCode = self::str($data, 'refusal_code');
        $this->createdAt = self::str($data, 'created_at');
        $this->finishedAt = self::str($data, 'finished_at');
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

        return $out;
    }
}
