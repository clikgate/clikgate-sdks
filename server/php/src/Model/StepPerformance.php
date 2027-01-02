<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One step on the flow map. */
final class StepPerformance extends Model
{
    public readonly string $stepId;
    public readonly ?string $stepType;
    public readonly ?string $name;
    public readonly ?int $reached;
    public readonly ?int $movedOn;
    public readonly ?int $left;
    public readonly ?int $converted;
    public readonly ?int $waitingNow;
    public readonly ?int $late;
    /** @var list<StepOutcomeCount> */
    public readonly array $outcomes;
    public readonly ?float $medianMinutesToNext;
    public readonly ?int $shown;
    public readonly ?int $tapped;
    public readonly bool $inPresentVersion;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->stepId = self::string($data, 'step_id');
        $this->stepType = self::str($data, 'step_type');
        $this->name = self::str($data, 'name');
        $this->reached = self::int($data, 'reached');
        $this->movedOn = self::int($data, 'moved_on');
        $this->left = self::int($data, 'left');
        $this->converted = self::int($data, 'converted');
        $this->waitingNow = self::int($data, 'waiting_now');
        $this->late = self::int($data, 'late');
        $this->outcomes = \array_map(static fn(array $x): StepOutcomeCount => new StepOutcomeCount($x), self::maps($data, 'outcomes'));
        $this->medianMinutesToNext = self::float($data, 'median_minutes_to_next');
        $this->shown = self::int($data, 'shown');
        $this->tapped = self::int($data, 'tapped');
        $this->inPresentVersion = self::bool($data, 'in_present_version') ?? false;
        $this->hidden = self::hiddenMap($data);
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('outcomes', $wire)) {
            $out['outcomes'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->outcomes);
        }
        if ([] === ($wire['hidden'] ?? null)) {
            $out['hidden'] = new \stdClass();
        }

        return $out;
    }
}
