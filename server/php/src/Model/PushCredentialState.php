<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One stored push key in `PushSendingStatus->credentials`: which provider and whether it works. */
final class PushCredentialState extends Model
{
    /** `apns` or `fcm` (`Clikgate\Enum\PushProvider`). A string: new values may be added. */
    public readonly string $provider;
    /** `untested`, `valid` or `invalid`. A string: new values may be added. */
    public readonly string $status;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->provider = self::string($data, 'provider');
        $this->status = self::string($data, 'status');
    }
}
