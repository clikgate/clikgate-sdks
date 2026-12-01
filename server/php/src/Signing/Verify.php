<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What an app does with a signed message, written out as a reference (the mobile SDKs and Clikgate's delivery are
 * held to the same steps). Useful to check, on your own server, what your apps will accept. Nothing here signs.
 *
 * Failures: `malformed`, `unknown_key`, `key_revoked`, `wrong_mode`, `bad_signature`, `wrong_app`, `expired`,
 * `older_version`.
 *
 * @phpstan-type Trust array{keys: list<PublicKey>, mode: string, platform: string, identifier: string}
 * @phpstan-type Result array{ok: true, document: JsonObject, keyId: string}|array{ok: false, failure: string}
 */
final class Verify
{
    public const MAX_SIGNATURES = 8;
    public const MAX_TRUSTED_KEYS = 8;

    /**
     * Reads the keys given at setup. A text that isn't a public key is left out, and at most eight are kept.
     *
     * @param list<string> $texts
     *
     * @return list<PublicKey>
     */
    public static function trustedKeys(array $texts): array
    {
        $out = [];
        foreach ($texts as $text) {
            try {
                $key = Keys::parsePublicKey($text);
            } catch (KeyException) {
                continue;
            }
            $known = false;
            foreach ($out as $item) {
                if ($item->keyId === $key->keyId) {
                    $known = true;
                }
            }
            if (!$known && \count($out) < self::MAX_TRUSTED_KEYS) {
                $out[] = $key;
            }
        }

        return $out;
    }

    private static function fits(PublicKey $key, string $mode): bool
    {
        return 'live' === $mode ? ('live' === $key->role || 'backup' === $key->role) : 'test' === $key->role;
    }

    /** @param list<PublicKey> $keys */
    private static function find(array $keys, mixed $kid): ?PublicKey
    {
        foreach ($keys as $key) {
            if ($key->keyId === $kid) {
                return $key;
            }
        }

        return null;
    }

    /** @return list<mixed>|null */
    private static function signatures(mixed $value): ?array
    {
        return \is_array($value) && array_is_list($value) ? \array_slice($value, 0, self::MAX_SIGNATURES) : null;
    }

    /**
     * Takes in one revocation notice (`signed` and `signatures`). It counts only when a backup key the app trusts
     * signed it and it names a live key the app trusts; then that key is revoked for good. Returns the revoked key
     * ID, or null when the notice has no effect.
     *
     * @param Trust $trust
     */
    public static function acceptRevocation(mixed $notice, array $trust, AppState $state): ?string
    {
        $signed = Signatures::field($notice, 'signed');
        $signatures = self::signatures(Signatures::field($notice, 'signatures'));
        if (!\is_string($signed) || null === $signatures || \strlen($signed) > Canonical::MAX_BYTES) {
            return null;
        }
        $signer = false;
        foreach ($signatures as $signature) {
            $key = self::find($trust['keys'], Signatures::field($signature, 'kid'));
            if (null !== $key && 'backup' === $key->role && Signatures::verifyDocument($key, 'revocation', $signed, $signature)) {
                $signer = true;
                break;
            }
        }
        if (!$signer) {
            return null;
        }
        $read = Documents::readRevocationNotice($signed);
        if (!$read['ok']) {
            return null;
        }
        $target = self::find($trust['keys'], $read['document']->get('revoked_kid'));
        if (null === $target || 'live' !== $target->role) {
            return null;
        }
        $state->revoked[$target->keyId] = true;

        return $target->keyId;
    }

    /**
     * Checks one message of a manifest (`id`, `version`, `variant`, `signed`, `signatures`), in the order every
     * app follows. On success the version is remembered (previews aren't). Never throws.
     *
     * @param Trust $trust
     *
     * @return Result
     */
    public static function verifyMessage(mixed $entry, array $trust, AppState $state, int $nowSeconds, bool $paired = false): array
    {
        $fail = static fn(string $failure): array => ['ok' => false, 'failure' => $failure];
        $signed = Signatures::field($entry, 'signed');
        $signatures = self::signatures(Signatures::field($entry, 'signatures'));
        if (!\is_string($signed) || null === $signatures) {
            return $fail('malformed');
        }
        if (\strlen($signed) > Canonical::MAX_BYTES) {
            return $fail('malformed');
        }
        $keyId = null;
        $sawKnown = false;
        $sawRevoked = false;
        $sawOtherMode = false;
        foreach ($signatures as $signature) {
            $key = self::find($trust['keys'], Signatures::field($signature, 'kid'));
            if (null === $key) {
                continue;
            }
            $sawKnown = true;
            if (isset($state->revoked[$key->keyId])) {
                $sawRevoked = true;
                continue;
            }
            if (!self::fits($key, $trust['mode'])) {
                $sawOtherMode = true;
                continue;
            }
            if (Signatures::verifyDocument($key, 'inapp-message', $signed, $signature)) {
                $keyId = $key->keyId;
                break;
            }
        }
        if (null === $keyId) {
            if (!$sawKnown) {
                return $fail('unknown_key');
            }
            // A signature that was tried and failed outranks the reasons for not trying the others
            foreach ($signatures as $signature) {
                $key = self::find($trust['keys'], Signatures::field($signature, 'kid'));
                if (null !== $key && !isset($state->revoked[$key->keyId]) && self::fits($key, $trust['mode'])) {
                    return $fail('bad_signature');
                }
            }

            return $fail($sawRevoked ? 'key_revoked' : ($sawOtherMode ? 'wrong_mode' : 'bad_signature'));
        }
        $read = Documents::readMessageDocument($signed);
        if (!$read['ok']) {
            return $fail('malformed');
        }
        $document = $read['document'];
        if ($document->get('mode') !== $trust['mode']) {
            return $fail('wrong_mode');
        }
        $apps = $document->get('apps');
        if ('all' !== $apps) {
            $match = false;
            foreach (\is_array($apps) ? $apps : [] as $app) {
                if ($app instanceof JsonObject && $app->get('platform') === $trust['platform'] && $app->get('identifier') === $trust['identifier']) {
                    $match = true;
                }
            }
            if (!$match) {
                return $fail('wrong_app');
            }
        }
        $variant = Signatures::field($entry, 'variant');
        if ($document->get('message_id') !== Signatures::field($entry, 'id') || $document->get('version') !== Signatures::field($entry, 'version') || $document->get('variant') !== $variant) {
            return $fail('malformed');
        }
        $preview = true === $document->get('preview');
        if ($preview && ('test' !== $trust['mode'] || !$paired)) {
            return $fail('malformed');
        }
        // A paired test phone may be shown a Test message outside its window; nothing else may
        $outsideWindowAllowed = 'test' === $trust['mode'] && $paired;
        $notAfter = $document->get('not_after');
        if (!$outsideWindowAllowed && \is_int($notAfter) && $nowSeconds >= $notAfter) {
            return $fail('expired');
        }
        if (!$preview) {
            $id = $document->get('message_id');
            $version = $document->get('version');
            if (!\is_string($id) || !\is_int($version)) {
                return $fail('malformed');
            }
            $seen = $state->versions[$id] ?? null;
            if (null !== $seen && $version < $seen) {
                return $fail('older_version');
            }
            $state->versions[$id] = $version;
        }

        return ['ok' => true, 'document' => $document, 'keyId' => $keyId];
    }

    /**
     * One manifest (`revocations`, `messages`): the revocations first, then every message, in order.
     *
     * @param Trust $trust
     *
     * @return list<Result>
     */
    public static function verifyManifest(mixed $manifest, array $trust, AppState $state, int $nowSeconds): array
    {
        $revocations = Signatures::field($manifest, 'revocations');
        foreach (\is_array($revocations) ? $revocations : [] as $notice) {
            self::acceptRevocation($notice, $trust, $state);
        }
        $messages = Signatures::field($manifest, 'messages');
        $out = [];
        foreach (\is_array($messages) ? $messages : [] as $entry) {
            $out[] = self::verifyMessage($entry, $trust, $state, $nowSeconds);
        }

        return $out;
    }

    /**
     * Whether an app may put a value it got from Clikgate at delivery into a signed text. Such values aren't
     * signed, so only narrow shapes are let through. Lengths count code points.
     */
    public static function acceptPlaceholderValue(string $name, mixed $value): bool
    {
        if (!\is_string($value) || !Bytes::isUtf8($value)) {
            return false;
        }
        $length = \count(Bytes::chars($value));
        $digits = \strlen((string) preg_replace('/[^0-9]/', '', $value));
        $addressLike = 1 === preg_match('/\.\p{L}{2}/u', $value);
        if ('first_name_of_referrer' === $name) {
            return $length >= 1 && $length <= 40 && 1 === preg_match("/^[\\p{L}\\p{M} '\u{2019}-]+$/Du", $value) && 1 === preg_match('/\p{L}/u', $value);
        }
        if ('campaign_name' === $name || 'partner_display_name' === $name) {
            return $length >= 1 && $length <= 60
                && 1 === preg_match("/^[\\p{L}\\p{M}0-9 '\u{2019}.,&()\\/+!%#-]+$/Du", $value)
                && 1 === preg_match('/[\p{L}0-9]/u', $value)
                && $digits < 7
                && 1 !== preg_match('/www\./i', $value)
                && !$addressLike;
        }
        if ('reward_amount' === $name) {
            $others = 0;
            foreach (Bytes::chars($value) as $char) {
                if (1 === preg_match('/^[\p{L}\p{Sc}]$/Du', $char)) {
                    ++$others;
                }
            }

            return $length >= 1 && $length <= 24
                && 1 === preg_match("/^[\\p{L}\\p{Sc}0-9., \u{00a0}\u{202f}]+$/Du", $value)
                && $digits >= 1
                && $others <= 4
                && !$addressLike;
        }

        return false;
    }
}
