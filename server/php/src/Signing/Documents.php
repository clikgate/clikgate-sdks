<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The documents that get signed: a message, the delivery settings, a revocation notice, a withdrawal notice and a
 * "Check my setup" document, read from their canonical text with the strict reader.
 *
 * A read returns `['ok' => true, 'document' => JsonObject]` or `['ok' => false, 'problem' => ['code' => …,
 * 'path' => …, 'detail' => …]]`, where `code` is `not_canonical`, `unsupported_document` or `invalid_document`,
 * `path` a JSON pointer and `detail` the strict reader's own code.
 *
 * @phpstan-type Problem array{code: string, path?: string, detail?: string}
 * @phpstan-type ReadResult array{ok: true, document: JsonObject}|array{ok: false, problem: Problem}
 */
final class Documents
{
    public const MAX_APPS = 50;
    public const MAX_TIME = 253_402_300_799;
    public const MAX_VERSION = 2_147_483_647;
    /**
     * The highest version of signed settings, and the highest version a withdrawal covers: one below
     * {@see MAX_VERSION}, because a phone remembers the next one up.
     */
    public const MAX_SIGNED_VERSION = self::MAX_VERSION - 1;
    /** The highest value of each delivery limit. */
    public const MAX_PER_DAY = 50;
    public const MAX_PER_WEEK = 200;
    public const MAX_OVERLAYS_PER_SESSION = 5;
    public const MAX_QUIET_SCREENS = 200;
    public const MAX_QUIET_SCREEN_LENGTH = 100;
    public const MAX_QUIET_WORDS = 50;
    public const MAX_QUIET_WORD_LENGTH = 40;
    public const MAX_WEB_DOMAINS = 200;
    /** How long a preview lasts after it is signed, in seconds. A signer sets a preview's end itself, when it signs. */
    public const PREVIEW_SECONDS = 1800;
    /** What a signer allows for clocks that differ, in seconds, when it holds a window to its limits. */
    public const CLOCK_SECONDS = 300;

    private const ID = '/^[A-Za-z0-9_-]{1,64}$/D';
    private const IDENTIFIER = '/^[A-Za-z0-9._-]{1,255}$/D';
    private const VARIANT = '/^[a-z0-9_]{1,20}$/D';
    private const KEY_ID = '/^[a-z2-7]{16}$/D';
    private const NONCE = '/^[A-Za-z0-9_-]{16,64}$/D';
    /** A paired phone's preview ID. */
    private const PREVIEW_DEVICE = '/^[A-Za-z0-9_-]{16,64}$/D';
    private const MESSAGE_KEYS = ['apps', 'message', 'message_id', 'mode', 'not_after', 'not_before', 'org', 'preview', 'type', 'v', 'variant', 'version'];
    private const REVOCATION_KEYS = ['issued_at', 'org', 'revoked_kid', 'type', 'v'];
    private const SETUP_CHECK_KEYS = ['mode', 'nonce', 'org', 'type', 'v'];
    private const APP_KEYS = ['id', 'identifier', 'platform'];
    private const SETTINGS_KEYS = ['mode', 'not_after', 'org', 'settings', 'type', 'v', 'version'];
    private const SETTINGS_PARTS = ['limits', 'quiet', 'web_domains'];
    private const LIMIT_KEYS = ['overlays_per_session', 'per_day', 'per_week'];
    private const QUIET_KEYS = ['defaults', 'screens', 'words'];
    private const WITHDRAWAL_KEYS = ['issued_at', 'message_id', 'mode', 'org', 'through_version', 'type', 'v'];
    /** A control character. */
    private const CONTROL = '/[\x00-\x1f\x7f]/';
    /** A capital letter of the basic Latin alphabet. */
    private const CAPITAL = '/[A-Z]/';

    /** @return array{ok: false, problem: Problem} */
    private static function bad(string $path): array
    {
        return ['ok' => false, 'problem' => ['code' => 'invalid_document', 'path' => $path]];
    }

    /** @param list<string> $keys */
    private static function hasExactly(JsonObject $object, array $keys): bool
    {
        if (\count($object) !== \count($keys)) {
            return false;
        }
        foreach ($keys as $key) {
            if (!$object->has($key)) {
                return false;
            }
        }

        return true;
    }

    public static function isInteger(mixed $value, int $low, int $high): bool
    {
        return \is_int($value) && $value >= $low && $value <= $high;
    }

    private static function matches(mixed $value, string $pattern): bool
    {
        return \is_string($value) && 1 === preg_match($pattern, $value);
    }

    /** @return ReadResult */
    private static function parse(string $text): array
    {
        try {
            $value = Canonical::parse($text);
        } catch (CanonicalException $e) {
            return ['ok' => false, 'problem' => ['code' => 'not_canonical', 'detail' => $e->errorCode]];
        }
        if (!$value instanceof JsonObject) {
            return self::bad('');
        }

        return ['ok' => true, 'document' => $value];
    }

    /** @return Problem|null */
    private static function header(JsonObject $object, string $type): ?array
    {
        // The version and type come first: a document of a later version or another kind is "unsupported"
        if (1 !== $object->get('v') || $object->get('type') !== $type) {
            return ['code' => 'unsupported_document', 'path' => 1 !== $object->get('v') ? '/v' : '/type'];
        }

        return null;
    }

    /** The type a canonical document says it is (`inapp_message`, `revocation`, `setup_check`, …), or null. */
    public static function documentType(string $text): ?string
    {
        $parsed = self::parse($text);
        if (!$parsed['ok']) {
            return null;
        }
        $type = $parsed['document']->get('type');

        return \is_string($type) ? $type : null;
    }

    /**
     * Reads a message document from its canonical text. The header must have exactly the twelve keys, each of
     * the right type; `message` must be an object with an integer `schema_version`.
     *
     * `$form` says which form is read: `signed` (what an app reads) unless a signer reads a request (`request`).
     * They differ for a preview only: a preview is asked for without an end, and the signer writes the end into
     * what it signs.
     *
     * @return ReadResult
     */
    public static function readMessageDocument(string $text, string $form = 'signed'): array
    {
        $parsed = self::parse($text);
        if (!$parsed['ok']) {
            return $parsed;
        }
        $d = $parsed['document'];
        $unsupported = self::header($d, 'inapp_message');
        if (null !== $unsupported) {
            return ['ok' => false, 'problem' => $unsupported];
        }
        if (!self::hasExactly($d, self::MESSAGE_KEYS)) {
            return self::bad('');
        }
        if (!self::matches($d->get('org'), self::ID)) {
            return self::bad('/org');
        }
        $mode = $d->get('mode');
        if ('live' !== $mode && 'test' !== $mode) {
            return self::bad('/mode');
        }
        $apps = $d->get('apps');
        if ('all' !== $apps) {
            if (!\is_array($apps) || \count($apps) < 1 || \count($apps) > self::MAX_APPS) {
                return self::bad('/apps');
            }
            foreach (array_values($apps) as $i => $app) {
                if (!$app instanceof JsonObject || !self::hasExactly($app, self::APP_KEYS)) {
                    return self::bad("/apps/{$i}");
                }
                if (!self::matches($app->get('id'), self::ID)) {
                    return self::bad("/apps/{$i}/id");
                }
                if ('android' !== $app->get('platform') && 'ios' !== $app->get('platform')) {
                    return self::bad("/apps/{$i}/platform");
                }
                if (!self::matches($app->get('identifier'), self::IDENTIFIER)) {
                    return self::bad("/apps/{$i}/identifier");
                }
            }
        }
        if (!self::matches($d->get('message_id'), self::ID)) {
            return self::bad('/message_id');
        }
        if (!self::isInteger($d->get('version'), 1, self::MAX_VERSION)) {
            return self::bad('/version');
        }
        $variant = $d->get('variant');
        if (null !== $variant && !self::matches($variant, self::VARIANT)) {
            return self::bad('/variant');
        }
        // false, or the one phone a preview is for
        $preview = $d->get('preview');
        if (false !== $preview) {
            if (!$preview instanceof JsonObject || !self::hasExactly($preview, ['device'])) {
                return self::bad('/preview');
            }
            if (!self::matches($preview->get('device'), self::PREVIEW_DEVICE)) {
                return self::bad('/preview/device');
            }
        }
        $notBefore = $d->get('not_before');
        $notAfter = $d->get('not_after');
        if (null !== $notBefore && !self::isInteger($notBefore, 0, self::MAX_TIME)) {
            return self::bad('/not_before');
        }
        if (null !== $notAfter && !self::isInteger($notAfter, 0, self::MAX_TIME)) {
            return self::bad('/not_after');
        }
        if (\is_int($notBefore) && \is_int($notAfter) && $notBefore >= $notAfter) {
            return self::bad('/not_after');
        }
        // A preview is shown at once and always ends: it has no start, and once it is signed it has an end. In a
        // request it has none yet: the signer writes it when it signs, so the time a preview lasts runs from signing
        if (false !== $preview && null !== $notBefore) {
            return self::bad('/not_before');
        }
        if (false !== $preview && (null === $notAfter) !== ('request' === $form)) {
            return self::bad('/not_after');
        }
        $message = $d->get('message');
        if (!$message instanceof JsonObject) {
            return self::bad('/message');
        }
        if (!self::isInteger($message->get('schema_version'), 1, self::MAX_VERSION)) {
            return self::bad('/message/schema_version');
        }

        return ['ok' => true, 'document' => $d];
    }

    /**
     * A preview as it is signed: the document a signer was asked for, with its end written in. The answer carries
     * this text, because it is the one the signatures are for.
     */
    public static function previewWithEnd(string $text, int $notAfter): string
    {
        $value = Canonical::parse($text);
        if (!$value instanceof JsonObject) {
            throw new \InvalidArgumentException('not a document');
        }
        $value->set('not_after', $notAfter);
        $signed = Canonical::canonicalize($value);
        if (!self::readMessageDocument($signed)['ok']) {
            throw new \InvalidArgumentException('not a valid preview');
        }

        return $signed;
    }

    /**
     * Reads a revocation notice: exactly `issued_at`, `org`, `revoked_kid`, `type`, `v`.
     *
     * @return ReadResult
     */
    public static function readRevocationNotice(string $text): array
    {
        $parsed = self::parse($text);
        if (!$parsed['ok']) {
            return $parsed;
        }
        $d = $parsed['document'];
        $unsupported = self::header($d, 'revocation');
        if (null !== $unsupported) {
            return ['ok' => false, 'problem' => $unsupported];
        }
        if (!self::hasExactly($d, self::REVOCATION_KEYS)) {
            return self::bad('');
        }
        if (!self::matches($d->get('org'), self::ID)) {
            return self::bad('/org');
        }
        if (!self::matches($d->get('revoked_kid'), self::KEY_ID)) {
            return self::bad('/revoked_kid');
        }
        if (!self::isInteger($d->get('issued_at'), 0, self::MAX_TIME)) {
            return self::bad('/issued_at');
        }

        return ['ok' => true, 'document' => $d];
    }

    /** The canonical text of a revocation notice. */
    public static function writeRevocationNotice(string $org, string $revokedKeyId, int $issuedAt): string
    {
        $text = Canonical::canonicalize(['v' => 1, 'type' => 'revocation', 'org' => $org, 'revoked_kid' => $revokedKeyId, 'issued_at' => $issuedAt]);
        if (!self::readRevocationNotice($text)['ok']) {
            throw new \InvalidArgumentException('not a valid revocation notice');
        }

        return $text;
    }

    /**
     * Reads a "Check my setup" document: exactly `mode`, `nonce`, `org`, `type`, `v`.
     *
     * @return ReadResult
     */
    public static function readSetupCheck(string $text): array
    {
        $parsed = self::parse($text);
        if (!$parsed['ok']) {
            return $parsed;
        }
        $d = $parsed['document'];
        $unsupported = self::header($d, 'setup_check');
        if (null !== $unsupported) {
            return ['ok' => false, 'problem' => $unsupported];
        }
        if (!self::hasExactly($d, self::SETUP_CHECK_KEYS)) {
            return self::bad('');
        }
        if (!self::matches($d->get('org'), self::ID)) {
            return self::bad('/org');
        }
        if ('live' !== $d->get('mode') && 'test' !== $d->get('mode')) {
            return self::bad('/mode');
        }
        if (!self::matches($d->get('nonce'), self::NONCE)) {
            return self::bad('/nonce');
        }

        return ['ok' => true, 'document' => $d];
    }

    /** True for a text of 1 to `$most` characters (code points) without control characters. */
    private static function isName(mixed $value, int $most): bool
    {
        if (!\is_string($value) || '' === $value || 1 === preg_match(self::CONTROL, $value)) {
            return false;
        }

        // A text of `$most` code points has at most four times as many bytes
        return \strlen($value) <= $most * 4 && Bytes::codePointLength($value) <= $most;
    }

    /**
     * Reads signed settings from their canonical text: exactly `mode`, `not_after`, `org`, `settings`, `type`, `v`,
     * `version`, and inside `settings` exactly `limits`, `quiet`, `web_domains`.
     *
     * @return ReadResult
     */
    public static function readSettingsDocument(string $text): array
    {
        $parsed = self::parse($text);
        if (!$parsed['ok']) {
            return $parsed;
        }
        $d = $parsed['document'];
        $unsupported = self::header($d, 'inapp_settings');
        if (null !== $unsupported) {
            return ['ok' => false, 'problem' => $unsupported];
        }
        if (!self::hasExactly($d, self::SETTINGS_KEYS)) {
            return self::bad('');
        }
        if (!self::matches($d->get('org'), self::ID)) {
            return self::bad('/org');
        }
        if ('live' !== $d->get('mode') && 'test' !== $d->get('mode')) {
            return self::bad('/mode');
        }
        if (!self::isInteger($d->get('version'), 1, self::MAX_SIGNED_VERSION)) {
            return self::bad('/version');
        }
        if (!self::isInteger($d->get('not_after'), 0, self::MAX_TIME)) {
            return self::bad('/not_after');
        }
        $settings = $d->get('settings');
        if (!$settings instanceof JsonObject || !self::hasExactly($settings, self::SETTINGS_PARTS)) {
            return self::bad('/settings');
        }
        $limits = $settings->get('limits');
        if (!$limits instanceof JsonObject || !self::hasExactly($limits, self::LIMIT_KEYS)) {
            return self::bad('/settings/limits');
        }
        if (!self::isInteger($limits->get('per_day'), 1, self::MAX_PER_DAY)) {
            return self::bad('/settings/limits/per_day');
        }
        if (!self::isInteger($limits->get('per_week'), 1, self::MAX_PER_WEEK)) {
            return self::bad('/settings/limits/per_week');
        }
        if (!self::isInteger($limits->get('overlays_per_session'), 1, self::MAX_OVERLAYS_PER_SESSION)) {
            return self::bad('/settings/limits/overlays_per_session');
        }
        $quiet = $settings->get('quiet');
        if (!$quiet instanceof JsonObject || !self::hasExactly($quiet, self::QUIET_KEYS)) {
            return self::bad('/settings/quiet');
        }
        if (!\is_bool($quiet->get('defaults'))) {
            return self::bad('/settings/quiet/defaults');
        }
        $screens = $quiet->get('screens');
        if (!\is_array($screens) || \count($screens) > self::MAX_QUIET_SCREENS) {
            return self::bad('/settings/quiet/screens');
        }
        foreach (array_values($screens) as $i => $screen) {
            if (!self::isName($screen, self::MAX_QUIET_SCREEN_LENGTH)) {
                return self::bad("/settings/quiet/screens/{$i}");
            }
        }
        $words = $quiet->get('words');
        if (!\is_array($words) || \count($words) > self::MAX_QUIET_WORDS) {
            return self::bad('/settings/quiet/words');
        }
        foreach (array_values($words) as $i => $word) {
            if (!self::isName($word, self::MAX_QUIET_WORD_LENGTH) || !\is_string($word) || 1 === preg_match(self::CAPITAL, $word)) {
                return self::bad("/settings/quiet/words/{$i}");
            }
        }
        $domains = $settings->get('web_domains');
        if (null !== $domains) {
            if (!\is_array($domains) || \count($domains) > self::MAX_WEB_DOMAINS) {
                return self::bad('/settings/web_domains');
            }
            foreach (array_values($domains) as $i => $host) {
                if (!\is_string($host) || !Address::isHost($host)) {
                    return self::bad("/settings/web_domains/{$i}");
                }
            }
        }

        return ['ok' => true, 'document' => $d];
    }

    /**
     * Reads a withdrawal notice: exactly `issued_at`, `message_id`, `mode`, `org`, `through_version`, `type`, `v`.
     *
     * @return ReadResult
     */
    public static function readWithdrawalNotice(string $text): array
    {
        $parsed = self::parse($text);
        if (!$parsed['ok']) {
            return $parsed;
        }
        $d = $parsed['document'];
        $unsupported = self::header($d, 'withdrawal');
        if (null !== $unsupported) {
            return ['ok' => false, 'problem' => $unsupported];
        }
        if (!self::hasExactly($d, self::WITHDRAWAL_KEYS)) {
            return self::bad('');
        }
        if (!self::matches($d->get('org'), self::ID)) {
            return self::bad('/org');
        }
        if ('live' !== $d->get('mode') && 'test' !== $d->get('mode')) {
            return self::bad('/mode');
        }
        if (!self::matches($d->get('message_id'), self::ID)) {
            return self::bad('/message_id');
        }
        if (!self::isInteger($d->get('through_version'), 1, self::MAX_SIGNED_VERSION)) {
            return self::bad('/through_version');
        }
        if (!self::isInteger($d->get('issued_at'), 0, self::MAX_TIME)) {
            return self::bad('/issued_at');
        }

        return ['ok' => true, 'document' => $d];
    }

    /** The canonical text of a withdrawal notice. */
    public static function writeWithdrawalNotice(string $org, string $mode, string $messageId, int $throughVersion, int $issuedAt): string
    {
        $text = Canonical::canonicalize(['v' => 1, 'type' => 'withdrawal', 'org' => $org, 'mode' => $mode, 'message_id' => $messageId, 'through_version' => $throughVersion, 'issued_at' => $issuedAt]);
        if (!self::readWithdrawalNotice($text)['ok']) {
            throw new \InvalidArgumentException('not a valid withdrawal notice');
        }

        return $text;
    }

    /**
     * One hash for all the documents of a request, in order: SHA-256 over the SHA-256 of each document.
     *
     * @param list<string> $documents
     */
    public static function documentsDigest(array $documents): string
    {
        return bin2hex(Bytes::sha256(...\array_map(static fn(string $text): string => Bytes::sha256($text), $documents)));
    }

    /** One step of a JSON pointer (RFC 6901). */
    public static function pointer(string $path, string|int $key): string
    {
        return $path . '/' . str_replace(['~', '/'], ['~0', '~1'], (string) $key);
    }
}
