<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Whether Clikgate sends an app's flow push messages, its keys, devices and the last 7 days (`push->getSendingStatus()`). */
final class PushSendingStatus extends Model
{
    /** `push_sending_status` */
    public readonly string $object;
    public readonly string $appId;
    /** Clikgate sends the app's flow push messages. */
    public readonly bool $clikgateSends;
    /** Clikgate's uninstall checks use the same keys. */
    public readonly bool $uninstallChecks;
    /** @var list<PushCredentialState> */
    public readonly array $credentials;
    /** The app has a key for this mode that isn't marked invalid, so sending can be turned on. */
    public readonly bool $canTurnOn;
    public readonly int $devicesWithToken;
    /** When the stored device tokens are deleted; null while a switch is on. */
    public readonly ?string $tokensDeleteAt;
    public readonly PushDeliveryCounts $last7Days;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->appId = self::string($data, 'app_id');
        $this->clikgateSends = self::bool($data, 'clikgate_sends') ?? false;
        $this->uninstallChecks = self::bool($data, 'uninstall_checks') ?? false;
        $this->credentials = \array_map(static fn(array $x): PushCredentialState => new PushCredentialState($x), self::maps($data, 'credentials'));
        $this->canTurnOn = self::bool($data, 'can_turn_on') ?? false;
        $this->devicesWithToken = self::int($data, 'devices_with_token') ?? 0;
        $this->tokensDeleteAt = self::str($data, 'tokens_delete_at');
        $this->last7Days = new PushDeliveryCounts(self::map($data, 'last_7_days') ?? []);
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
