<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What an app does with a signed message, written out as a reference (the mobile SDKs and Clikgate's delivery are
 * held to the same steps). Useful to check, on your own server, what your apps will accept. Nothing here signs.
 *
 * Failures: `malformed`, `unknown_key`, `key_revoked`, `wrong_mode`, `bad_signature`, `wrong_app`, `wrong_device`,
 * `expired`, `older_version`.
 *
 * Options of a check: `paired` (the message was asked for by a paired test phone, "Show now") and `previewId`
 * (this phone's own preview ID, when it is paired for previews).
 *
 * @phpstan-type Trust array{keys: list<PublicKey>, mode: string, platform: string, identifier: string}
 * @phpstan-type Result array{ok: true, document: JsonObject, keyId: string}|array{ok: false, failure: string}
 * @phpstan-type VerifyOptions array{paired?: bool, previewId?: ?string}
 * @phpstan-type Limits array{per_day: int, per_week: int, overlays_per_session: int}
 * @phpstan-type SettingsResult array{ok: true, document: JsonObject, keyId: string}|array{ok: false, failure: string}
 * @phpstan-type UnsignedSettings array{limits: array{per_day: mixed, per_week: mixed, overlays_per_session: mixed}|null, quiet_screens: list<string>, quiet_words: list<string>, web_domains: list<string>|null}
 * @phpstan-type SettingsInForce array{source: string, limits: Limits, quiet_defaults: bool, quiet_screens: list<string>, quiet_words: list<string>, web_domains: list<string>|null}
 */
final class Verify
{
    public const MAX_SIGNATURES = 8;
    public const MAX_TRUSTED_KEYS = 8;
    /** The name the version of the signed settings is remembered under. No message ID can be this. */
    public const SETTINGS_NAME = '~settings';
    /** The limits of an app that holds no settings it can trust. */
    public const FLOOR_LIMITS = ['per_day' => 1, 'per_week' => 3, 'overlays_per_session' => 1];
    /** The spaces an amount may hold: U+0020, U+00A0 and U+202F. */
    private const VALUE_SPACES = [0x20, 0xA0, 0x202F];
    /** From this many digits on, a number could be a phone or account number (the same count the text rules use). */
    private const LONG_NUMBER_DIGITS = 7;

    /** @var list<list<string>>|null */
    private static ?array $valueSecrets = null;
    /** @var list<list<string>>|null */
    private static ?array $valuePhraseWords = null;
    /** @var array<string, true>|null */
    private static ?array $currencySigns = null;
    /** @var array<string, true>|null */
    private static ?array $currencyWords = null;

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
     * app follows: the bytes, the first signature by a trusted key that isn't revoked and fits the mode, the
     * document's shape, its mode, its apps, its ID, version and variant, a preview only on the phone it names, the
     * end of its window, and that it isn't older than a version already seen. On success the version is remembered
     * (previews aren't). Never throws.
     *
     * @param Trust         $trust
     * @param VerifyOptions $options
     *
     * @return Result
     */
    public static function verifyMessage(mixed $entry, array $trust, AppState $state, int $nowSeconds, array $options = []): array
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
        // A preview is for one phone: the one whose preview ID it names
        $preview = $document->get('preview');
        $previewId = $options['previewId'] ?? null;
        if ($preview instanceof JsonObject && (!\is_string($previewId) || $previewId !== $preview->get('device'))) {
            return $fail('wrong_device');
        }
        // A paired test phone may be shown a Test message outside its window ("Show now"); a preview, and anything
        // in a Live app, never
        $outsideWindowAllowed = 'test' === $trust['mode'] && true === ($options['paired'] ?? false) && false === $preview;
        $notAfter = $document->get('not_after');
        if (!$outsideWindowAllowed && \is_int($notAfter) && $nowSeconds >= $notAfter) {
            return $fail('expired');
        }
        if (false === $preview) {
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
     * The key that signed a notice for `$purpose`: the first of up to eight signatures made by a trusted key that
     * isn't revoked and fits the app's mode. The same search as for a message.
     *
     * @param Trust $trust
     *
     * @return array{ok: true, keyId: string}|array{ok: false, failure: string}
     */
    private static function signerOf(mixed $notice, string $purpose, array $trust, AppState $state): array
    {
        $signed = Signatures::field($notice, 'signed');
        $signatures = self::signatures(Signatures::field($notice, 'signatures'));
        if (!\is_string($signed) || null === $signatures || \strlen($signed) > Canonical::MAX_BYTES) {
            return ['ok' => false, 'failure' => 'malformed'];
        }
        $sawKnown = false;
        $sawRevoked = false;
        $sawOtherMode = false;
        $tried = false;
        foreach ($signatures as $signature) {
            $key = self::find($trust['keys'], Signatures::field($signature, 'kid'));
            if (null === $key) {
                continue;
            }
            $sawKnown = true;
            if (isset($state->revoked[$key->keyId])) {
                $sawRevoked = true;
            } elseif (!self::fits($key, $trust['mode'])) {
                $sawOtherMode = true;
            } elseif (Signatures::verifyDocument($key, $purpose, $signed, $signature)) {
                return ['ok' => true, 'keyId' => $key->keyId];
            } else {
                $tried = true;
            }
        }
        if (!$sawKnown) {
            return ['ok' => false, 'failure' => 'unknown_key'];
        }
        // A signature that was tried and failed outranks the reasons for not trying the others
        if ($tried) {
            return ['ok' => false, 'failure' => 'bad_signature'];
        }

        return ['ok' => false, 'failure' => $sawRevoked ? 'key_revoked' : ($sawOtherMode ? 'wrong_mode' : 'bad_signature')];
    }

    /**
     * Takes in one withdrawal notice (`signed` and `signatures`). It counts only when a key the app trusts for its
     * mode signed it, for the purpose `withdrawal`, and the notice is for the app's mode. From then on no version
     * of that message up to `through_version` is shown: the app remembers the next version as the lowest it
     * accepts, for good. A later version, signed after the notice, is shown as usual. Returns what was withdrawn,
     * or null when the notice has no effect. Previews are not affected.
     *
     * @param Trust $trust
     *
     * @return array{message_id: string, through_version: int}|null
     */
    public static function acceptWithdrawal(mixed $notice, array $trust, AppState $state): ?array
    {
        if (!self::signerOf($notice, 'withdrawal', $trust, $state)['ok']) {
            return null;
        }
        $signed = Signatures::field($notice, 'signed');
        $read = \is_string($signed) ? Documents::readWithdrawalNotice($signed) : ['ok' => false];
        if (!$read['ok'] || $read['document']->get('mode') !== $trust['mode']) {
            return null;
        }
        $id = $read['document']->get('message_id');
        $through = $read['document']->get('through_version');
        if (!\is_string($id) || !\is_int($through)) {
            return null;
        }
        $seen = $state->versions[$id] ?? null;
        if (null === $seen || $seen <= $through) {
            $state->versions[$id] = $through + 1;
        }

        return ['message_id' => $id, 'through_version' => $through];
    }

    /**
     * Checks signed settings without remembering anything: signature, shape, mode, end and version.
     *
     * @param Trust $trust
     *
     * @return SettingsResult
     */
    private static function checkSettings(mixed $notice, array $trust, AppState $state, int $nowSeconds): array
    {
        $signer = self::signerOf($notice, 'inapp-settings', $trust, $state);
        if (!$signer['ok']) {
            return $signer;
        }
        $signed = Signatures::field($notice, 'signed');
        $read = \is_string($signed) ? Documents::readSettingsDocument($signed) : ['ok' => false];
        if (!$read['ok']) {
            return ['ok' => false, 'failure' => 'malformed'];
        }
        $document = $read['document'];
        if ($document->get('mode') !== $trust['mode']) {
            return ['ok' => false, 'failure' => 'wrong_mode'];
        }
        $notAfter = $document->get('not_after');
        $version = $document->get('version');
        if (!\is_int($notAfter) || !\is_int($version)) {
            return ['ok' => false, 'failure' => 'malformed'];
        }
        if ($nowSeconds >= $notAfter) {
            return ['ok' => false, 'failure' => 'expired'];
        }
        $seen = $state->versions[self::SETTINGS_NAME] ?? null;
        if (null !== $seen && $version < $seen) {
            return ['ok' => false, 'failure' => 'older_version'];
        }

        return ['ok' => true, 'document' => $document, 'keyId' => $signer['keyId']];
    }

    /**
     * Takes in the signed settings of a manifest. When they pass every check the app remembers their version and
     * keeps them, in place of the ones it held. When they don't, nothing changes: what the app held stays. Never
     * throws.
     *
     * @param Trust $trust
     *
     * @return SettingsResult
     */
    public static function acceptSettings(mixed $notice, array $trust, AppState $state, int $nowSeconds): array
    {
        $result = self::checkSettings($notice, $trust, $state, $nowSeconds);
        if ($result['ok']) {
            $version = $result['document']->get('version');
            $signed = Signatures::field($notice, 'signed');
            if (\is_int($version) && \is_string($signed)) {
                $state->versions[self::SETTINGS_NAME] = $version;
                $state->settings = ['signed' => $signed, 'signatures' => self::signatures(Signatures::field($notice, 'signatures')) ?? []];
            }
        }

        return $result;
    }

    private static function capped(mixed $value, int $most): int
    {
        return \is_int($value) && $value >= 1 ? min($value, $most) : 1;
    }

    /**
     * @return list<string>
     */
    private static function texts(mixed $value): array
    {
        return array_values(array_filter(\is_array($value) ? $value : [], 'is_string'));
    }

    /**
     * The settings in force after a manifest was taken in:
     * 1. signed settings the app holds that still pass every check: used whole, and nothing unsigned is;
     * 2. otherwise, when the app has held signed settings before: the built-in quiet words, the lowest limits, and
     *    the unsigned web domains only where they narrow the last signed ones;
     * 3. otherwise the unsigned settings, with the built-in quiet words always on and the limits capped.
     *
     * @param UnsignedSettings $unsigned
     * @param Trust            $trust
     *
     * @return SettingsInForce
     */
    public static function settingsInForce(array $unsigned, array $trust, AppState $state, int $nowSeconds): array
    {
        $held = null === $state->settings ? null : Documents::readSettingsDocument($state->settings['signed']);
        $settings = null !== $held && $held['ok'] ? $held['document']->get('settings') : null;
        $signedDomains = null;
        if ($settings instanceof JsonObject && \is_array($settings->get('web_domains'))) {
            $signedDomains = self::texts($settings->get('web_domains'));
        }
        if (null !== $state->settings && $settings instanceof JsonObject && self::checkSettings($state->settings, $trust, $state, $nowSeconds)['ok']) {
            $limits = $settings->get('limits');
            $quiet = $settings->get('quiet');
            if ($limits instanceof JsonObject && $quiet instanceof JsonObject) {
                return [
                    'source' => 'signed',
                    'limits' => [
                        'per_day' => self::capped($limits->get('per_day'), Documents::MAX_PER_DAY),
                        'per_week' => self::capped($limits->get('per_week'), Documents::MAX_PER_WEEK),
                        'overlays_per_session' => self::capped($limits->get('overlays_per_session'), Documents::MAX_OVERLAYS_PER_SESSION),
                    ],
                    'quiet_defaults' => false !== $quiet->get('defaults'),
                    'quiet_screens' => self::texts($quiet->get('screens')),
                    'quiet_words' => self::texts($quiet->get('words')),
                    'web_domains' => $signedDomains,
                ];
            }
        }
        if (isset($state->versions[self::SETTINGS_NAME])) {
            // The last signed list still narrows, though its other settings ended with it
            $given = $unsigned['web_domains'];
            if (null === $signedDomains) {
                $domains = $given;
            } elseif (null === $given) {
                $domains = $signedDomains;
            } else {
                $domains = array_values(array_filter($given, static fn(string $host): bool => \in_array($host, $signedDomains, true)));
            }

            return ['source' => 'floor', 'limits' => self::FLOOR_LIMITS, 'quiet_defaults' => true, 'quiet_screens' => $unsigned['quiet_screens'], 'quiet_words' => $unsigned['quiet_words'], 'web_domains' => $domains];
        }
        $limits = null === $unsigned['limits'] ? self::FLOOR_LIMITS : [
            'per_day' => self::capped($unsigned['limits']['per_day'], Documents::MAX_PER_DAY),
            'per_week' => self::capped($unsigned['limits']['per_week'], Documents::MAX_PER_WEEK),
            'overlays_per_session' => self::capped($unsigned['limits']['overlays_per_session'], Documents::MAX_OVERLAYS_PER_SESSION),
        ];

        return ['source' => 'unsigned', 'limits' => $limits, 'quiet_defaults' => true, 'quiet_screens' => $unsigned['quiet_screens'], 'quiet_words' => $unsigned['quiet_words'], 'web_domains' => $unsigned['web_domains']];
    }

    /** A limit a message carries for itself only ever narrows the organisation's: the lower of the two counts. */
    public static function messageLimit(mixed $own, int $organisation): int
    {
        return \is_int($own) && $own >= 1 ? min($own, $organisation) : $organisation;
    }

    /**
     * One manifest (`revocations`, `withdrawals`, `signed_settings`, `messages`): the revocations first, then the
     * withdrawals, then the signed settings, then every message, in order.
     *
     * @param Trust         $trust
     * @param VerifyOptions $options
     *
     * @return list<Result>
     */
    public static function verifyManifest(mixed $manifest, array $trust, AppState $state, int $nowSeconds, array $options = []): array
    {
        $revocations = Signatures::field($manifest, 'revocations');
        foreach (\is_array($revocations) ? $revocations : [] as $notice) {
            self::acceptRevocation($notice, $trust, $state);
        }
        $withdrawals = Signatures::field($manifest, 'withdrawals');
        foreach (\is_array($withdrawals) ? $withdrawals : [] as $notice) {
            self::acceptWithdrawal($notice, $trust, $state);
        }
        $settings = Signatures::field($manifest, 'signed_settings');
        if (null !== $settings) {
            self::acceptSettings($settings, $trust, $state, $nowSeconds);
        }
        $messages = Signatures::field($manifest, 'messages');
        $out = [];
        foreach (\is_array($messages) ? $messages : [] as $entry) {
            $out[] = self::verifyMessage($entry, $trust, $state, $nowSeconds, $options);
        }

        return $out;
    }

    /**
     * Whether an app may show a verified message at this moment: not before its start, by the app's own clock. A
     * paired test phone may be shown a Test message outside its window; a preview follows its window like any
     * other.
     *
     * @param Trust         $trust
     * @param VerifyOptions $options
     */
    public static function mayShowNow(JsonObject $document, array $trust, int $nowSeconds, array $options = []): bool
    {
        if ('test' === $trust['mode'] && true === ($options['paired'] ?? false) && false === $document->get('preview')) {
            return true;
        }
        $notBefore = $document->get('not_before');

        return !\is_int($notBefore) || $nowSeconds >= $notBefore;
    }

    // OPENING A DEEP LINK

    /**
     * What a phone opens for the `path` of a `deep_link` action or of its fallback, or null when it opens nothing
     * and goes on to the fallback: a page of the app (`kind` `page`, handed to the app's own path handler as
     * `path`), or a link on the app's own scheme (`kind` `app_link`). `$appSchemes` are the link schemes this app
     * itself registered.
     *
     * An app link in its web form (`https://host/page`) is opened as the page it names: the path and parameters of
     * the address. The host is compared with nothing and nothing is asked of it, so where the button leads is
     * exactly what was signed.
     *
     * @param list<string> $appSchemes
     *
     * @return array{kind: 'page', path: string}|array{kind: 'app_link', address: string}|null
     */
    public static function deepLinkTarget(mixed $path, array $appSchemes): ?array
    {
        if (!\is_string($path)) {
            return null;
        }
        if (str_starts_with($path, '/')) {
            return Address::readAppPath($path)['ok'] ? ['kind' => 'page', 'path' => $path] : null;
        }
        if (str_starts_with($path, 'https://')) {
            $link = Address::readHttpsAppLink($path);

            return $link['ok'] ? ['kind' => 'page', 'path' => $link['value']['path']] : null;
        }
        $scheme = Address::schemeOf($path);
        if (null === $scheme || \in_array($scheme, Data::UNSAFE_SCHEMES, true) || !\in_array($scheme, $appSchemes, true) || !Address::readAppLink($path)['ok']) {
            return null;
        }

        return ['kind' => 'app_link', 'address' => $path];
    }

    // VALUES FILLED IN ON THE PHONE

    /** @return array{name: string, ranges: list<array{0: int, 1: int}>, marks: list<array{0: int, 1: int}>}|null */
    private static function scriptOf(int $codePoint): ?array
    {
        foreach (Data::VALUE_SCRIPTS as $script) {
            if (Bytes::inRanges($codePoint, $script['ranges'])) {
                return $script;
            }
        }

        return null;
    }

    /**
     * What a letter of a value is read as when the value is searched for secret words: its Latin letter or letters
     * (`É` is `e`, Cyrillic `Р` is `p`, `ß` is `ss`), or `.` for a letter with no Latin reading. A phone takes this
     * from the `value_letters` table of data.json, which is made the same way.
     */
    public static function valueLetterBase(int $codePoint): string
    {
        $folded = Text::fold(Bytes::fromCodePoint($codePoint));
        $letters = '';
        $length = \strlen($folded);
        for ($i = 0; $i < $length; ++$i) {
            $byte = $folded[$i];
            if ($byte >= 'a' && $byte <= 'z') {
                $letters .= $byte;
            }
        }

        return '' === $letters ? '.' : $letters;
    }

    /** @return list<list<string>> */
    private static function valueSecrets(): array
    {
        return self::$valueSecrets ??= \array_map(static fn(string $item): array => explode(' ', $item), Text::valueSecretWords());
    }

    /**
     * What a name of several words may not hold: the request words of one word and the contact words.
     *
     * @return list<list<string>>
     */
    private static function valuePhraseWords(): array
    {
        return self::$valuePhraseWords ??= \array_map(static fn(string $item): array => [$item], [...Text::valueRequestWords(), ...Text::valueContactWords()]);
    }

    private static function sameOrPlural(string $unit, string $word): bool
    {
        return $unit === $word || $unit === "{$word}s" || $unit === "{$word}es";
    }

    private static function skeleton(string $char): string
    {
        $skeleton = Data::SKELETON;

        return isset($skeleton[$char]) ? (string) $skeleton[$char] : $char;
    }

    /**
     * True when the words of a value, as a phone reads them, hold one of `$words` (each a list of one or more words).
     *
     * @param list<string>       $units
     * @param list<list<string>> $words
     */
    private static function holdsWord(array $units, array $words): bool
    {
        $count = \count($units);
        foreach ($units as $i => $unit) {
            $pair = $i + 1 < $count ? $unit . $units[$i + 1] : null;
            // A run of single characters reads as one word: "P I N", "O.T.P"
            $run = '';
            if (1 === \strlen($unit) && (0 === $i || 1 !== \strlen($units[$i - 1]))) {
                for ($j = $i; $j < $count && 1 === \strlen($units[$j]); ++$j) {
                    $run .= $units[$j];
                }
            }
            foreach ($words as $secret) {
                if (1 === \count($secret)) {
                    $word = $secret[0];
                    if (self::sameOrPlural($unit, $word) || (null !== $pair && self::sameOrPlural($pair, $word)) || (\strlen($run) >= 2 && self::sameOrPlural($run, $word))) {
                        return true;
                    }
                } elseif ($i + \count($secret) <= $count) {
                    $all = true;
                    foreach ($secret as $index => $word) {
                        if (!self::sameOrPlural($units[$i + $index], $word)) {
                            $all = false;
                            break;
                        }
                    }
                    if ($all) {
                        return true;
                    }
                }
            }
        }

        return false;
    }

    /**
     * Ends the unit being read, if any.
     *
     * @param list<string> $units
     */
    private static function endUnit(array &$units, string &$unit, int &$capitals, string &$lastCase): void
    {
        if ('' !== $unit) {
            $units[] = $unit;
        }
        $unit = '';
        $capitals = 0;
        $lastCase = 'none';
    }

    /**
     * A name: letters of one script with their marks, spaces between words, and the punctuation its kind allows.
     *
     * @param array{max_characters: int, max_words: int, max_digits: int, year: bool, phrase: bool, punctuation: list<string>} $shape
     */
    private static function acceptName(string $value, array $shape): bool
    {
        if (!Bytes::isUtf8($value)) {
            return false;
        }
        $chars = Bytes::chars($value);
        $count = \count($chars);
        if ($count < 1 || $count > $shape['max_characters']) {
            return false;
        }
        $points = \array_map(Bytes::codePoint(...), $chars);
        $script = null;
        $letters = 0;
        $words = 1;
        $marks = 0;
        // The runs of digits, for the limit on digits and the one year
        $runs = [];
        $previous = 'start';
        // For the address shapes: one character per code point, marks left out
        $plain = '';
        // For the secret words: the value's words as a phone reads them. A word also ends where its case changes
        $units = [];
        $unit = '';
        // How many capital letters the unit ends with, and the case of its last letter (ASCII letters only)
        $capitals = 0;
        $lastCase = 'none';
        // The letters since the last character that wasn't a letter or a mark: how many, and what they are read as
        $run = 0;
        $runBase = '';
        $isLetterOrDigit = static fn(?int $point): bool => null !== $point && (($point >= 0x30 && $point <= 0x39) || null !== self::scriptOf($point));
        $innerSign = static fn(string $char): bool => \in_array($char, Data::INNER_SIGNS, true) && \in_array($char, $shape['punctuation'], true);
        for ($i = 0; $i < $count; ++$i) {
            $char = $chars[$i];
            $point = $points[$i];
            if (0x20 === $point) {
                if ('start' === $previous || 'space' === $previous) {
                    return false;
                }
                ++$words;
                $plain .= ' ';
                self::endUnit($units, $unit, $capitals, $lastCase);
                $previous = 'space';
            } elseif ($point >= 0x30 && $point <= 0x39) {
                if ('digit' === $previous) {
                    $runs[\count($runs) - 1] .= $char;
                } else {
                    $runs[] = $char;
                }
                $plain .= $char;
                $unit .= self::skeleton($char);
                $capitals = 0;
                $lastCase = 'none';
                $previous = 'digit';
            } elseif (\in_array($char, $shape['punctuation'], true)) {
                // A sign between two letters or digits is read as the letter it is drawn as: "P!N", "passw()rd"
                $end = $i;
                while ($end < $count && $innerSign($chars[$end])) {
                    ++$end;
                }
                if ($end > $i && ('letter' === $previous || 'mark' === $previous || 'digit' === $previous) && $isLetterOrDigit($points[$end] ?? null)) {
                    for ($j = $i; $j < $end; ++$j) {
                        $skeleton = Data::SKELETON;
                        $unit .= isset($skeleton[$chars[$j]]) ? (string) $skeleton[$chars[$j]] : '';
                        $plain .= $chars[$j];
                    }
                    $capitals = 0;
                    $lastCase = 'none';
                    $previous = 'punctuation';
                    $i = $end - 1;
                } else {
                    // A full stop ends an abbreviation or stands inside a number: after one letter ("J."), after a
                    // listed abbreviation ("Ltd."), or between two digits ("2.5")
                    if ('.' === $char) {
                        $next = $points[$i + 1] ?? null;
                        $decimal = 'digit' === $previous && null !== $next && $next >= 0x30 && $next <= 0x39;
                        $short = ('letter' === $previous || 'mark' === $previous) && (1 === $run || \in_array($runBase, Data::VALUE_ABBREVIATIONS, true));
                        if (!$decimal && !$short) {
                            return false;
                        }
                    }
                    $plain .= $char;
                    self::endUnit($units, $unit, $capitals, $lastCase);
                    $previous = 'punctuation';
                }
            } elseif (Bytes::inRanges($point, Data::VALUE_MARKS) || (null !== $script && Bytes::inRanges($point, $script['marks']))) {
                // A mark stands on a letter, and a letter carries only a few
                if ('letter' !== $previous && 'mark' !== $previous) {
                    return false;
                }
                ++$marks;
                if ($marks > Data::VALUE_MAX_MARKS) {
                    return false;
                }
                $previous = 'mark';
            } else {
                $own = self::scriptOf($point);
                // Every letter of a value is of one script: a look-alike from another script has no place in it
                if (null === $own || (null !== $script && $own['name'] !== $script['name'])) {
                    return false;
                }
                $script = $own;
                ++$letters;
                $marks = 0;
                $base = self::valueLetterBase($point);
                $letterCase = $point >= 0x41 && $point <= 0x5A ? 'upper' : ($point >= 0x61 && $point <= 0x7A ? 'lower' : 'none');
                if ('lower' === $lastCase && 'upper' === $letterCase) {
                    // A capital after a small letter starts a word: "EnterPIN" is "Enter", "PIN"
                    self::endUnit($units, $unit, $capitals, $lastCase);
                } elseif ('lower' === $letterCase && $capitals >= 2) {
                    // After a run of capitals, the last capital may end that word or start the next, so it stands
                    // alone: "PINcode" is "PI", "N", "code". Neighbours are also read together
                    $last = substr($unit, -1);
                    $unit = substr($unit, 0, -1);
                    self::endUnit($units, $unit, $capitals, $lastCase);
                    $units[] = $last;
                }
                $length = \strlen($base);
                for ($k = 0; $k < $length; ++$k) {
                    $unit .= self::skeleton($base[$k]);
                }
                $capitals = 'upper' === $letterCase ? $capitals + 1 : 0;
                $lastCase = $letterCase;
                $plain .= '.' === $base ? 'x' : $base[0];
                if ('letter' !== $previous && 'mark' !== $previous) {
                    $run = 0;
                    $runBase = '';
                }
                ++$run;
                $runBase .= $base;
                $previous = 'letter';
            }
        }
        self::endUnit($units, $unit, $capitals, $lastCase);
        if ('space' === $previous || $letters < 1 || $words > $shape['max_words']) {
            return false;
        }
        // Digits: a few, or one year and nothing else
        $digits = \strlen(implode('', $runs));
        $year = $shape['year'] && 1 === \count($runs) && 4 === $digits && (int) $runs[0] >= Data::VALUE_YEARS[0] && (int) $runs[0] <= Data::VALUE_YEARS[1];
        if ($digits > $shape['max_digits'] && !$year) {
            return false;
        }
        // How a web address is written: "www." in any case; a "." with two letters straight after it; or a "."
        // between a letter and two characters that read as letters ("help.c0m", "help.1o")
        if (str_contains($plain, 'www.') || 1 === preg_match('/\.[a-z]{2}/', $plain) || 1 === preg_match('/[a-z]\.[a-z013457]{2}/', $plain)) {
            return false;
        }
        if (self::holdsWord($units, self::valueSecrets())) {
            return false;
        }

        // A name of several words may not tell the reader to do something, or how to reach somebody
        return !($shape['phrase'] && self::holdsWord($units, self::valuePhraseWords()));
    }

    private static function currencyWord(string $word): bool
    {
        self::$currencyWords ??= array_fill_keys(Data::CURRENCY_WORDS, true);

        return isset(self::$currencyWords[Bytes::asciiLower($word)]);
    }

    /**
     * An amount: a number, with a currency before it, after it or both. The number has no leading zero, at most
     * nine digits before its decimal mark, thousands in threes when it is grouped, and at most two digits after the
     * mark. Letters appear only as a currency word. Seven or more digits are an amount only next to a currency or
     * with their thousands grouped by commas: a bare run of digits, or groups set apart by spaces or dots, is how a
     * phone number is written.
     */
    private static function acceptAmount(string $value): bool
    {
        if (!Bytes::isUtf8($value)) {
            return false;
        }
        $chars = Bytes::chars($value);
        $points = \array_map(Bytes::codePoint(...), $chars);
        $count = \count($points);
        if ($count < 1 || $count > 24) {
            return false;
        }
        self::$currencySigns ??= array_fill_keys(Data::CURRENCY_SIGNS, true);
        $signs = self::$currencySigns;
        $at = 0;
        $isLetter = static fn(?int $point): bool => null !== $point && (($point >= 0x41 && $point <= 0x5A) || ($point >= 0x61 && $point <= 0x7A));
        $isDigit = static fn(?int $point): bool => null !== $point && $point >= 0x30 && $point <= 0x39;
        $sign = static function () use (&$at, $chars, $signs): bool {
            if (isset($chars[$at]) && isset($signs[$chars[$at]])) {
                ++$at;

                return true;
            }

            return false;
        };
        $word = static function () use (&$at, $points, $chars, $isLetter): string {
            $end = $at;
            while ($isLetter($points[$end] ?? null)) {
                ++$end;
            }
            $text = implode('', \array_slice($chars, $at, $end - $at));
            $at = $end;

            return $text;
        };
        $space = static function () use (&$at, $points): bool {
            if (isset($points[$at]) && \in_array($points[$at], self::VALUE_SPACES, true)) {
                ++$at;

                return true;
            }

            return false;
        };
        // Before the number: a sign, a currency word, or a prefix letter straight before the digits ("N5,000")
        $currency = false;
        if ($sign()) {
            $space();
            $currency = true;
        } elseif ($isLetter($points[$at] ?? null)) {
            $text = $word();
            $spaced = $space();
            if (!(self::currencyWord($text) || (!$spaced && \in_array(Bytes::asciiLower($text), Data::CURRENCY_PREFIXES, true)))) {
                return false;
            }
            $currency = true;
        }
        // The number
        $digitsFrom = $at;
        while ($isDigit($points[$at] ?? null)) {
            ++$at;
        }
        $whole = $at - $digitsFrom;
        if ($whole < 1) {
            return false;
        }
        $first = $whole;
        if (0x30 === ($points[$digitsFrom] ?? null) && $first > 1) {
            return false;
        }
        $three = static fn(int $from): bool => $isDigit($points[$from] ?? null) && $isDigit($points[$from + 1] ?? null) && $isDigit($points[$from + 2] ?? null) && !$isDigit($points[$from + 3] ?? null);
        $separator = $points[$at] ?? null;
        $grouped = false;
        if ($first <= 3 && 0x30 !== ($points[$digitsFrom] ?? null) && null !== $separator && \in_array($separator, [0x2C, 0x2E, 0x20, 0xA0, 0x202F], true)) {
            while (($points[$at] ?? null) === $separator && $three($at + 1)) {
                $at += 4;
                $whole += 3;
                $grouped = true;
            }
        }
        if ($whole > 9) {
            return false;
        }
        // The decimal part: a mark that isn't the grouping separator, then one or two digits
        $mark = $points[$at] ?? null;
        if ((0x2E === $mark || 0x2C === $mark) && !($grouped && $mark === $separator) && $isDigit($points[$at + 1] ?? null)) {
            $decimals = $isDigit($points[$at + 2] ?? null) ? 2 : 1;
            if ($isDigit($points[$at + 1 + $decimals] ?? null)) {
                return false;
            }
            $at += 1 + $decimals;
        }
        // After the number: nothing, or a currency with at most one space before it
        $spaced = $space();
        if ($sign()) {
            $currency = true;
        } elseif ($isLetter($points[$at] ?? null)) {
            if (!self::currencyWord($word())) {
                return false;
            }
            $currency = true;
        } elseif ($spaced) {
            return false;
        }
        if ($at !== $count) {
            return false;
        }

        // A long number is an amount only when something says so: a currency next to it, or commas between its thousands
        return $whole < self::LONG_NUMBER_DIGITS || $currency || ($grouped && 0x2C === $separator);
    }

    /**
     * Whether an app may put a value it got from Clikgate at delivery into a signed text. Such values aren't signed,
     * so only narrow shapes are let through; for anything else the app uses the signed fallback text.
     * `goal_progress` is made by the app itself and is never accepted from outside. Everything here is decided by
     * the tables of data.json: nothing asks the platform about Unicode.
     */
    public static function acceptPlaceholderValue(string $name, mixed $value): bool
    {
        if (!\is_string($value)) {
            return false;
        }
        if ('reward_amount' === $name) {
            return self::acceptAmount($value);
        }
        if ('first_name_of_referrer' === $name || 'campaign_name' === $name || 'partner_display_name' === $name) {
            return self::acceptName($value, Data::VALUE_SHAPES[$name]);
        }

        return false;
    }
}
