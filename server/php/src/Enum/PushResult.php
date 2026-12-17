<?php

declare(strict_types=1);

namespace Clikgate\Enum;

/**
 * What a provider's answer to one push says (`Installations::pushResultFromApns()`, `pushResultFromFcm()`), as string
 * constants. The helpers return plain strings.
 *
 * ```php
 * if (PushResult::Unregistered === Installations::pushResultFromApns($status, $body)) { … }
 * ```
 */
final class PushResult
{
    /** The app was uninstalled: report it with `reportUninstalled()`. */
    public const Unregistered = 'unregistered';
    /** The push was delivered: report it with `reportStillInstalled()`. */
    public const Delivered = 'delivered';
    /** Says nothing about the app (a bad token, a quota, a network problem): never report it. */
    public const Other = 'other';

    private function __construct() {}
}
