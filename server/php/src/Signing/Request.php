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
    /** How old or how far ahead the timestamp of a request to the signing route may be, in seconds. */
    public const ROUTE_TOLERANCE_SECONDS = 300;
    /** The most code points an approval token or a state token holds. */
    private const MAX_TOKEN_LENGTH = 4096;
    /** The most code points an email address holds. */
    private const MAX_EMAIL_LENGTH = 254;
    /** The most link domains a request may name under `info.link_domains`. */
    public const MAX_LINK_DOMAINS = 50;
    private const ID = '/^[A-Za-z0-9_-]{1,64}$/D';
    private const ROLE = '/^[a-z][a-z0-9_]{0,39}$/D';

    private static function isTime(mixed $value): bool
    {
        return \is_int($value) && $value >= 0 && $value <= Documents::MAX_TIME;
    }

    /**
     * An email address as a request may carry it: 3 to 254 code points, one `@` with something on both sides, and
     * no character that a log, a chat message or a page can't show as it is: nothing below U+0021, nothing from
     * U+007F to U+009F, no other kind of space, and no invisible character (the `remove` ranges of the folding
     * table). The tables decide, never the runtime's idea of a space.
     */
    public static function isEmail(string $value): bool
    {
        if (!Bytes::isUtf8($value)) {
            return false;
        }
        $length = 0;
        $at = -1;
        foreach (Bytes::chars($value) as $char) {
            $codePoint = Bytes::codePoint($char);
            if ($codePoint < 0x21 || ($codePoint >= 0x7F && $codePoint <= 0x9F)) {
                return false;
            }
            if ($codePoint >= 0x80 && (Bytes::inRanges($codePoint, Data::OTHER_SPACES) || Bytes::inRanges($codePoint, Data::FOLD_REMOVE))) {
                return false;
            }
            if (0x40 === $codePoint) {
                if ($at >= 0) {
                    return false;
                }
                $at = $length;
            }
            ++$length;
        }

        return $length <= self::MAX_EMAIL_LENGTH && $at > 0 && $at < $length - 1;
    }

    /**
     * True when every text in a parsed JSON value is valid Unicode. A request that holds one that isn't (from an
     * escape for half of a surrogate pair) is refused.
     */
    public static function isUnicodeJson(mixed $value, int $depth = 0): bool
    {
        if (\is_string($value)) {
            return Bytes::isUtf8($value);
        }
        if ($depth > 64) {
            return false;
        }
        if ($value instanceof JsonObject || $value instanceof \stdClass || \is_array($value)) {
            foreach ($value instanceof \stdClass ? get_object_vars($value) : $value as $key => $item) {
                if (!Bytes::isUtf8((string) $key) || !self::isUnicodeJson($item, $depth + 1)) {
                    return false;
                }
            }
        }

        return true;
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
            // Printable characters only: an email goes into logs, chat messages and pages
            if (!\is_string($email) || !self::isEmail($email)) {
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
        if (!$value instanceof JsonObject || '' === $id || !self::isUnicodeJson($value)) {
            return $invalid;
        }
        $protocol = $value->get('protocol');
        if (self::PROTOCOL !== $protocol) {
            return \is_int($protocol) && $protocol > self::PROTOCOL ? ['ok' => false, 'id' => $id, 'reason' => Reasons::unsupportedProtocol()] : $invalid;
        }
        $purpose = $value->get('purpose');
        if (!\in_array($purpose, ['publish', 'preview', 'setup_check', 'settings', 'withdraw'], true)) {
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
            // Only the type matters here: a text that is too long is refused as a document that isn't canonical
            if (!\is_string($text)) {
                return $invalid;
            }
            $texts[] = $text;
        }
        $info = $value->has('info') ? $value->get('info') : new JsonObject();
        if (!$info instanceof JsonObject) {
            return $invalid;
        }
        // What Clikgate reports about the organisation's link domains is a short list of texts, or nothing
        $linkDomains = $info->get('link_domains');
        if (null !== $linkDomains && (!\is_array($linkDomains) || \count($linkDomains) > self::MAX_LINK_DOMAINS)) {
            return $invalid;
        }
        $approvals = $value->get('approvals') ?? [];
        if (!\is_array($approvals) || \count($approvals) > 5) {
            return $invalid;
        }
        $tokens = [];
        foreach ($approvals as $token) {
            if (!\is_string($token) || Bytes::codePointLength($token) > self::MAX_TOKEN_LENGTH) {
                return $invalid;
            }
            $tokens[] = $token;
        }
        $state = $value->get('signer_state');
        if (null !== $state && (!\is_string($state) || Bytes::codePointLength($state) > self::MAX_TOKEN_LENGTH)) {
            return $invalid;
        }

        return ['ok' => true, 'request' => new SigningRequest($id, $purpose, $organization, $mode, $created, $expires, $publisher, $approver, $texts, $info, $tokens, $state, self::readRenews($value->get('renews'), \count($texts)), 'withdraw' === $purpose ? self::readRenews($value->get('withdraws'), 1) : null)];
    }

    /** The most signatures of one renewed document a signer looks at. */
    public const MAX_RENEWED_SIGNATURES = 8;

    /**
     * Reads `renews` of a request with `$count` documents. Anything but the shape it must have is null: what a
     * renewal brings is never a reason to refuse it, and a request without it is an ordinary one.
     *
     * @return array{documents: list<string>, signatures: list<list<array{kid: string, sig: string}>>}|null
     */
    public static function readRenews(mixed $value, int $count): ?array
    {
        if (!$value instanceof JsonObject) {
            return null;
        }
        $documents = $value->get('documents');
        $signatures = $value->get('signatures');
        if (!\is_array($documents) || !\is_array($signatures) || !array_is_list($documents) || !array_is_list($signatures) || \count($documents) !== $count || \count($signatures) !== $count) {
            return null;
        }
        $texts = [];
        $lists = [];
        for ($index = 0; $index < $count; ++$index) {
            $text = $documents[$index];
            $list = $signatures[$index];
            if (!\is_string($text) || !\is_array($list) || !array_is_list($list) || \count($list) < 1 || \count($list) > self::MAX_RENEWED_SIGNATURES) {
                return null;
            }
            $read = [];
            foreach ($list as $item) {
                if (!$item instanceof JsonObject) {
                    return null;
                }
                $kid = $item->get('kid');
                $sig = $item->get('sig');
                if (!\is_string($kid) || !\is_string($sig)) {
                    return null;
                }
                $read[] = ['kid' => $kid, 'sig' => $sig];
            }
            $texts[] = $text;
            $lists[] = $read;
        }

        return ['documents' => $texts, 'signatures' => $lists];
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
     * `timestamp_outside_tolerance` or `no_matching_signature`. The five minutes either way are fixed.
     */
    public static function checkSignature(string $body, ?string $header, #[\SensitiveParameter] string $requestKey, int $nowSeconds): ?string
    {
        // Spaces and tabs only: what may stand around a part of a header never depends on the runtime
        if (null === $header || '' === Bytes::trimSpaces($header)) {
            return 'missing_signature';
        }
        $timestamp = null;
        $candidates = [];
        foreach (explode(',', $header) as $part) {
            $trimmed = Bytes::trimSpaces($part);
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
        if (abs($nowSeconds - (int) $timestamp) > self::ROUTE_TOLERANCE_SECONDS) {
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
        if (1 === preg_match('/^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/D', $text, $v4)) {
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
        $entries = array_values(array_filter(\array_map(Bytes::trimSpaces(...), explode(',', $forwardedFor ?? '')), static fn(string $item): bool => '' !== $item));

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
