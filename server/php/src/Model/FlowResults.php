<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A flow's results for a period: totals, why people left or didn't enter, the daily trend and the lift. */
final class FlowResults extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly ?string $versionId;
    public readonly ?string $dateFrom;
    public readonly ?string $dateTo;
    public readonly ?string $timezone;
    public readonly ?FlowTotals $totals;
    /** @var list<ReasonCount> */
    public readonly array $endedByReason;
    /** @var list<ReasonCount> */
    public readonly array $notEnteredByReason;
    /** @var list<TrendPoint> */
    public readonly array $trend;
    public readonly ?FlowLift $lift;
    public readonly ?string $creditNote;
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
        $this->timezone = self::str($data, 'timezone');
        $m = self::map($data, 'totals');
        $this->totals = null === $m ? null : new FlowTotals($m);
        $this->endedByReason = \array_map(static fn(array $x): ReasonCount => new ReasonCount($x), self::maps($data, 'ended_by_reason'));
        $this->notEnteredByReason = \array_map(static fn(array $x): ReasonCount => new ReasonCount($x), self::maps($data, 'not_entered_by_reason'));
        $this->trend = \array_map(static fn(array $x): TrendPoint => new TrendPoint($x), self::maps($data, 'trend'));
        $m = self::map($data, 'lift');
        $this->lift = null === $m ? null : new FlowLift($m);
        $this->creditNote = self::str($data, 'credit_note');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (null !== $this->totals) {
            $out['totals'] = $this->totals->toArray();
        }
        if (\array_key_exists('ended_by_reason', $wire)) {
            $out['ended_by_reason'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->endedByReason);
        }
        if (\array_key_exists('not_entered_by_reason', $wire)) {
            $out['not_entered_by_reason'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->notEnteredByReason);
        }
        if (\array_key_exists('trend', $wire)) {
            $out['trend'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->trend);
        }
        if (null !== $this->lift) {
            $out['lift'] = $this->lift->toArray();
        }

        return $out;
    }
}
