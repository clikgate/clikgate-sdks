<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An app's uninstall tracking status (`installations->getUninstallTracking()`). */
final class UninstallTrackingStatus extends Model
{
    /** `uninstall_tracking_status` */
    public readonly string $object;
    public readonly string $appId;
    public readonly bool $enabled;
    public readonly UninstallRoutes $routes;
    public readonly bool $hasPushCredentials;
    /** A webhook endpoint names `installation.uninstall_check_requested`. */
    public readonly bool $webhookSubscribed;
    public readonly ?string $lastReportAt;
    public readonly ?string $lastRequestAt;
    public readonly bool $requestsPaused;
    public readonly int $openRequests;
    public readonly ?float $answerRate7d;
    /** @var array<string, mixed> Uninstalls of the last 30 days by the route that found them. */
    public readonly array $uninstallsBySource30d;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->appId = self::string($data, 'app_id');
        $this->enabled = self::bool($data, 'enabled') ?? false;
        $this->routes = new UninstallRoutes(self::map($data, 'routes') ?? []);
        $this->hasPushCredentials = self::bool($data, 'has_push_credentials') ?? false;
        $this->webhookSubscribed = self::bool($data, 'webhook_subscribed') ?? false;
        $this->lastReportAt = self::str($data, 'last_report_at');
        $this->lastRequestAt = self::str($data, 'last_request_at');
        $this->requestsPaused = self::bool($data, 'requests_paused') ?? false;
        $this->openRequests = self::int($data, 'open_requests') ?? 0;
        $this->answerRate7d = self::float($data, 'answer_rate_7d');
        $this->uninstallsBySource30d = self::map($data, 'uninstalls_by_source_30d') ?? [];
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
