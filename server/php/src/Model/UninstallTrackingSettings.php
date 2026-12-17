<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An app's uninstall tracking settings, as stored (`installations->updateUninstallTracking()`). */
final class UninstallTrackingSettings extends Model
{
    public readonly bool $enabled;
    public readonly UninstallRoutes $routes;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->enabled = self::bool($data, 'enabled') ?? false;
        $this->routes = new UninstallRoutes(self::map($data, 'routes') ?? []);
    }
}
