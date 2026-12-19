<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/**
 * What a connector adds to its outcome for this server's own log: `twilio: 400 21610`. Kept beside the outcome and not
 * in it, so that no dump and no JSON shows it.
 *
 * @internal
 */
final class Note
{
    private const ALLOWED = '/\A[a-z_]{1,20}: [A-Za-z0-9_. -]{1,100}\z/';

    /** @var \WeakMap<SendOutcome, string>|null */
    private static ?\WeakMap $notes = null;

    public static function add(SendOutcome $outcome, string $note): SendOutcome
    {
        if (1 === preg_match(self::ALLOWED, $note)) {
            self::notes()[$outcome] = $note;
        }

        return $outcome;
    }

    public static function of(#[\SensitiveParameter] mixed $value): ?string
    {
        return $value instanceof SendOutcome ? self::notes()[$value] ?? null : null;
    }

    /** @return \WeakMap<SendOutcome, string> */
    private static function notes(): \WeakMap
    {
        /** @var \WeakMap<SendOutcome, string> $fresh */
        $fresh = new \WeakMap();

        return self::$notes ??= $fresh;
    }
}
