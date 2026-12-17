<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** What must be fixed before a website message can be published. */
final class PublishChecks extends Model
{
    public readonly string $object;
    public readonly bool $ready;
    public readonly bool $approvalRequired;
    /** @var list<array<string, mixed>> `code`, `severity`, `message`, … */
    public readonly array $problems;
    public readonly ?string $languageSummary;
    public readonly mixed $adminCanOverride;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->ready = self::bool($data, 'ready') ?? false;
        $this->approvalRequired = self::bool($data, 'approval_required') ?? false;
        $this->problems = self::maps($data, 'problems');
        $this->languageSummary = self::str($data, 'language_summary');
        $this->adminCanOverride = $data['admin_can_override'] ?? null;
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
