<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Apple's or Firebase's answer to one check push (`push->testCredentials()`). */
final class PushTestResult extends Model
{
    /** `push_test_result` */
    public readonly string $object;
    /** `apns` or `fcm`. */
    public readonly string $provider;
    /**
     * `accepted`, `unregistered`, `bad_token`, `auth_error`, `rate_limited` or `error`. A string: new values may be
     * added.
     */
    public readonly string $result;
    /** The provider's HTTP status. */
    public readonly ?int $httpStatus;
    /** The provider's reason, when it gave one. */
    public readonly ?string $providerReason;
    public readonly ?int $latencyMs;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->provider = self::string($data, 'provider');
        $this->result = self::string($data, 'result');
        $this->httpStatus = self::int($data, 'http_status');
        $this->providerReason = self::str($data, 'provider_reason');
        $this->latencyMs = self::int($data, 'latency_ms');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
