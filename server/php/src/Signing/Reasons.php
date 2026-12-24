<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Why a request isn't signed. Each reason has a fixed code and one plain sentence for the person who pressed
 * Publish. The sentences are fixed: every Clikgate SDK writes the same words.
 *
 * A reason is `['code' => …, 'message' => …]` plus, when they apply, `document` (which of the request's
 * documents), `path` (a JSON pointer), `language`, `value` (the part refused) and `kind` (for contact details).
 *
 * @phpstan-type Reason array{code: string, message: string, document?: int, path?: string, language?: string, value?: string, kind?: string}
 * @phpstan-type Where array{document?: int, path?: string, language?: string}
 */
final class Reasons
{
    public const MAX_VALUE = 120;
    public const MAX_REASONS = 20;
    private const CONTACT_WORDS = [
        'phone_or_account_number' => 'a phone or account number',
        'ussd_code' => 'a dial code',
        'email_address' => 'an email address',
        'web_address' => 'a web address',
        'social_handle' => 'a social media name',
    ];

    public static function cut(string $value): string
    {
        $chars = Bytes::chars($value);

        return \count($chars) > self::MAX_VALUE ? implode('', \array_slice($chars, 0, self::MAX_VALUE)) . '…' : $value;
    }

    /** "English", "Yoruba", or the code itself for a language without a listed name. */
    public static function languageName(string $code): string
    {
        $names = Data::LANGUAGE_NAMES;

        return $names[Bytes::asciiLower($code)] ?? $names[Bytes::asciiLower(explode('-', $code)[0])] ?? $code;
    }

    /** @param Where $where */
    private static function textOf(array $where): string
    {
        return isset($where['language']) ? 'The ' . self::languageName($where['language']) . ' text' : 'The text';
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    private static function make(string $code, string $message, array $where = [], ?string $value = null, ?string $kind = null): array
    {
        $reason = ['code' => $code, 'message' => $message];
        if (isset($where['document'])) {
            $reason['document'] = $where['document'];
        }
        if (isset($where['path'])) {
            $reason['path'] = $where['path'];
        }
        if (isset($where['language'])) {
            $reason['language'] = $where['language'];
        }
        if (null !== $value) {
            $reason['value'] = self::cut($value);
        }
        if (null !== $kind) {
            $reason['kind'] = $kind;
        }

        return $reason;
    }

    /** @return Reason */
    public static function invalidRequest(): array
    {
        return self::make('invalid_request', "Clikgate sent a signing request the signing service can't read");
    }

    /** @return Reason */
    public static function unsupportedProtocol(): array
    {
        return self::make('unsupported_protocol', 'This request needs a newer version of the signing service');
    }

    /** @return Reason */
    public static function requestExpired(): array
    {
        return self::make('request_expired', 'This signing request is too old. Publish again');
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function organizationMismatch(array $where = []): array
    {
        return self::make('organization_mismatch', 'This request is for another organisation', $where);
    }

    /** @return Reason */
    public static function publisherNotAllowed(): array
    {
        return self::make('publisher_not_allowed', "Your signing rules don't let this account publish in-app messages");
    }

    /** @return Reason */
    public static function withdrawalNotProven(): array
    {
        return self::make('withdrawal_not_proven', 'Clikgate asked to take a message away without showing that your signing service signed it');
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function anyDomainNotAllowed(array $where): array
    {
        return self::make('domain_not_allowed', 'Your signing rules list the web domains a message may open. These settings would allow every domain', $where);
    }

    /** @return Reason */
    public static function rateLimited(): array
    {
        return self::make('rate_limited', 'Your signing service is receiving too many requests. Try again later');
    }

    /** @return Reason */
    public static function noKeyForMode(string $mode): array
    {
        return self::make('no_key_for_mode', "Your signing service has no {$mode} key", [], $mode);
    }

    /** @return Reason */
    public static function modeNotServed(string $mode): array
    {
        return self::make('mode_not_served', "This signing server doesn't take {$mode} requests: it is connected to Clikgate with a key for the other mode", [], $mode);
    }

    /** @return Reason */
    public static function signingKeyRevoked(): array
    {
        return self::make('signing_key_revoked', 'Your signing key was replaced. Ask your engineers to finish the key change on the signing server');
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function notCanonical(array $where): array
    {
        return self::make('not_canonical', "Clikgate sent a message the signing service can't read exactly", $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function unsupportedDocument(array $where): array
    {
        return self::make('unsupported_document', 'This message needs a newer version of the signing service', $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function invalidDocument(array $where): array
    {
        return self::make('invalid_document', "Clikgate sent a message with a part the signing service can't accept", $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function modeMismatch(array $where): array
    {
        return self::make('mode_mismatch', "A Test message and a Live message can't be signed as each other", $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function alreadyEnded(array $where): array
    {
        return self::make('already_ended', "This message's end date has already passed", $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function windowTooLong(array $where, int $days): array
    {
        return self::make('window_too_long', "Your signing service signs a message for at most {$days} days at a time. Clikgate asks again before they are over", $where, (string) $days);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function startTooFar(array $where, int $days): array
    {
        return self::make('start_too_far', "Your signing service signs a message at most {$days} days before it starts. Clikgate asks again nearer the time", $where, (string) $days);
    }

    /**
     * `$limit` is the limit's key in the signed settings: `per_day`, `per_week` or `overlays_per_session`.
     *
     * @param Where $where
     *
     * @return Reason
     */
    public static function limitTooHigh(array $where, string $limit, int $most): array
    {
        $words = ['per_day' => 'a day', 'per_week' => 'a week', 'overlays_per_session' => 'a session'][$limit] ?? $limit;

        return self::make('limit_too_high', "Your signing rules allow at most {$most} {$words}", $where, (string) $most);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function quietDefaultsRequired(array $where): array
    {
        return self::make('quiet_defaults_required', 'Your signing rules keep the built-in quiet screens on', $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function unsupportedSchemaVersion(array $where): array
    {
        return self::make('unsupported_schema_version', 'This message uses a newer layout than the signing service knows. Update the Clikgate SDK on your signing server', $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function assetNotListed(array $where, string $id): array
    {
        return self::make('asset_not_listed', 'An image in this message has no checksum to sign: ' . self::cut($id), $where, $id);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function invalidAsset(array $where, string $id): array
    {
        return self::make('invalid_asset', "An image's details can't be signed: " . self::cut($id), $where, $id);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function linkNotListed(array $where, string $id): array
    {
        return self::make('link_not_listed', 'A Clikgate link in this message has no destination to sign: ' . self::cut($id), $where, $id);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function invalidLink(array $where, string $id): array
    {
        return self::make('invalid_link', "A Clikgate link's destination can't be signed: " . self::cut($id), $where, $id);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function domainNotAllowed(array $where, string $host): array
    {
        return self::make('domain_not_allowed', 'Link not on your allowed domains: ' . self::cut($host), $where, $host);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function clikgateLinkRequired(array $where, string $host): array
    {
        return self::make('clikgate_link_required', 'Use a Clikgate link button for ' . self::cut($host) . ', so that where it leads is signed with the message', $where, $host);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function appLinkOnLinkDomain(array $where, string $host, string $page): array
    {
        return self::make('clikgate_link_required', self::cut($host) . " is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: " . self::cut($page), $where, $host);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function invalidWebAddress(array $where, string $address, string $problem): array
    {
        return self::make(
            'invalid_address',
            'not_https' === $problem ? 'Only https web addresses can be used: ' . self::cut($address) : "This web address can't be used: " . self::cut($address),
            $where,
            $address,
        );
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function invalidAppAddress(array $where, string $address): array
    {
        return self::make('invalid_address', "This app page can't be used: " . self::cut($address), $where, $address);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function webParameterNotAllowed(array $where, string $host, string $name): array
    {
        return self::make('parameter_not_allowed', 'The web address on ' . self::cut($host) . ' can\'t carry "' . self::cut($name) . '"', $where, $name);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function pathParameterNotAllowed(array $where, string $path, string $name): array
    {
        return self::make('parameter_not_allowed', 'The app page ' . self::cut($path) . ' can\'t carry "' . self::cut($name) . '"', $where, $name);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function customValueNotAllowed(array $where, string $key, string $name): array
    {
        return self::make('parameter_not_allowed', 'The custom action ' . self::cut($key) . ' can\'t carry "' . self::cut($name) . '"', $where, $name);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function pathNotAllowed(array $where, string $path): array
    {
        return self::make('path_not_allowed', 'App page not on your allowed paths: ' . self::cut($path), $where, $path);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function pathNumberNotAllowed(array $where, string $path): array
    {
        return self::make('path_not_allowed', "This app page carries a long number, which your signing rules don't allow: " . self::cut($path), $where, $path);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function schemeNotAllowed(array $where, string $scheme): array
    {
        return self::make('scheme_not_allowed', "Only your own app's links can be used: " . self::cut($scheme) . '://', $where, $scheme);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function customActionNotAllowed(array $where, string $key): array
    {
        return self::make('custom_action_not_allowed', 'Custom action not on your allowed list: ' . self::cut($key), $where, $key);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function unknownAction(array $where, string $type): array
    {
        return self::make('unknown_action', "This button has an action the signing service doesn't know: " . self::cut($type), $where, $type);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function invalidAction(array $where): array
    {
        return self::make('invalid_action', "This button's action isn't set up correctly", $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function addressOutsideAction(array $where, string $value): array
    {
        return self::make('address_outside_action', "An address was found outside a button's action: " . self::cut($value), $where, $value);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function textDirection(array $where): array
    {
        return self::make('text_direction', self::textOf($where) . ' has hidden marks that change the order it is read in', $where);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function secretRequest(array $where, string $words): array
    {
        return self::make('secret_request', self::textOf($where) . ' asks for a PIN, password or other secret: "' . self::cut($words) . '"', $where, $words);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function blockedWord(array $where, string $word): array
    {
        return self::make('blocked_word', self::textOf($where) . ' has a blocked word: "' . self::cut($word) . '"', $where, $word);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function contactDetails(array $where, string $kind, string $value): array
    {
        return self::make('contact_details', self::textOf($where) . ' has ' . self::CONTACT_WORDS[$kind] . ': ' . self::cut($value), $where, $value, $kind);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function placeholderNotAllowed(array $where, string $name): array
    {
        return self::make('placeholder_not_allowed', self::textOf($where) . ' uses {' . self::cut($name) . "}, which your signing rules don't allow", $where, $name);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function placeholderJoined(array $where, string $name): array
    {
        return self::make('placeholder_not_allowed', self::textOf($where) . ' has {' . self::cut($name) . '} written against the text next to it. Leave a space on both sides of it', $where, $name);
    }

    /**
     * The same reason for a text as a phone shows it when a placeholder has no value: with its fallback text in its place.
     *
     * @param Reason $reason
     *
     * @return Reason
     */
    public static function asShown(array $reason): array
    {
        $reason['message'] .= ' (with a fallback text filled in)';

        return $reason;
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function translationKeyNotAllowed(array $where, string $key): array
    {
        return self::make('translation_key_not_allowed', "This message shows one of your app's own texts, which your signing rules don't list: " . self::cut($key), $where, $key);
    }

    /**
     * @param Where $where
     *
     * @return Reason
     */
    public static function languageNotAllowed(array $where, string $code): array
    {
        return self::make('language_not_allowed', "Your signing rules don't cover this language: " . self::cut($code), $where, $code);
    }

    /** @return Reason */
    public static function refusedByApprover(): array
    {
        return self::make('refused_by_approver', "Refused by your organisation's approver");
    }

    /** @return Reason */
    public static function approvalTimedOut(): array
    {
        return self::make('approval_timed_out', 'Nobody in your organisation approved this message in time');
    }
}
