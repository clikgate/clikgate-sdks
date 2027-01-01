<?php

declare(strict_types=1);

namespace Clikgate\Enum;

/**
 * The reasons of `creatorProgramme->markDeliveryFailed()` (SPEC section 44.1), as string constants holding the wire
 * value. The parameter stays a plain string, so a reason added later is never an error.
 *
 * ```php
 * $clikgate->creatorProgramme->markDeliveryFailed($programId, $earningId, ['reason' => DeliveryFailReason::UserNotFound]);
 * ```
 */
final class DeliveryFailReason
{
    public const UserNotFound = 'user_not_found';
    public const AccountClosed = 'account_closed';
    public const NotEligible = 'not_eligible';
    public const Other = 'other';

    private function __construct() {}

    /** @return list<string> every reason, in the documented order */
    public static function all(): array
    {
        /** @var list<string> */
        return array_values((new \ReflectionClass(self::class))->getConstants());
    }
}
