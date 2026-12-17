<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A flow: a journey people move through (waits, messages, splits, actions). `definition` and `canvas` are maps, as the flow editor builds them. */
final class Flow extends Model
{
    public readonly string $object;
    /** `flw_…` */
    public readonly string $id;
    public readonly string $name;
    public readonly ?string $description;
    /** `draft`, `waiting_for_approval`, `live`, `paused` or `archived`. */
    public readonly string $status;
    public readonly bool $stopped;
    public readonly ?string $triggerType;
    public readonly ?string $liveVersionId;
    public readonly ?int $liveVersion;
    public readonly ?string $draftVersionId;
    public readonly ?int $draftVersion;
    public readonly bool $hasUnpublishedChanges;
    /** @var array<string, mixed>|null */
    public readonly ?array $definition;
    /** @var array<string, mixed>|null */
    public readonly ?array $canvas;
    /** People in the flow now; null when 1 to 9, or hidden. */
    public readonly ?int $peopleInFlow;
    public readonly ?string $peopleInFlowText;
    public readonly ?FlowApproval $approval;
    public readonly ?string $templateKey;
    public readonly ?string $createdBy;
    public readonly ?string $createdAt;
    public readonly ?string $updatedAt;
    public readonly ?string $publishedAt;
    public readonly ?string $pausedAt;
    public readonly ?string $archivedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->name = self::string($data, 'name');
        $this->description = self::str($data, 'description');
        $this->status = self::string($data, 'status');
        $this->stopped = self::bool($data, 'stopped') ?? false;
        $this->triggerType = self::str($data, 'trigger_type');
        $this->liveVersionId = self::str($data, 'live_version_id');
        $this->liveVersion = self::int($data, 'live_version');
        $this->draftVersionId = self::str($data, 'draft_version_id');
        $this->draftVersion = self::int($data, 'draft_version');
        $this->hasUnpublishedChanges = self::bool($data, 'has_unpublished_changes') ?? false;
        $this->definition = self::map($data, 'definition');
        $this->canvas = self::map($data, 'canvas');
        $this->peopleInFlow = self::int($data, 'people_in_flow');
        $this->peopleInFlowText = self::str($data, 'people_in_flow_text');
        $m = self::map($data, 'approval');
        $this->approval = null === $m ? null : new FlowApproval($m);
        $this->templateKey = self::str($data, 'template_key');
        $this->createdBy = self::str($data, 'created_by');
        $this->createdAt = self::str($data, 'created_at');
        $this->updatedAt = self::str($data, 'updated_at');
        $this->publishedAt = self::str($data, 'published_at');
        $this->pausedAt = self::str($data, 'paused_at');
        $this->archivedAt = self::str($data, 'archived_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['definition'] ?? null)) {
            $out['definition'] = new \stdClass();
        }
        if ([] === ($wire['canvas'] ?? null)) {
            $out['canvas'] = new \stdClass();
        }
        if (null !== $this->approval) {
            $out['approval'] = $this->approval->toArray();
        }

        return $out;
    }
}
