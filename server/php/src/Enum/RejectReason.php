<?php

declare(strict_types=1);

namespace Clikgate\Enum;

/**
 * The reason codes of `creatorProgramme->reject()`, `hold()` and `reverse()` (SPEC section 44.1), as string
 * constants holding the wire value. The parameter stays a plain string, so a code added later is never an error.
 *
 * ```php
 * $clikgate->creatorProgramme->reject($programId, $earningId, ['reasonCode' => RejectReason::NotEligible]);
 * ```
 */
final class RejectReason
{
    public const DuplicateCustomer = 'duplicate_customer';
    public const Refunded = 'refunded';
    public const AccountClosed = 'account_closed';
    public const TermsBroken = 'terms_broken';
    public const NotEligible = 'not_eligible';
    public const Other = 'other';

    private function __construct() {}

    /** @return list<string> every reason code, in the documented order */
    public static function all(): array
    {
        /** @var list<string> */
        return array_values((new \ReflectionClass(self::class))->getConstants());
    }
}
