<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Connectors\Connector;
use Clikgate\Connectors\CurlExchange;
use Clikgate\Connectors\Email;
use Clikgate\Connectors\Push;
use Clikgate\Connectors\Seams;
use Clikgate\Connectors\Sms;
use Clikgate\Connectors\Smtp;
use Clikgate\Exception\ConfigurationException;

/**
 * Ready-made send functions for `$clikgate->messages->onSend()`: your server sends through your own account at a
 * provider. Clikgate never gets the credentials, the recipient or what the provider said. `onContact()` finds the address,
 * number or device tokens. `fcm` and `apns` are for push from your own server, when you don't want Clikgate to hold your push
 * keys. Wrong options throw {@see ConfigurationException} when the connector is made.
 *
 * ```php
 * $clikgate->messages
 *     ->onContact(fn(ContactRequest $request) => 'email' === $request->channel ? $user->email : $user->phone)
 *     ->onSend('email', Connectors::sendgrid(['apiKey' => getenv('SENDGRID_API_KEY'), 'fromEmail' => 'hello@shop.example', 'fromName' => 'Shop']))
 *     ->onSend('sms', Connectors::termii(['apiKey' => getenv('TERMII_API_KEY'), 'sender' => 'Shop', 'baseUrl' => getenv('TERMII_BASE_URL')]));
 * ```
 *
 * Every connector takes `timeout`: the longest one call may take, in seconds (10, at most 15). They need ext-curl (`smtp`
 * doesn't), the push connectors ext-openssl too.
 */
final class Connectors
{
    private const NAMES = ['fcm', 'apns', 'sendgrid', 'brevo', 'ses', 'smtp', 'termii', 'infobip', 'africasTalking', 'twilio'];

    private function __construct() {}

    /**
     * Push through Firebase Cloud Messaging (Android, and iOS apps that use Firebase). `serviceAccount` is the service
     * account's JSON file from the Google Cloud console: its text, or read into an array. `onInvalidToken` is called with an
     * {@see Connectors\InvalidToken} when a device token is gone for good: delete it.
     *
     * ```php
     * $clikgate->messages->onSend('push', Connectors::fcm(['serviceAccount' => getenv('FIREBASE_SERVICE_ACCOUNT'), 'onInvalidToken' => fn(InvalidToken $gone) => $tokens->delete($gone->token)]));
     * ```
     *
     * @param array{serviceAccount?: string|array<array-key, mixed>|null, onInvalidToken?: callable|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function fcm(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('fcm', $options);
    }

    /**
     * Push straight to Apple's service. `p8` is the text of the key file (`AuthKey_….p8`), `topic` your app's bundle ID and
     * `environment` `production` (the default) or `sandbox`, for apps run from Xcode. Needs a curl with HTTP/2.
     *
     * Use it in the worker: Apple refuses a server that signs in anew for each message, which a route under PHP-FPM does.
     *
     * ```php
     * $clikgate->messages->onSend('push', Connectors::apns(['keyId' => 'ABC123DEFG', 'teamId' => 'TEAM123456', 'p8' => getenv('APNS_P8'), 'topic' => 'com.shop.app']));
     * ```
     *
     * @param array{keyId?: string|null, teamId?: string|null, p8?: string|null, topic?: string|null, environment?: string|null, onInvalidToken?: callable|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function apns(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('apns', $options);
    }

    /**
     * Email through SendGrid. `apiKey` needs "Mail Send"; `region` is `eu` for an account in SendGrid's EU region. A
     * provider template of your team's is a dynamic template (`d-…`).
     *
     * @param array{apiKey?: string|null, fromEmail?: string|null, fromName?: string|null, replyTo?: string|null, region?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function sendgrid(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('sendgrid', $options);
    }

    /**
     * Email through Brevo. `apiKey` is an API key, not an SMTP key. A provider template of your team's is the template's
     * number.
     *
     * @param array{apiKey?: string|null, fromEmail?: string|null, fromName?: string|null, replyTo?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function brevo(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('brevo', $options);
    }

    /**
     * Email through Amazon SES. `credentials` (`accessKeyId`, `secretAccessKey`, `sessionToken`) belong to a user or role that
     * may call `ses:SendEmail`; a function is asked for them for each email; without them, those of the place the process
     * runs in are used. A provider template of your team's is the template's name.
     *
     * @param array{region?: string|null, fromEmail?: string|null, fromName?: string|null, replyTo?: string|null, credentials?: array{accessKeyId: string, secretAccessKey: string, sessionToken?: string|null}|callable|null, configurationSet?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function ses(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('ses', $options);
    }

    /**
     * Email through any mail server. `security` is `starttls` (the default, port 587), `tls` (port 465), or `none` (port 25)
     * for a server on this machine or in your own network. The server's certificate is always checked.
     *
     * ```php
     * $clikgate->messages->onSend('email', Connectors::smtp(['host' => 'mail.shop.example', 'username' => 'hello', 'password' => getenv('SMTP_PASSWORD'), 'fromEmail' => 'hello@shop.example']));
     * ```
     *
     * @param array{host?: string|null, port?: int|null, security?: string|null, username?: string|null, password?: string|null, fromEmail?: string|null, fromName?: string|null, replyTo?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function smtp(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('smtp', $options);
    }

    /**
     * SMS through Termii. `sender` is your approved sender ID, `baseUrl` your account's own address from the Termii
     * dashboard. `channel` `dnd` also reaches numbers on the do-not-disturb list (Termii turns it on for you).
     *
     * @param array{apiKey?: string|null, sender?: string|null, baseUrl?: string|null, channel?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function termii(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('termii', $options);
    }

    /**
     * SMS through Infobip. `baseUrl` is your account's own address: `xxxxx.api.infobip.com`.
     *
     * @param array{apiKey?: string|null, sender?: string|null, baseUrl?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function infobip(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('infobip', $options);
    }

    /**
     * SMS through Africa's Talking. The `username` `sandbox` sends to the simulator. Without a `sender` (your sender ID or
     * short code), Africa's Talking picks its own.
     *
     * @param array{apiKey?: string|null, username?: string|null, sender?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function africasTalking(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('africasTalking', $options);
    }

    /**
     * SMS through Twilio. Give `authToken`, or `apiKey` and `apiKeySecret`; and `sender` or `messagingServiceSid`. A person
     * who answered STOP is recorded as opted out.
     *
     * @param array{accountSid?: string|null, authToken?: string|null, apiKey?: string|null, apiKeySecret?: string|null, sender?: string|null, messagingServiceSid?: string|null, timeout?: int|float|null}|array<array-key, mixed> $options
     */
    public static function twilio(#[\SensitiveParameter] array $options): Connector
    {
        return self::make('twilio', $options);
    }

    /**
     * @internal A connector by its name, for a configuration; `$seams` is for tests.
     *
     * @param array<array-key, mixed> $options
     */
    public static function make(string $name, #[\SensitiveParameter] array $options, ?Seams $seams = null): Connector
    {
        if (!\in_array($name, self::NAMES, true)) {
            throw new ConfigurationException('There is no connector of that name. Known: ' . implode(', ', self::NAMES) . '.', 'invalid_option', param: 'connector');
        }
        $now = null === $seams ? static fn(): int => (int) (microtime(true) * 1000) : $seams->now;
        if ('smtp' === $name) {
            return Smtp::smtp($options, $now);
        }
        $seams ??= new Seams(self::exchange('apns' === $name, $now), $now);

        return match ($name) {
            'fcm' => Push::fcm($options, $seams),
            'apns' => Push::apns($options, $seams),
            'sendgrid' => Email::sendgrid($options, $seams),
            'brevo' => Email::brevo($options, $seams),
            'ses' => Email::ses($options, $seams),
            'termii' => Sms::termii($options, $seams),
            'infobip' => Sms::infobip($options, $seams),
            'africasTalking' => Sms::africasTalking($options, $seams),
            'twilio' => Sms::twilio($options, $seams),
        };
    }

    /**
     * @param \Closure(): int $now
     *
     * @return \Closure(Connectors\Ask): Connectors\Answer
     */
    private static function exchange(bool $http2, \Closure $now): \Closure
    {
        if (!\extension_loaded('curl')) {
            throw new ConfigurationException('This connector needs the PHP extension curl (ext-curl): enable it in php.ini', 'missing_extension');
        }
        $features = $http2 ? (curl_version() ?: [])['features'] ?? 0 : 0;
        if ($http2 && (!\is_int($features) || 0 === ($features & \CURL_VERSION_HTTP2))) {
            throw new ConfigurationException("Apple's push service speaks HTTP/2 only, and this server's curl doesn't: update libcurl", 'missing_extension');
        }

        return (new CurlExchange($http2, $now))->send(...);
    }
}
