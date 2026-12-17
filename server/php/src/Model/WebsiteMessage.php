<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A website message: a bar, pop-up, corner or inline message the web script shows on your website. `content`, `trigger`, `audience`, `schedule`, `limits` and `experiment` are maps. */
final class WebsiteMessage extends Model
{
    public readonly string $object;
    /** `iam_…` */
    public readonly string $id;
    public readonly string $name;
    public readonly ?string $channel;
    /** `draft`, `waiting_for_approval`, `scheduled`, `live`, `paused`, `ended` or `archived`. */
    public readonly string $status;
    /** `top_bar`, `bottom_bar`, `popup`, `corner`, `inline` or `inline_carousel`. */
    public readonly ?string $format;
    public readonly ?string $placeKey;
    /** @var array<string, mixed>|null */
    public readonly ?array $content;
    /** @var array<string, mixed>|null */
    public readonly ?array $translations;
    public readonly ?string $defaultLanguage;
    /** @var array<string, mixed>|null */
    public readonly ?array $placeholderFallbacks;
    /** @var array<string, mixed>|null */
    public readonly ?array $trigger;
    /** @var array<string, mixed>|null */
    public readonly ?array $audience;
    /** @var array<string, mixed>|null */
    public readonly ?array $schedule;
    /** @var array<string, mixed>|null */
    public readonly ?array $limits;
    /** @var array<string, mixed>|null */
    public readonly ?array $experiment;
    public readonly bool $showOnCheckout;
    /** @var list<string> */
    public readonly array $domains;
    public readonly bool $personAimed;
    /** @var list<array<string, mixed>> */
    public readonly array $usedInFlows;
    public readonly bool $poweredByMark;
    public readonly mixed $needsBlocks;
    /** @var array<string, mixed>|null */
    public readonly ?array $signing;
    public readonly ?string $templateId;
    public readonly ?int $version;
    public readonly bool $hasUnpublishedChanges;
    public readonly ?string $submittedBy;
    public readonly ?string $submittedAt;
    public readonly ?string $approvedBy;
    public readonly ?string $approvedAt;
    public readonly ?string $rejectionReason;
    public readonly ?string $publishedAt;
    public readonly ?string $pausedAt;
    public readonly ?string $endedAt;
    public readonly ?string $archivedAt;
    public readonly ?string $createdBy;
    public readonly ?string $createdAt;
    public readonly ?string $updatedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->name = self::string($data, 'name');
        $this->channel = self::str($data, 'channel');
        $this->status = self::string($data, 'status');
        $this->format = self::str($data, 'format');
        $this->placeKey = self::str($data, 'place_key');
        $this->content = self::map($data, 'content');
        $this->translations = self::map($data, 'translations');
        $this->defaultLanguage = self::str($data, 'default_language');
        $this->placeholderFallbacks = self::map($data, 'placeholder_fallbacks');
        $this->trigger = self::map($data, 'trigger');
        $this->audience = self::map($data, 'audience');
        $this->schedule = self::map($data, 'schedule');
        $this->limits = self::map($data, 'limits');
        $this->experiment = self::map($data, 'experiment');
        $this->showOnCheckout = self::bool($data, 'show_on_checkout') ?? false;
        $this->domains = self::strings($data, 'domains');
        $this->personAimed = self::bool($data, 'person_aimed') ?? false;
        $this->usedInFlows = self::maps($data, 'used_in_flows');
        $this->poweredByMark = self::bool($data, 'powered_by_mark') ?? false;
        $this->needsBlocks = $data['needs_blocks'] ?? null;
        $this->signing = self::map($data, 'signing');
        $this->templateId = self::str($data, 'template_id');
        $this->version = self::int($data, 'version');
        $this->hasUnpublishedChanges = self::bool($data, 'has_unpublished_changes') ?? false;
        $this->submittedBy = self::str($data, 'submitted_by');
        $this->submittedAt = self::str($data, 'submitted_at');
        $this->approvedBy = self::str($data, 'approved_by');
        $this->approvedAt = self::str($data, 'approved_at');
        $this->rejectionReason = self::str($data, 'rejection_reason');
        $this->publishedAt = self::str($data, 'published_at');
        $this->pausedAt = self::str($data, 'paused_at');
        $this->endedAt = self::str($data, 'ended_at');
        $this->archivedAt = self::str($data, 'archived_at');
        $this->createdBy = self::str($data, 'created_by');
        $this->createdAt = self::str($data, 'created_at');
        $this->updatedAt = self::str($data, 'updated_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['content'] ?? null)) {
            $out['content'] = new \stdClass();
        }
        if ([] === ($wire['translations'] ?? null)) {
            $out['translations'] = new \stdClass();
        }
        if ([] === ($wire['placeholder_fallbacks'] ?? null)) {
            $out['placeholder_fallbacks'] = new \stdClass();
        }
        if ([] === ($wire['trigger'] ?? null)) {
            $out['trigger'] = new \stdClass();
        }
        if ([] === ($wire['audience'] ?? null)) {
            $out['audience'] = new \stdClass();
        }
        if ([] === ($wire['schedule'] ?? null)) {
            $out['schedule'] = new \stdClass();
        }
        if ([] === ($wire['limits'] ?? null)) {
            $out['limits'] = new \stdClass();
        }
        if ([] === ($wire['experiment'] ?? null)) {
            $out['experiment'] = new \stdClass();
        }
        if ([] === ($wire['signing'] ?? null)) {
            $out['signing'] = new \stdClass();
        }

        return $out;
    }
}
