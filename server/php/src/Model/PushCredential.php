<?php

declare(strict_types=1);

namespace Clikgate\Model;

/**
 * An app's stored push key: which one it is and whether it works, never the key itself
 * (`push->setApnsCredentials()`, `setFcmCredentials()`, `listCredentials()`, `$event->asPushCredential()`).
 */
final class PushCredential extends Model
{
    /** `push_credential` */
    public readonly string $object;
    public readonly string $id;
    public readonly string $appId;
    /** `apns` or `fcm` (`Clikgate\Enum\PushProvider`). A string: new values may be added. */
    public readonly string $provider;
    /** `untested`, `valid` or `invalid`. A string: new values may be added. */
    public readonly string $status;
    public readonly ?string $apnsKeyId;
    public readonly ?string $apnsTeamId;
    /** The app's bundle ID. */
    public readonly ?string $apnsTopic;
    /** `production` or `sandbox`. */
    public readonly ?string $apnsEnvironment;
    public readonly ?string $fcmProjectId;
    /** The service account's address (never a person's). */
    public readonly ?string $fcmClientEmail;
    public readonly ?string $lastTestedAt;
    /** What Apple or Firebase answered when the key last failed. */
    public readonly ?string $lastError;
    public readonly ?string $createdAt;
    public readonly ?string $updatedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->appId = self::string($data, 'app_id');
        $this->provider = self::string($data, 'provider');
        $this->status = self::string($data, 'status');
        $this->apnsKeyId = self::str($data, 'apns_key_id');
        $this->apnsTeamId = self::str($data, 'apns_team_id');
        $this->apnsTopic = self::str($data, 'apns_topic');
        $this->apnsEnvironment = self::str($data, 'apns_environment');
        $this->fcmProjectId = self::str($data, 'fcm_project_id');
        $this->fcmClientEmail = self::str($data, 'fcm_client_email');
        $this->lastTestedAt = self::str($data, 'last_tested_at');
        $this->lastError = self::str($data, 'last_error');
        $this->createdAt = self::str($data, 'created_at');
        $this->updatedAt = self::str($data, 'updated_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
