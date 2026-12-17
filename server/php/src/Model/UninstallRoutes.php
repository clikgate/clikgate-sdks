<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The routes that find uninstalls (results merge: one uninstall per installation, the earliest time wins). */
final class UninstallRoutes extends Model
{
    /** Your server reports what its own pushes tell it (`installations->reportUninstalled()`). */
    public readonly ?bool $serverReports;
    /** Clikgate asks your server to check (the `installation.uninstall_check_requested` webhook). */
    public readonly ?bool $serverCheckRequests;
    /**
     * Clikgate sends the silent pushes with your uploaded push keys. In settings true, false or null (never chosen:
     * on while the app has push keys); in the status, whether it is on now.
     */
    public readonly ?bool $clikgatePush;
    /** Status only: the stored choice (null when never chosen). */
    public readonly ?bool $clikgatePushChoice;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->serverReports = self::bool($data, 'server_reports');
        $this->serverCheckRequests = self::bool($data, 'server_check_requests');
        $this->clikgatePush = self::bool($data, 'clikgate_push');
        $this->clikgatePushChoice = self::bool($data, 'clikgate_push_choice');
    }
}
