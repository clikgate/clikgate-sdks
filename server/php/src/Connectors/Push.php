<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Messages\Message;
use Clikgate\Messages\PushMessage;
use Clikgate\Messages\RichPush;
use Clikgate\Messages\RichPushData;
use Clikgate\Messages\SendOutcome;

/**
 * Push through Firebase Cloud Messaging and the Apple Push Notification service.
 *
 * @internal
 */
final class Push
{
    /** No new device is begun so long after the first, in milliseconds. */
    private const LAST_START_MS = 30_000;
    private const TOKEN_URL = 'https://oauth2.googleapis.com/token';
    private const TOKEN_MARGIN_MS = 300_000;
    private const APPLE_TOKEN_MS = 3_000_000;
    private const APPLE_SETUP = ['DeviceTokenNotForTopic', 'BadTopic', 'MissingTopic', 'TopicDisallowed'];

    /**
     * @param \Closure(string, PushMessage): Result $send one device
     */
    private static function connector(string $name, string $token, ?\Closure $onInvalidToken, Seams $seams, \Closure $send): Connector
    {
        return new Connector($name, 'push', static function (#[\SensitiveParameter] Message $message) use ($token, $onInvalidToken, $seams, $send): Result {
            $devices = $message instanceof PushMessage ? Contact::deviceTokens($message->contact, $token) : null;
            if (!$message instanceof PushMessage || null === $devices) {
                return Result::of(SendOutcome::failed('not_configured'), 'contact_missing');
            }
            if ([] === $devices) {
                return Result::of(SendOutcome::skipped('no_contact'), 'contact_unusable');
            }
            $from = $seams->now();
            $results = [];
            foreach ($devices as $device) {
                if ([] !== $results && $seams->now() - $from >= self::LAST_START_MS) {
                    break;
                }
                $sent = $send($device, $message);
                $results[] = $sent;
                if ($sent->last) {
                    break;
                }
                if ($sent->gone && null !== $onInvalidToken) {
                    try {
                        $onInvalidToken(new InvalidToken($device, $message->customerId, $message->push->appId));
                    } catch (\Throwable) {
                        // The application's own: it changes nothing about the message
                    }
                }
            }

            return self::together($results);
        });
    }

    /**
     * One outcome for all the devices of a person: a device that has the message never gets it again.
     *
     * @param non-empty-list<Result> $results
     */
    private static function together(array $results): Result
    {
        $best = $results[\count($results) - 1];
        $rank = 5;
        foreach ($results as $item) {
            $here = match (true) {
                $item->gone => 4,
                'accepted' === $item->outcome->status => 0,
                'failed' === $item->outcome->status && 'internal' === $item->outcome->code => 1,
                'retry' === $item->outcome->status => 2,
                default => 3,
            };
            if ($here < $rank && 4 !== $here) {
                [$best, $rank] = [$item, $here];
            }
        }

        return $best;
    }

    private static function gone(int $status, mixed $code): Result
    {
        return Result::of(SendOutcome::skipped('no_contact'), $status, $code, true);
    }

    private static function seconds(string $time): int
    {
        return (int) strtotime($time);
    }

    /** @param array<array-key, mixed> $given */
    public static function fcm(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('fcm', $given);
        $account = $options->raw('serviceAccount');
        $onInvalidToken = $options->fn('onInvalidToken');
        $timeout = $options->timeout();
        $options->done();
        if (\is_string($account)) {
            $account = json_decode($account, true);
        }
        $project = Answer::step($account, 'project_id');
        $email = Answer::step($account, 'client_email');
        $key = Jwt::privateKey(Answer::step($account, 'private_key'), true);
        if (null === $key || !\is_string($project) || 1 !== preg_match('/\A[A-Za-z0-9.:-]{1,100}\z/', $project) || !\is_string($email) || '' === $email) {
            $options->refuse('serviceAccount', 'serviceAccount must be the JSON file of a service account, with its project_id, client_email and private_key.');
        }
        $url = "https://fcm.googleapis.com/v1/projects/{$project}/messages:send";

        /** @var array{token: string, until: int}|null $access */
        $access = null;
        // The access token, or why there is none
        $signIn = static function () use (&$access, $seams, $email, $key, $timeout): string|Result {
            if (null !== $access && $seams->now() < $access['until']) {
                return $access['token'];
            }
            $access = null;
            $iat = intdiv($seams->now(), 1000);
            $assertion = Jwt::sign(['alg' => 'RS256', 'typ' => 'JWT'], ['iss' => $email, 'scope' => 'https://www.googleapis.com/auth/firebase.messaging', 'aud' => self::TOKEN_URL, 'iat' => $iat, 'exp' => $iat + 3600], $key);
            $body = http_build_query(['grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'assertion' => $assertion], '', '&');
            try {
                $answer = ($seams->exchange)(new Ask(self::TOKEN_URL, ['content-type' => 'application/x-www-form-urlencoded'], $body, $timeout));
            } catch (NoAnswer $e) {
                // Nothing was sent: this call only asks for a token
                return Result::of(SendOutcome::retry('provider_unavailable'), "token {$e->kind}");
            }
            $status = $answer->status;
            if (429 === $status) {
                return Result::of(SendOutcome::retry('rate_limited', $answer->retryAfter()), "token {$status}");
            }
            if ($status >= 300 && $status < 500 && 408 !== $status) {
                return Result::of(SendOutcome::failed('not_configured'), "token {$status}", $answer->at('error'));
            }
            if (200 !== $status) {
                return Result::of(SendOutcome::retry('provider_unavailable'), "token {$status}");
            }
            $token = $answer->at('access_token');
            $seconds = $answer->at('expires_in');
            if (!\is_string($token) || 1 !== preg_match('/\A[!-~]+\z/', $token)) {
                return Result::of(SendOutcome::retry('provider_unavailable'), 'token unreadable');
            }
            $access = ['token' => $token, 'until' => $seams->now() + (\is_int($seconds) || \is_float($seconds) ? (int) ($seconds * 1000) : 0) - self::TOKEN_MARGIN_MS];

            return $token;
        };

        $read = static function (Answer $answer, string $used) use (&$access): Result {
            $status = $answer->status;
            if ($answer->isTaken()) {
                return Seams::byStatus($answer);
            }
            $code = null;
            $details = $answer->at('error', 'details');
            foreach (\is_array($details) ? $details : [] as $item) {
                $found = Answer::step($item, 'errorCode');
                $code ??= \is_string($found) ? $found : null;
            }
            $code ??= $answer->at('error', 'status');
            if (401 === $status && $used === ($access['token'] ?? null)) {
                $access = null;
            }

            return match (true) {
                'UNREGISTERED' === $code => self::gone($status, $code),
                429 === $status, 'QUOTA_EXCEEDED' === $code => Result::of(SendOutcome::retry('rate_limited', $answer->retryAfter() ?? 60), $status, $code),
                503 === $status, 'UNAVAILABLE' === $code => Result::of(SendOutcome::retry('provider_unavailable', $answer->retryAfter()), $status, $code),
                default => Seams::byStatus($answer, $code),
            };
        };

        return self::connector('fcm', '/\A[!-~]{1,4096}\z/', $onInvalidToken, $seams, static function (string $device, PushMessage $message) use ($signIn, $seams, $url, $timeout, $read): Result {
            // Before every device: a refused token was dropped
            $bearer = $signIn();
            if ($bearer instanceof Result) {
                return $bearer->last();
            }
            $push = $message->push;
            $image = '' === $push->imageUrl ? null : $push->imageUrl;
            $rich = RichPush::data($message);
            $expires = null === $rich ? self::seconds($message->expiresAt) : self::richEnd($message, $rich);
            $ttl = min(2_419_200, max(0, (int) floor($expires - $seams->now() / 1000)));
            $apns = [
                'headers' => ['apns-priority' => '10', 'apns-expiration' => (string) $expires, 'apns-collapse-id' => $message->id],
                'payload' => ['aps' => ['sound' => 'default'] + (null === $image ? [] : ['mutable-content' => 1])],
            ] + (null === $image ? [] : ['fcm_options' => ['image' => $image]]);
            $body = null !== $rich ? Seams::json(['message' => self::fcmRich($device, $message, $rich, $expires, $ttl)]) : Seams::json(['message' => [
                'token' => $device,
                'notification' => ['title' => $push->title, 'body' => $push->body] + (null === $image ? [] : ['image' => $image]),
                'data' => ['clikgate_message_id' => $message->id] + (null === $push->deepLink || '' === $push->deepLink ? [] : ['deep_link' => $push->deepLink]),
                'android' => ['priority' => 'high', 'ttl' => "{$ttl}s", 'notification' => ['tag' => $message->id]],
                'apns' => $apns,
            ]]);

            return $seams->call(new Ask($url, ['content-type' => 'application/json', 'authorization' => "Bearer {$bearer}"], $body, $timeout), static fn(Answer $answer): Result => $read($answer, $bearer));
        });
    }

    /** When a rich push is too late, in Unix seconds: the earlier of the message's end and the design's. */
    private static function richEnd(PushMessage $message, RichPushData $rich): int
    {
        $expires = self::seconds($message->expiresAt);

        return null === $rich->expiresAt || 0 === $rich->expiresAt ? $expires : min($expires, $rich->expiresAt);
    }

    /**
     * A rich push through FCM: a data message on Android when every Android device can draw it, else the plain alert
     * there; on an iPhone always the alert with the add-on's keys.
     *
     * @return array<string, mixed>
     */
    private static function fcmRich(string $device, #[\SensitiveParameter] PushMessage $message, #[\SensitiveParameter] RichPushData $rich, int $expires, int $ttl): array
    {
        $push = $message->push;
        $image = '' === $push->imageUrl ? null : $push->imageUrl;
        $data = ['clikgate_message_id' => $message->id] + (null === $push->deepLink || '' === $push->deepLink ? [] : ['deep_link' => $push->deepLink]);
        $aps = ['sound' => 'default'] + $rich->apns['aps'];
        $body = ['token' => $device];
        if ($rich->dataOnly) {
            $body['data'] = $data + $rich->data;
            $body['android'] = ['priority' => 'high', 'ttl' => "{$ttl}s"];
            $aps = ['alert' => ['title' => $push->title, 'body' => $push->body]] + $aps;
        } else {
            $body['notification'] = ['title' => $push->title, 'body' => $push->body] + (null === $image ? [] : ['image' => $image]);
            $body['data'] = $data;
            $body['android'] = ['priority' => 'high', 'ttl' => "{$ttl}s", 'notification' => ['tag' => $message->id]];
        }
        $body['apns'] = [
            'headers' => ['apns-push-type' => 'alert', 'apns-priority' => '10', 'apns-expiration' => (string) $expires, 'apns-collapse-id' => $rich->collapseId],
            'payload' => ['aps' => $aps, 'cg' => $rich->apns['cg']],
        ];

        return $body;
    }

    /**
     * @param array<array-key, mixed> $given
     * @param Seams                   $seams its `exchange` speaks HTTP/2
     */
    public static function apns(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('apns', $given);
        $keyId = $options->text('keyId', '/\A[A-Za-z0-9]{1,20}\z/');
        $teamId = $options->text('teamId', '/\A[A-Za-z0-9]{1,20}\z/');
        $p8 = $options->raw('p8');
        $topic = $options->text('topic', '/\A[A-Za-z0-9.-]{1,255}\z/');
        $host = 'sandbox' === $options->oneOf('environment', ['production', 'sandbox']) ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
        $onInvalidToken = $options->fn('onInvalidToken');
        $timeout = $options->timeout();
        $options->done();
        $key = Jwt::privateKey($p8, false) ?? $options->refuse('p8', 'p8 must be the text of the key file from Apple (AuthKey_….p8).');

        /** @var array{token: string, madeAt: int}|null $kept */
        $kept = null;
        $bearer = static function () use (&$kept, $seams, $keyId, $teamId, $key): string {
            if (null === $kept || $seams->now() - $kept['madeAt'] >= self::APPLE_TOKEN_MS) {
                $kept = ['token' => Jwt::sign(['alg' => 'ES256', 'kid' => $keyId], ['iss' => $teamId, 'iat' => intdiv($seams->now(), 1000)], $key), 'madeAt' => $seams->now()];
            }

            return $kept['token'];
        };

        $read = static function (Answer $answer): Result {
            $status = $answer->status;
            if (200 === $status) {
                return Seams::byStatus($answer);
            }
            $reason = $answer->at('reason');

            return match (true) {
                410 === $status => self::gone($status, $reason),
                429 === $status => Result::of(SendOutcome::retry('rate_limited', 'TooManyProviderTokenUpdates' === $reason ? 1200 : $answer->retryAfter()), $status, $reason),
                $status >= 500 => Result::of(SendOutcome::retry('provider_unavailable', 900), $status, $reason),
                \in_array($reason, self::APPLE_SETUP, true) => Result::of(SendOutcome::failed('not_configured'), $status, $reason),
                default => Seams::byStatus($answer, $reason),
            };
        };

        return self::connector('apns', '/\A(?:[0-9A-Fa-f]{2}){1,100}\z/', $onInvalidToken, $seams, static function (string $device, PushMessage $message) use (&$kept, $bearer, $read, $seams, $host, $topic, $timeout): Result {
            $push = $message->push;
            $rich = RichPush::data($message);
            // A rich push: the add-on's keys, the group as the collapse ID, no image
            $image = '' === $push->imageUrl || null !== $rich ? null : $push->imageUrl;
            $aps = ['alert' => ['title' => $push->title, 'body' => $push->body], 'sound' => 'default'] + (null === $image ? [] : ['mutable-content' => 1]) + (null === $rich ? [] : $rich->apns['aps']);
            $body = Seams::json(
                ['aps' => $aps] + (null === $rich ? [] : ['cg' => $rich->apns['cg']]) + ['clikgate_message_id' => $message->id]
                + (null === $push->deepLink || '' === $push->deepLink ? [] : ['deep_link' => $push->deepLink])
                + (null === $image ? [] : ['image_url' => $image]),
            );
            $expires = null === $rich ? self::seconds($message->expiresAt) : self::richEnd($message, $rich);
            $collapse = null === $rich ? $message->id : $rich->collapseId;
            $ask = static fn(): Ask => new Ask("https://{$host}/3/device/{$device}", [
                'authorization' => 'bearer ' . $bearer(),
                'apns-push-type' => 'alert',
                'apns-topic' => $topic,
                'apns-priority' => '10',
                'apns-expiration' => (string) $expires,
                'apns-collapse-id' => $collapse,
                'apns-id' => Jwt::uuidOf("{$message->id}\n{$device}"),
            ], $body, $timeout);
            $sent = $seams->call($ask(), $read);
            if (!str_ends_with($sent->note, ' ExpiredProviderToken')) {
                return $sent;
            }
            // Apple didn't look at the message, only at the token's age: the one answer after which the same call is made again
            $kept = null;

            return $seams->call($ask(), $read);
        });
    }
}
