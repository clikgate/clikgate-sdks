<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Addresses: one strict reader for web addresses, app paths and app links, and the patterns the rules file lists.
 * Only a narrow, unambiguous form is accepted, so the signer and every phone agree on what the host, the path and
 * the parameters of an address are. Anything else is refused, never repaired.
 *
 * A read returns `['ok' => true, 'value' => …]` or `['ok' => false, 'problem' => <word>]`.
 *
 * @phpstan-type Parameter array{name: string, value: string}
 * @phpstan-type WebAddress array{host: string, path: string, parameters: list<Parameter>, fragment: string|null}
 * @phpstan-type AppPath array{segments: list<string>, parameters: list<Parameter>}
 * @phpstan-type DomainPattern array{host: string, subdomains: bool}
 * @phpstan-type PathPattern array{segments: list<string>, parameters: list<string>}
 * @phpstan-type ActionPattern array{key: string, values: list<string>}
 */
final class Address
{
    public const MAX_LENGTH = 2000;
    public const CUSTOM_ACTION_KEY = '/^[a-z][a-z0-9_]{0,59}$/D';
    private const UNRESERVED = '/^[A-Za-z0-9._~-]+$/D';
    private const NAME = '/^[A-Za-z0-9._~-]{1,100}$/D';
    private const WEB_PATH_CHAR = '/^[A-Za-z0-9._~!$&\'()*+,;=:@\/-]$/D';
    private const WEB_VALUE_CHAR = '/^[A-Za-z0-9._~!$\'()*+,;:@\/?-]$/D';
    private const APP_VALUE_CHAR = '/^[A-Za-z0-9._~+-]$/D';

    /** @return array{ok: false, problem: string} */
    private static function fail(string $problem): array
    {
        return ['ok' => false, 'problem' => $problem];
    }

    /** A host name: lowercase ASCII labels joined by dots, at least two, the last one not a number. */
    public static function isHost(string $host): bool
    {
        if ('' === $host || \strlen($host) > 253) {
            return false;
        }
        $labels = explode('.', $host);
        if (\count($labels) < 2) {
            return false;
        }
        $last = \count($labels) - 1;
        foreach ($labels as $index => $label) {
            $pattern = $index === $last ? '/^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/D' : '/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/D';
            if (1 !== preg_match($pattern, $label)) {
                return false;
            }
        }

        return true;
    }

    private static function printable(string $text): bool
    {
        return 1 === preg_match('/^[\x21-\x7e]*$/D', $text);
    }

    /**
     * Checks a piece of an address one character at a time: the characters `$plain` accepts, well-formed
     * percent-escapes and, with `$placeholders`, `{name}` tokens. Escapes must decode to valid UTF-8 without
     * control characters and without any of the characters in `$notEscaped`.
     */
    private static function component(string $text, string $plain, bool $placeholders, string $notEscaped): bool
    {
        $bytes = '';
        $length = \strlen($text);
        for ($i = 0; $i < $length;) {
            $char = $text[$i];
            if ('%' === $char) {
                $hex = substr($text, $i + 1, 2);
                if (1 !== preg_match('/^[0-9A-Fa-f]{2}$/D', $hex)) {
                    return false;
                }
                $byte = (int) hexdec($hex);
                if ($byte < 0x20 || 0x7F === $byte || ($byte < 0x80 && str_contains($notEscaped, \chr($byte)))) {
                    return false;
                }
                $bytes .= \chr($byte & 0xFF);
                $i += 3;
            } elseif ('{' === $char && $placeholders) {
                if (1 !== preg_match('/^\{[a-z_]{1,40}\}/', substr($text, $i), $m)) {
                    return false;
                }
                $bytes .= 'x';
                $i += \strlen($m[0]);
            } elseif (1 === preg_match($plain, $char)) {
                $bytes .= $char;
                ++$i;
            } else {
                return false;
            }
        }

        return Bytes::isUtf8($bytes);
    }

    /**
     * `name=value&name=value`: each name once, names from the unreserved characters.
     *
     * @return list<Parameter>|null
     */
    private static function parameters(string $query, string $plainValue): ?array
    {
        if ('' === $query) {
            return null;
        }
        $out = [];
        $names = [];
        foreach (explode('&', $query) as $pair) {
            $equals = strpos($pair, '=');
            $name = false === $equals ? $pair : substr($pair, 0, $equals);
            $value = false === $equals ? '' : substr($pair, $equals + 1);
            if (1 !== preg_match(self::NAME, $name) || isset($names[$name])) {
                return null;
            }
            if (!self::component($value, $plainValue, true, '')) {
                return null;
            }
            $names[$name] = true;
            $out[] = ['name' => $name, 'value' => $value];
        }

        return $out;
    }

    /**
     * Reads a web address: `https://` + a host name + optional `/path`, `?name=value&…` and `#fragment`.
     *
     * @return array{ok: true, value: WebAddress}|array{ok: false, problem: string}
     */
    public static function readWebAddress(string $text): array
    {
        if (Bytes::utf16Length($text) > self::MAX_LENGTH) {
            return self::fail('too_long');
        }
        if (!self::printable($text) || str_contains($text, '\\')) {
            return self::fail('characters');
        }
        if (!str_starts_with($text, 'https://')) {
            return self::fail('not_https');
        }
        $rest = substr($text, 8);
        $hostEnd = strcspn($rest, '/?#');
        $authority = substr($rest, 0, $hostEnd);
        if (str_contains($authority, '@')) {
            return self::fail('user');
        }
        if (str_contains($authority, ':')) {
            return self::fail('port');
        }
        if (!self::isHost($authority)) {
            return self::fail('host');
        }
        $tail = substr($rest, $hostEnd);
        $fragment = null;
        $hash = strpos($tail, '#');
        if (false !== $hash) {
            $fragment = substr($tail, $hash + 1);
            $tail = substr($tail, 0, $hash);
            if ('' !== $fragment && 1 !== preg_match(self::UNRESERVED, $fragment)) {
                return self::fail('fragment');
            }
        }
        $list = [];
        $question = strpos($tail, '?');
        if (false !== $question) {
            $parsed = self::parameters(substr($tail, $question + 1), self::WEB_VALUE_CHAR);
            if (null === $parsed) {
                return self::fail('parameters');
            }
            $list = $parsed;
            $tail = substr($tail, 0, $question);
        }
        if ('' !== $tail) {
            if (!self::component($tail, self::WEB_PATH_CHAR, false, '/\\.')) {
                return self::fail('path');
            }
            foreach (explode('/', $tail) as $segment) {
                if ('.' === $segment || '..' === $segment) {
                    return self::fail('path');
                }
            }
        }

        return ['ok' => true, 'value' => ['host' => $authority, 'path' => $tail, 'parameters' => $list, 'fragment' => $fragment]];
    }

    /** @return array{ok: true, value: AppPath}|array{ok: false, problem: string} */
    private static function readPathAndQuery(string $text): array
    {
        $question = strpos($text, '?');
        $path = false === $question ? $text : substr($text, 0, $question);
        $list = [];
        if (false !== $question) {
            $parsed = self::parameters(substr($text, $question + 1), self::APP_VALUE_CHAR);
            if (null === $parsed) {
                return self::fail('parameters');
            }
            $list = $parsed;
        }
        if (!str_starts_with($path, '/')) {
            return self::fail('path');
        }
        $segments = '/' === $path ? [] : explode('/', substr($path, 1));
        foreach ($segments as $segment) {
            if (1 !== preg_match(self::UNRESERVED, $segment) || '.' === $segment || '..' === $segment) {
                return self::fail('path');
            }
        }

        return ['ok' => true, 'value' => ['segments' => $segments, 'parameters' => $list]];
    }

    /**
     * Reads an app path: `/segment/segment?name=value&…`.
     *
     * @return array{ok: true, value: AppPath}|array{ok: false, problem: string}
     */
    public static function readAppPath(string $text): array
    {
        if (Bytes::utf16Length($text) > self::MAX_LENGTH) {
            return self::fail('too_long');
        }
        if (!self::printable($text) || str_contains($text, '\\') || str_contains($text, '#')) {
            return self::fail('characters');
        }

        return self::readPathAndQuery($text);
    }

    /** The scheme of `scheme://…`, or null when the text doesn't start with one. */
    public static function schemeOf(string $text): ?string
    {
        return 1 === preg_match('/^([a-z][a-z0-9+.-]{0,31}):\/\//', $text, $m) ? $m[1] : null;
    }

    /**
     * Reads an app link `scheme://a/b?x=1` as the app path `/a/b?x=1`. The caller checks the scheme.
     *
     * @return array{ok: true, value: AppPath}|array{ok: false, problem: string}
     */
    public static function readAppLink(string $text): array
    {
        if (Bytes::utf16Length($text) > self::MAX_LENGTH) {
            return self::fail('too_long');
        }
        if (!self::printable($text) || str_contains($text, '\\') || str_contains($text, '#')) {
            return self::fail('characters');
        }
        $scheme = self::schemeOf($text);
        if (null === $scheme) {
            return self::fail('scheme');
        }
        $rest = substr($text, \strlen($scheme) + 3);
        if ('' === $rest || str_starts_with($rest, '/') || str_starts_with($rest, '?')) {
            return self::fail('path');
        }

        return self::readPathAndQuery('/' . $rest);
    }

    /**
     * `payease.com` (that host only) or `*.payease.com` (every host under it, not the name itself).
     *
     * @return DomainPattern|null
     */
    public static function readDomainPattern(string $text): ?array
    {
        $subdomains = str_starts_with($text, '*.');
        $host = $subdomains ? substr($text, 2) : $text;

        return self::isHost($host) ? ['host' => $host, 'subdomains' => $subdomains] : null;
    }

    /** @param list<DomainPattern> $patterns */
    public static function domainAllowed(string $host, array $patterns): bool
    {
        foreach ($patterns as $pattern) {
            if ($pattern['subdomains'] ? str_ends_with($host, '.' . $pattern['host']) : $host === $pattern['host']) {
                return true;
            }
        }

        return false;
    }

    /** @return list<string>|null */
    private static function readNames(string $text): ?array
    {
        if ('*' === $text) {
            return ['*'];
        }
        $names = [];
        foreach (explode('&', $text) as $part) {
            $name = str_ends_with($part, '=') ? substr($part, 0, -1) : $part;
            if (1 !== preg_match(self::NAME, $name) || \in_array($name, $names, true)) {
                return null;
            }
            $names[] = $name;
        }

        return $names;
    }

    /**
     * A listed app path: `/wallet/fund?amount=&source=`. A segment `*` stands for exactly one segment, a last
     * segment `**` for one or more. After `?` come the parameter names the path may carry (`?*` for any).
     *
     * @return PathPattern|null
     */
    public static function readPathPattern(string $text): ?array
    {
        $question = strpos($text, '?');
        $path = false === $question ? $text : substr($text, 0, $question);
        $names = false === $question ? [] : self::readNames(substr($text, $question + 1));
        if (null === $names || !str_starts_with($path, '/')) {
            return null;
        }
        $segments = '/' === $path ? [] : explode('/', substr($path, 1));
        $last = \count($segments) - 1;
        foreach ($segments as $i => $segment) {
            if ('**' === $segment) {
                if ($i !== $last) {
                    return null;
                }
            } elseif ('*' !== $segment && (1 !== preg_match(self::UNRESERVED, $segment) || '.' === $segment || '..' === $segment)) {
                return null;
            }
        }

        return ['segments' => $segments, 'parameters' => $names];
    }

    /**
     * @param list<string> $segments
     * @param PathPattern  $pattern
     */
    private static function pathMatches(array $segments, array $pattern): bool
    {
        $count = \count($pattern['segments']);
        $last = $pattern['segments'][$count - 1] ?? null;
        if ('**' === $last) {
            if (\count($segments) < $count) {
                return false;
            }
        } elseif (\count($segments) !== $count) {
            return false;
        }
        foreach ($pattern['segments'] as $i => $expected) {
            if ('**' === $expected) {
                return true;
            }
            if ('*' !== $expected && $expected !== ($segments[$i] ?? null)) {
                return false;
            }
        }

        return true;
    }

    /**
     * The parameter names a path may carry, from every listed pattern it matches; null when it matches none.
     * `['*']` means any name.
     *
     * @param list<string>      $segments
     * @param list<PathPattern> $patterns
     *
     * @return list<string>|null
     */
    public static function pathParameters(array $segments, array $patterns): ?array
    {
        $names = null;
        foreach ($patterns as $pattern) {
            if (!self::pathMatches($segments, $pattern)) {
                continue;
            }
            $names ??= [];
            foreach ($pattern['parameters'] as $name) {
                if (!\in_array($name, $names, true)) {
                    $names[] = $name;
                }
            }
        }

        return $names;
    }

    /**
     * A listed custom action: `open_kyc`, or `open_offer?offer_id=` with the value names it may carry.
     *
     * @return ActionPattern|null
     */
    public static function readActionPattern(string $text): ?array
    {
        $question = strpos($text, '?');
        $key = false === $question ? $text : substr($text, 0, $question);
        $values = false === $question ? [] : self::readNames(substr($text, $question + 1));
        if (null === $values || 1 !== preg_match(self::CUSTOM_ACTION_KEY, $key)) {
            return null;
        }

        return ['key' => $key, 'values' => $values];
    }

    /** The number of digits in a path segment: seven or more looks like a phone or account number. */
    public static function digitCount(string $segment): int
    {
        return \strlen((string) preg_replace('/[^0-9]/', '', $segment));
    }
}
