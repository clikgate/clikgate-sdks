<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** `flow.action`: what a flow's "Tell your server" step sends. The SDK never logs `details` or `customerId`. */
final class FlowAction extends Model
{
    public readonly string $object;
    /** The name the step gives the request, or null. */
    public readonly ?string $eventName;
    public readonly string $flowId;
    public readonly string $stepId;
    public readonly string $entryId;
    /** @var array<string, mixed> the values the step sends, as given */
    public readonly array $details;
    public readonly bool $inQuietHours;
    /** Sent from a test-mode flow. */
    public readonly bool $test;
    /** Your customer ID; null when the person isn't an identified customer, and in private mode. */
    public readonly ?string $customerId;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->eventName = self::str($data, 'event_name');
        $this->flowId = self::string($data, 'flow_id');
        $this->stepId = self::string($data, 'step_id');
        $this->entryId = self::string($data, 'entry_id');
        $this->details = self::map($data, 'details') ?? [];
        $this->inQuietHours = self::bool($data, 'in_quiet_hours') ?? false;
        $this->test = self::bool($data, 'test') ?? false;
        $this->customerId = self::str($data, 'customer_id');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['details'] ?? null)) {
            $out['details'] = new \stdClass();
        }
        foreach (['event_name', 'customer_id'] as $nullable) {
            if (!\array_key_exists($nullable, $wire)) {
                $out[$nullable] = null;
            }
        }

        return $out;
    }
}
