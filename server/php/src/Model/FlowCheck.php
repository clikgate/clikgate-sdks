<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** What `flows->check()` found before publishing. */
final class FlowCheck extends Model
{
    public readonly string $object;
    public readonly bool $ok;
    public readonly bool $needsApproval;
    /** @var list<FlowProblem> */
    public readonly array $problems;
    /** People waiting at steps the new version removes; null when none or fewer than 10. */
    public readonly ?int $peopleAtRemovedSteps;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->ok = self::bool($data, 'ok') ?? false;
        $this->needsApproval = self::bool($data, 'needs_approval') ?? false;
        $this->problems = \array_map(static fn(array $x): FlowProblem => new FlowProblem($x), self::maps($data, 'problems'));
        $this->peopleAtRemovedSteps = self::int($data, 'people_at_removed_steps');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('problems', $wire)) {
            $out['problems'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->problems);
        }

        return $out;
    }
}
