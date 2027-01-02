<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/** @internal Who gets the message. A contact that can't be used is never put right by guessing, and never shown. */
final class Contact
{
    private const LOCAL = '/\A[!#-\'*+\-.\/0-9=?A-Z^-~]{1,64}\z/';
    private const DOMAIN = '/\A[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\z/';
    private const MAX_TOKENS = 20;

    /** One email address, plain: nothing in it can end a header or an SMTP command. Null when it isn't one. */
    public static function emailAddress(#[\SensitiveParameter] string $value): ?string
    {
        $address = trim($value);
        $at = strpos($address, '@');

        return false !== $at && \strlen($address) <= 254 && 1 === preg_match(self::LOCAL, substr($address, 0, $at)) && 1 === preg_match(self::DOMAIN, substr($address, $at + 1)) ? $address : null;
    }

    /** The digits of a number with its country code. Null when it isn't one. */
    public static function phoneDigits(#[\SensitiveParameter] string $value): ?string
    {
        $bare = str_replace([' ', '-', '.', '(', ')'], '', $value);
        $digits = str_starts_with($bare, '+') ? substr($bare, 1) : (str_starts_with($bare, '00') ? substr($bare, 2) : $bare);

        return 1 === preg_match('/\A[1-9][0-9]{7,14}\z/', $digits) ? $digits : null;
    }

    /**
     * The device tokens: the usable ones, each once. Null when the contact isn't a token or a list of up to 20.
     *
     * @return list<string>|null
     */
    public static function deviceTokens(#[\SensitiveParameter] mixed $value, string $pattern): ?array
    {
        if (\is_string($value)) {
            $value = [$value];
        } elseif ($value instanceof \Traversable) {
            // A collection of a framework
            $value = iterator_to_array($value, false);
        }
        if (!\is_array($value) || \count($value) > self::MAX_TOKENS || [] !== array_filter(array_keys($value), \is_string(...))) {
            return null;
        }
        $usable = [];
        foreach ($value as $item) {
            if (\is_string($item) && 1 === preg_match($pattern, $item) && !\in_array($item, $usable, true)) {
                $usable[] = $item;
            }
        }

        return $usable;
    }
}
