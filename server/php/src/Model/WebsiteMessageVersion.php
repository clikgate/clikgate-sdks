<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One published version of a website message. */
final class WebsiteMessageVersion extends Model
{
    public readonly string $object;
    /** `iav_…` */
    public readonly string $id;
    public readonly ?string $messageId;
    public readonly ?int $version;
    /** @var array<string, mixed>|null the message as it was published */
    public readonly ?array $snapshot;
    public readonly ?string $publishedBy;
    public readonly ?string $approvedBy;
    public readonly ?string $createdAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->messageId = self::str($data, 'message_id');
        $this->version = self::int($data, 'version');
        $this->snapshot = self::map($data, 'snapshot');
        $this->publishedBy = self::str($data, 'published_by');
        $this->approvedBy = self::str($data, 'approved_by');
        $this->createdAt = self::str($data, 'created_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['snapshot'] ?? null)) {
            $out['snapshot'] = new \stdClass();
        }

        return $out;
    }
}
