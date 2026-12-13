<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The confirmation record of a customer deletion (never the customer ID). */
final class CustomerDeletion extends Model
{
    public readonly string $id;
    /** `pending` or `done`. */
    public readonly string $status;
    public readonly string $requestedAt;
    public readonly string $dueBy;
    public readonly ?string $completedAt;
    public readonly ?string $backupsClearBy;
    /** @var array<string, int> what was removed, by kind */
    public readonly array $removed;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->status = self::string($data, 'status');
        $this->requestedAt = self::string($data, 'requested_at');
        $this->dueBy = self::string($data, 'due_by');
        $this->completedAt = self::str($data, 'completed_at');
        $this->backupsClearBy = self::str($data, 'backups_clear_by');
        $removed = [];
        foreach (self::map($data, 'removed') ?? [] as $kind => $count) {
            if (\is_int($count)) {
                $removed[(string) $kind] = $count;
            }
        }
        $this->removed = $removed;
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
