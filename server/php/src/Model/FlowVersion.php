<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One version of a flow. */
final class FlowVersion extends Model
{
    public readonly string $object;
    /** `flv_…` */
    public readonly string $id;
    public readonly ?string $flowId;
    public readonly ?int $version;
    /** `draft`, `waiting_for_approval`, `live` or `retired`. */
    public readonly ?string $status;
    /** @var array<string, mixed>|null */
    public readonly ?array $definition;
    /** `stay` or `move_at_next_step`. */
    public readonly ?string $movePolicy;
    public readonly ?string $note;
    public readonly ?int $peopleOnVersion;
    public readonly ?string $createdBy;
    public readonly ?string $createdAt;
    public readonly ?string $publishedBy;
    public readonly ?string $publishedAt;
    public readonly ?string $approvedBy;
    public readonly ?string $retiredAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->flowId = self::str($data, 'flow_id');
        $this->version = self::int($data, 'version');
        $this->status = self::str($data, 'status');
        $this->definition = self::map($data, 'definition');
        $this->movePolicy = self::str($data, 'move_policy');
        $this->note = self::str($data, 'note');
        $this->peopleOnVersion = self::int($data, 'people_on_version');
        $this->createdBy = self::str($data, 'created_by');
        $this->createdAt = self::str($data, 'created_at');
        $this->publishedBy = self::str($data, 'published_by');
        $this->publishedAt = self::str($data, 'published_at');
        $this->approvedBy = self::str($data, 'approved_by');
        $this->retiredAt = self::str($data, 'retired_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['definition'] ?? null)) {
            $out['definition'] = new \stdClass();
        }

        return $out;
    }
}
