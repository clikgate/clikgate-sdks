<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One flow in `flows->list()`. Counts of 1 to 9 people are null ("Fewer than 10"). */
final class FlowListItem extends Model
{
    public readonly string $object;
    /** `flw_…` */
    public readonly string $id;
    public readonly string $name;
    /** `draft`, `waiting_for_approval`, `live`, `paused` or `archived`. */
    public readonly string $status;
    public readonly bool $stopped;
    public readonly ?string $triggerType;
    public readonly ?int $liveVersion;
    public readonly bool $hasUnpublishedChanges;
    /** People in the flow now; null when 1 to 9, or hidden. */
    public readonly ?int $peopleInFlow;
    public readonly ?string $peopleInFlowText;
    /** Conversions in the period; null when 1 to 9, or hidden. */
    public readonly ?int $conversions;
    public readonly ?int $confirmedRevenueMinor;
    public readonly ?string $currency;
    public readonly ?string $updatedAt;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->name = self::string($data, 'name');
        $this->status = self::string($data, 'status');
        $this->stopped = self::bool($data, 'stopped') ?? false;
        $this->triggerType = self::str($data, 'trigger_type');
        $this->liveVersion = self::int($data, 'live_version');
        $this->hasUnpublishedChanges = self::bool($data, 'has_unpublished_changes') ?? false;
        $this->peopleInFlow = self::int($data, 'people_in_flow');
        $this->peopleInFlowText = self::str($data, 'people_in_flow_text');
        $this->conversions = self::int($data, 'conversions');
        $this->confirmedRevenueMinor = self::int($data, 'confirmed_revenue_minor');
        $this->currency = self::str($data, 'currency');
        $this->updatedAt = self::str($data, 'updated_at');
        $this->hidden = self::hiddenMap($data);
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['hidden'] ?? null)) {
            $out['hidden'] = new \stdClass();
        }

        return $out;
    }
}
