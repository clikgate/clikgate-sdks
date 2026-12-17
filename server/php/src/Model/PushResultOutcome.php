<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** What happened to one reported push result. Never log `installationId`. */
final class PushResultOutcome extends Model
{
    /** The item's position in the batch. */
    public readonly int $index;
    public readonly string $installationId;
    /** `applied`, `duplicate`, `stale`, `unknown_installation` or `route_off`. A string: new values may be added. */
    public readonly string $outcome;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->index = self::int($data, 'index') ?? 0;
        $this->installationId = self::string($data, 'installation_id');
        $this->outcome = self::string($data, 'outcome');
    }
}
