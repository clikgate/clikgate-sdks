<?php

declare(strict_types=1);

namespace Clikgate\Enum;

/**
 * Where an app's push key is for (`push->deleteCredentials()`, `push->testCredentials()`), as string constants.
 * Providers are plain strings, so a value added later works too.
 *
 * ```php
 * $clikgate->push->deleteCredentials($appId, PushProvider::Fcm);
 * ```
 */
final class PushProvider
{
    /** Apple Push Notification service (an APNs `.p8` key). */
    public const Apns = 'apns';
    /** Firebase Cloud Messaging (a Firebase service account). */
    public const Fcm = 'fcm';

    private function __construct() {}
}
