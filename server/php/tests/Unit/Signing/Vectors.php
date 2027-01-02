<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Decimal;
use Clikgate\Signing\JsonObject;
use Clikgate\Signing\Keys;
use Clikgate\Signing\PublicKey;
use Clikgate\Signing\Rules;
use Clikgate\Signing\SecretKey;
use Clikgate\Signing\SigningKey;

/** The shared signing vectors and the vector keys. */
final class Vectors
{
    /** @var array<string, \stdClass> */
    private static array $files = [];
    /** @var array<string, array{secret: SecretKey, signingKey: SigningKey, publicKey: PublicKey, secretText: string}>|null */
    private static ?array $keys = null;

    public static function dir(): string
    {
        // CLIKGATE_SIGNING_VECTORS points at another copy of the vector files, such as an export of one commit
        $other = getenv('CLIKGATE_SIGNING_VECTORS');

        return \is_string($other) && '' !== $other ? $other : \dirname(__DIR__, 4) . '/conformance/vectors/signing';
    }

    /** A vector file, objects as stdClass. */
    public static function file(string $name): \stdClass
    {
        if (!isset(self::$files[$name])) {
            $value = json_decode((string) file_get_contents(self::dir() . '/' . $name), false, 512, \JSON_THROW_ON_ERROR);
            \assert($value instanceof \stdClass);
            self::$files[$name] = $value;
        }

        return self::$files[$name];
    }

    /** @return array{secret: SecretKey, signingKey: SigningKey, publicKey: PublicKey, secretText: string} */
    public static function key(string $name): array
    {
        if (null === self::$keys) {
            self::$keys = [];
            foreach (self::file('keys.json')->keys as $item) {
                $secret = Keys::makeSecretKey($item->role, $item->algorithm, (string) hex2bin($item->secret_hex));
                $signing = Keys::localSigningKey($secret);
                self::$keys[$item->name] = ['secret' => $secret, 'signingKey' => $signing, 'publicKey' => $signing->publicKey(), 'secretText' => implode('', $item->secret_parts)];
            }
        }

        return self::$keys[$name] ?? throw new \RuntimeException("no vector key {$name}");
    }

    /** {"$decimal": "1.5"} back to the number it stands for; objects as JsonObject. */
    public static function decode(mixed $value): mixed
    {
        if (\is_array($value)) {
            return \array_map(self::decode(...), $value);
        }
        if ($value instanceof \stdClass) {
            $vars = get_object_vars($value);
            if (1 === \count($vars) && isset($vars['$decimal']) && \is_string($vars['$decimal'])) {
                return new Decimal($vars['$decimal']);
            }
            $out = new JsonObject();
            foreach ($vars as $key => $item) {
                $out->set((string) $key, self::decode($item));
            }

            return $out;
        }

        return $value;
    }

    /** Plain, comparable data: objects as key-sorted arrays, decimals as numbers' text. */
    public static function plain(mixed $value): mixed
    {
        if ($value instanceof JsonObject) {
            $value = $value->toArray();
        } elseif ($value instanceof \stdClass) {
            $value = get_object_vars($value);
        } elseif ($value instanceof Decimal) {
            return 'decimal:' . $value->text;
        }
        if (\is_array($value)) {
            if (array_is_list($value)) {
                return \array_map(self::plain(...), $value);
            }
            $out = [];
            foreach ($value as $key => $item) {
                $out[(string) $key] = self::plain($item);
            }
            ksort($out, \SORT_STRING);

            return $out;
        }
        if (\is_float($value) && floor($value) === $value && abs($value) < 9.0e15) {
            return (int) $value;
        }

        return $value;
    }

    /** @return array<string, mixed> */
    public static function settingsSummary(Rules $rules): array
    {
        $domain = static fn(array $item): string => ($item['subdomains'] ? '*.' : '') . $item['host'];

        return [
            'mode' => $rules->mode,
            'organization' => $rules->organization,
            'web' => ['domains' => \array_map($domain, $rules->domains), 'link_domains' => \array_map($domain, $rules->linkDomains), 'parameters' => $rules->webParameters],
            'app' => ['schemes' => $rules->schemes, 'paths' => $rules->paths, 'other_paths' => $rules->otherPaths],
            'custom_actions' => $rules->customActions,
            'placeholders' => $rules->placeholders,
            'translation_keys' => $rules->translationKeys,
            'languages' => $rules->languages,
            'publishers' => ['email_domains' => $rules->emailDomains, 'roles' => $rules->roles],
            'approval' => [
                'test_messages' => $rules->approvalTestMessages,
                'live_previews' => $rules->approvalLivePreviews,
                'timeout_hours' => $rules->approvalTimeoutHours,
                'webhook' => null === $rules->webhook ? null : ['url' => $rules->webhook['url'], 'secret_env' => $rules->webhook['secretEnv']],
                'links' => null === $rules->links ? null : [
                    'base_url' => $rules->links['baseUrl'],
                    'slack_webhook_env' => $rules->links['slackWebhookEnv'],
                    'notify_webhook' => $rules->links['notifyWebhook'],
                    'notify_secret_env' => $rules->links['notifySecretEnv'],
                    'image_hosts' => \array_map($domain, $rules->links['imageHosts']),
                    'max_per_hour' => $rules->links['maxPerHour'],
                ],
            ],
            'limits' => ['requests_per_hour' => $rules->requestsPerHour, 'max_days' => $rules->maxDays, 'max_start_days' => $rules->maxStartDays],
            'keys' => $rules->keys,
            'public_keys' => \array_map(static fn(PublicKey $key): string => $key->text, $rules->publicKeys),
        ];
    }
}
