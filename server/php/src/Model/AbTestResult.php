<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One A/B test (a split or a variants step) in a flow. */
final class AbTestResult extends Model
{
    public readonly string $stepId;
    /** `split` or `variants`. */
    public readonly ?string $kind;
    public readonly ?string $measure;
    public readonly ?int $windowDays;
    public readonly ?int $minPeople;
    public readonly ?int $minDays;
    public readonly ?int $daysRunning;
    /** `clear_difference`, `not_clear_yet`, `not_enough_people` or `fewer_than_10`. */
    public readonly ?string $verdict;
    public readonly ?string $leaderKey;
    public readonly bool $autoWinner;
    public readonly ?string $winnerKey;
    /** @var list<AbPathResult> */
    public readonly array $paths;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->stepId = self::string($data, 'step_id');
        $this->kind = self::str($data, 'kind');
        $this->measure = self::str($data, 'measure');
        $this->windowDays = self::int($data, 'window_days');
        $this->minPeople = self::int($data, 'min_people');
        $this->minDays = self::int($data, 'min_days');
        $this->daysRunning = self::int($data, 'days_running');
        $this->verdict = self::str($data, 'verdict');
        $this->leaderKey = self::str($data, 'leader_key');
        $this->autoWinner = self::bool($data, 'auto_winner') ?? false;
        $this->winnerKey = self::str($data, 'winner_key');
        $this->paths = \array_map(static fn(array $x): AbPathResult => new AbPathResult($x), self::maps($data, 'paths'));
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('paths', $wire)) {
            $out['paths'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->paths);
        }

        return $out;
    }
}
