<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Signing requests, and the two checks the signing route makes before it reads one: the request key's signature
 * and, optionally, where the request came from.
 *
 * @phpstan-import-type Person from SigningRequest
 * @phpstan-import-type Reason from Reasons
 */
final class Request
{
    public const PROTOCOL = 1;
    /** The largest request body, in bytes. */
    public const MAX_BYTES = 4_194_304;
    public const MAX_DOCUMENTS = 10;
    private const MAX_TOKEN_LENGTH = 4096;
    private const ID = '/^[A-Za-z0-9_-]{1,64}$/D';
    private const ROLE = '/^[a-z][a-z0-9_]{0,39}$/D';
    private const NOT_SPACE_OR_AT = '[^\s\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}@]';

    private static function isTime(mixed $value): bool
    {
        return \is_int($value) && $value >= 0 && $value <= Documents::MAX_TIME;
    }

    /** @return Person|null */
    private static function readPerson(mixed $value): ?array
    {
        if (!$value instanceof JsonObject) {
            return null;
        }
        $type = $value->get('type');
        if ('user' !== $type && 'api_key' !== $type) {
            return null;
        }
        $person = ['type' => $type];
        if ($value->has('id')) {
            $id = $value->get('id');
            if (!\is_string($id) || 1 !== preg_match(self::ID, $id)) {
                return null;
            }
            $person['id'] = $id;
        }
        if ('user' === $type) {
            $email = $value->get('email');
            if (!\is_string($email) || Bytes::utf16Length($email) > 254 || 1 !== preg_match('/^' . self::NOT_SPACE_OR_AT . '+@' . self::NOT_SPACE_OR_AT . '+$/Du', $email)) {
                return null;
            }
            $role = $value->get('role');
            if (!\is_string($role) || 1 !== preg_match(self::ROLE, $role)) {
                return null;
            }
            $person['email'] = $email;
            $person['role'] = $role;
        } else {
            $prefix = $value->get('api_key_prefix');
            if (!\is_string($prefix) || 1 !== preg_match('/^[A-Za-z0-9_]{1,40}$/D', $prefix)) {
                return null;
            }
            $person['api_key_prefix'] = $prefix;
        }

        return $person;
    }

    /**
     * Reads a signing request from parsed JSON (a {@see JsonObject}, a `stdClass` or an array). Anything missing
     * or of the wrong type is `invalid_request`.
     *
     * @return array{ok: true, request: SigningRequest}|array{ok: false, id: string, reason: Reason}
     */
    public static function read(mixed $value): array
    {
        $value = JsonObject::from($value);
        $rawId = $value instanceof JsonObject ? $value->get('id') : null;
        $id = \is_string($rawId) && 1 === preg_match(self::ID, $rawId) ? $rawId : '';
        $invalid = ['ok' => false, 'id' => $id, 'reason' => Reasons::invalidRequest()];
        if (!$value instanceof JsonObject || '' === $id) {
            return $invalid;
        }
        $protocol = $value->get('protocol');
        if (self::PROTOCOL !== $protocol) {
            return \is_int($protocol) && $protocol > self::PROTOCOL ? ['ok' => false, 'id' => $id, 'reason' => Reasons::unsupportedProtocol()] : $invalid;
        }
        $purpose = $value->get('purpose');
        if ('publish' !== $purpose && 'preview' !== $purpose && 'setup_check' !== $purpose) {
            return $invalid;
        }
        $organization = $value->get('organization_id');
        if (!\is_string($organization) || 1 !== preg_match(self::ID, $organization)) {
            return $invalid;
        }
        $mode = $value->get('mode');
        if ('live' !== $mode && 'test' !== $mode) {
            return $invalid;
        }
        $created = $value->get('created_at');
        $expires = $value->get('expires_at');
        if (!self::isTime($created) || !self::isTime($expires) || $created > $expires) {
            return $invalid;
        }
        /** @var int $created */
        /** @var int $expires */
        $publisher = self::readPerson($value->get('publisher'));
        if (null === $publisher) {
            return $invalid;
        }
        $rawApprover = $value->get('approver');
        $approver = null === $rawApprover ? null : self::readPerson($rawApprover);
        if (null !== $rawApprover && null === $approver) {
            return $invalid;
        }
        $documents = $value->get('documents');
        if (!\is_array($documents) || \count($documents) < 1 || \count($documents) > self::MAX_DOCUMENTS) {
            return $invalid;
        }
        $texts = [];
        foreach ($documents as $text) {
            // A longer text is refused later, as a document that isn't canonical; here only the type matters
            if (!\is_string($text) || Bytes::utf16Length($text) > Canonical::MAX_BYTES) {
                return $invalid;
            }
            $texts[] = $text;
        }
        $info = $value->has('info') ? $value->get('info') : new JsonObject();
        if (!$info instanceof JsonObject) {
            return $invalid;
        }
        $approvals = $value->get('approvals') ?? [];
        if (!\is_array($approvals) || \count($approvals) > 5) {
            return $invalid;
        }
        $tokens = [];
        foreach ($approvals as $token) {
            if (!\is_string($token) || Bytes::utf16Length($token) > self::MAX_TOKEN_LENGTH) {
                return $invalid;
            }
            $tokens[] = $token;
        }
        $state = $value->get('signer_state');
        if (null !== $state && (!\is_string($state) || Bytes::utf16Length($state) > self::MAX_TOKEN_LENGTH)) {
            return $invalid;
        }

        return ['ok' => true, 'request' => new SigningRequest($id, $purpose, $organization, $mode, $created, $expires, $publisher, $approver, $texts, $info, $tokens, $state)];
    }

    // THE ROUTE'S OWN CHECKS

    /** The `Clikgate-Signature` value for a body: `t=<unix seconds>,v1=<hex HMAC-SHA256(request key, "<t>." + body)>`. */
    public static function requestSignature(string $body, #[\SensitiveParameter] string $requestKey, int $timestamp): string
    {
        return "t={$timestamp},v1=" . hash_hmac('sha256', "{$timestamp}." . $body, $requestKey);
    }

    /**
     * Checks the `Clikgate-Signature` header of a request to the signing route: the same scheme as Clikgate's
     * webhooks. Returns null when the signature is good, else `missing_signature`, `malformed_signature`,
     * `timestamp_outside_tolerance` or `no_matching_signature`.
     */
    public static function checkSignature(string $body, ?string $header, #[\SensitiveParameter] string $requestKey, int $nowSeconds, int $tolerance = 300): ?string
    {
        if (null === $header || '' === Text::jsTrim($header)) {
            return 'missing_signature';
        }
        $timestamp = null;
        $candidates = [];
        foreach (explode(',', $header) as $part) {
            $trimmed = Text::jsTrim($part);
            $equals = strpos($trimmed, '=');
            if (false === $equals) {
                continue;
            }
            $name = substr($trimmed, 0, $equals);
            $value = substr($trimmed, $equals + 1);
            if ('t' === $name) {
                $timestamp = $value;
            } elseif ('v1' === $name) {
                $candidates[] = $value;
            }
        }
        if (null === $timestamp || 1 !== preg_match('/^[0-9]{1,12}$/D', $timestamp) || [] === $candidates) {
            return 'malformed_signature';
        }
        if ($tolerance > 0 && abs($nowSeconds - (int) $timestamp) > $tolerance) {
            return 'timestamp_outside_tolerance';
        }
        $expected = hash_hmac('sha256', "{$timestamp}." . $body, $requestKey);
        $match = false;
        foreach ($candidates as $candidate) {
            if (hash_equals($expected, $candidate)) {
                $match = true;
            }
        }

        return $match ? null : 'no_matching_signature';
    }

    /** An IP address as bytes: 4 for IPv4, 16 for IPv6. An IPv6 address that wraps an IPv4 one comes back as IPv4. */
    public static function readIpAddress(string $text): ?string
    {
        if (1 === preg_match('/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/D', $text, $v4)) {
            $bytes = '';
            for ($i = 1; $i <= 4; ++$i) {
                $part = $v4[$i];
                if ((int) $part > 255 || (\strlen($part) > 1 && str_starts_with($part, '0'))) {
                    return null;
                }
                $bytes .= \chr((int) $part & 0xFF);
            }

            return $bytes;
        }
        $address = $text;
        if (str_starts_with($address, '[') && str_ends_with($address, ']')) {
            $address = substr($address, 1, -1);
        }
        $zone = strpos($address, '%');
        if (false !== $zone) {
            $address = substr($address, 0, $zone);
        }
        if (1 !== preg_match('/^[0-9A-Fa-f:.]{2,45}$/D', $address)) {
            return null;
        }
        $tail = [];
        $lastColon = strrpos($address, ':');
        if (str_contains($address, '.')) {
            if (false === $lastColon) {
                return null;
            }
            $embedded = self::readIpAddress(substr($address, $lastColon + 1));
            if (null === $embedded || 4 !== \strlen($embedded)) {
                return null;
            }
            $tail = [(\ord($embedded[0]) << 8) | \ord($embedded[1]), (\ord($embedded[2]) << 8) | \ord($embedded[3])];
            $address = substr($address, 0, $lastColon + 1);
            if (!str_ends_with($address, '::')) {
                $address = substr($address, 0, -1);
            }
        }
        $halves = explode('::', $address);
        if (\count($halves) > 2) {
            return null;
        }
        $groups = static function (string $part): ?array {
            if ('' === $part) {
                return [];
            }
            $out = [];
            foreach (explode(':', $part) as $group) {
                if (1 !== preg_match('/^[0-9A-Fa-f]{1,4}$/D', $group)) {
                    return null;
                }
                $out[] = (int) hexdec($group);
            }

            return $out;
        };
        $head = $groups($halves[0]);
        $rest = 2 === \count($halves) ? $groups($halves[1]) : [];
        if (null === $head || null === $rest) {
            return null;
        }
        $total = \count($head) + \count($rest) + \count($tail);
        if (2 === \count($halves) ? $total > 7 : 8 !== $total) {
            return null;
        }
        $all = [...$head, ...array_fill(0, 8 - $total, 0), ...$rest, ...$tail];
        $bytes = '';
        foreach ($all as $group) {
            $bytes .= \chr(($group >> 8) & 0xFF) . \chr($group & 0xFF);
        }
        // ::ffff:a.b.c.d is the IPv4 address a.b.c.d
        if (str_repeat("\0", 10) . "\xff\xff" === substr($bytes, 0, 12)) {
            return substr($bytes, 12);
        }

        return $bytes;
    }

    /**
     * `203.0.113.0/24`, `2001:db8::/32`, or a single address. Null when it isn't one.
     *
     * @return array{address: string, bits: int}|null
     */
    public static function readAddressRange(string $text): ?array
    {
        $slash = strpos($text, '/');
        $address = self::readIpAddress(false === $slash ? $text : substr($text, 0, $slash));
        if (null === $address) {
            return null;
        }
        $size = \strlen($address) * 8;
        if (false === $slash) {
            $bits = $size;
        } else {
            $suffix = substr($text, $slash + 1);
            $bits = 1 === preg_match('/^[0-9]{1,3}$/D', $suffix) ? (int) $suffix : -1;
        }
        if ($bits < 0 || $bits > $size) {
            return null;
        }

        return ['address' => $address, 'bits' => $bits];
    }

    /** @param array{address: string, bits: int} $range */
    public static function addressInRange(string $address, array $range): bool
    {
        if (\strlen($address) !== \strlen($range['address'])) {
            return false;
        }
        for ($bit = 0; $bit < $range['bits']; $bit += 8) {
            $width = min(8, $range['bits'] - $bit);
            $mask = (0xFF << (8 - $width)) & 0xFF;
            if ((\ord($address[$bit >> 3]) & $mask) !== (\ord($range['address'][$bit >> 3]) & $mask)) {
                return false;
            }
        }

        return true;
    }

    /**
     * The address a request came from: the connection's own with no trusted proxies, else the n-th entry from the
     * right of `X-Forwarded-For` (none when there aren't that many).
     */
    public static function clientAddress(?string $remoteAddress, ?string $forwardedFor, int $trustedProxies): ?string
    {
        if ($trustedProxies <= 0) {
            return $remoteAddress;
        }
        $entries = array_values(array_filter(array_map(Text::jsTrim(...), explode(',', $forwardedFor ?? '')), static fn(string $item): bool => '' !== $item));

        return $entries[\count($entries) - $trustedProxies] ?? null;
    }

    /**
     * True when the address is inside one of the ranges. An address that can't be read is never allowed.
     *
     * @param list<array{address: string, bits: int}> $ranges
     */
    public static function addressAllowed(?string $address, array $ranges): bool
    {
        if (null === $address) {
            return false;
        }
        $bytes = self::readIpAddress($address);
        if (null === $bytes) {
            return false;
        }
        foreach ($ranges as $range) {
            if (self::addressInRange($bytes, $range)) {
                return true;
            }
        }

        return false;
    }
}
