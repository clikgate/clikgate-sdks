<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Connectors;

use Clikgate\Messages\EmailContent;
use Clikgate\Messages\EmailMessage;
use Clikgate\Messages\Message;
use Clikgate\Messages\Note;
use Clikgate\Messages\PushContent;
use Clikgate\Messages\PushMessage;
use Clikgate\Messages\RichPush;
use Clikgate\Messages\SendOutcome;
use Clikgate\Messages\SmsContent;
use Clikgate\Messages\SmsMessage;
use PHPUnit\Framework\Assert;

/** conformance/vectors/message-connector-cases.json, as this SDK takes and gives it. Every key is made here. */
final class Cases
{
    private static string $rsa = '';
    private static string $p256 = '';

    public static function conformance(): string
    {
        return \dirname(__DIR__, 4) . '/conformance';
    }

    /** @return array<string, mixed> */
    public static function file(): array
    {
        $file = json_decode((string) file_get_contents(self::conformance() . '/vectors/message-connector-cases.json'), true, 64, \JSON_THROW_ON_ERROR);

        return self::map($file);
    }

    /** @return list<array<string, mixed>> */
    public static function items(string $name): array
    {
        $items = self::file()[$name] ?? null;
        Assert::assertIsArray($items);

        return \array_map(self::map(...), array_values($items));
    }

    public static function now(): int
    {
        $now = self::file()['now_ms'] ?? null;
        Assert::assertIsInt($now);

        return $now;
    }

    /** @return array<string, mixed> */
    public static function map(mixed $value): array
    {
        Assert::assertIsArray($value);
        $out = [];
        foreach ($value as $name => $item) {
            $out[(string) $name] = $item;
        }

        return $out;
    }

    public static function text(mixed $value): string
    {
        Assert::assertIsString($value);

        return $value;
    }

    public static function key(string $kind): string
    {
        if ('' === self::$rsa) {
            foreach ([['private_key_type' => \OPENSSL_KEYTYPE_RSA, 'private_key_bits' => 2048], ['private_key_type' => \OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']] as $i => $how) {
                $key = openssl_pkey_new($how);
                Assert::assertNotFalse($key);
                openssl_pkey_export($key, $pem);
                0 === $i ? self::$rsa = self::text($pem) : self::$p256 = self::text($pem);
            }
        }

        return 'rsa' === $kind ? self::$rsa : self::$p256;
    }

    public static function camel(string $name): string
    {
        return (string) preg_replace_callback('/_([a-z])/', static fn(array $m): string => strtoupper($m[1]), $name);
    }

    public static function snake(string $name): string
    {
        return strtolower((string) preg_replace('/[A-Z]/', '_$0', $name));
    }

    private static function prepared(mixed $value): mixed
    {
        if (!\is_array($value)) {
            return $value;
        }
        if (isset($value['$key'])) {
            return self::key(self::text($value['$key']));
        }
        if (isset($value['json_text'])) {
            return json_encode(self::prepared($value['json_text']), \JSON_THROW_ON_ERROR);
        }

        return \array_map(self::prepared(...), $value);
    }

    /** @return array<string, mixed> */
    public static function options(mixed $given): array
    {
        $out = [];
        foreach (self::map($given) as $name => $value) {
            $ready = self::prepared($value);
            if ('credentials' === $name) {
                $credentials = [];
                foreach (self::map($ready) as $key => $item) {
                    $credentials[self::camel($key)] = $item;
                }
                $ready = $credentials;
            }
            $out[self::camel($name)] = $ready;
        }

        return $out;
    }

    private static function textOrNull(mixed $value): ?string
    {
        return null === $value ? null : self::text($value);
    }

    /** `message.push.rich` from its wire form. */
    public static function rich(mixed $wire): ?RichPush
    {
        if (null === $wire) {
            return null;
        }
        $r = self::map($wire);
        $values = [];
        foreach (self::map($r['values']) as $name => $value) {
            Assert::assertTrue(\is_int($value) || \is_string($value));
            $values[(string) $name] = $value;
        }
        $expires = $r['expires_at'];
        Assert::assertTrue(\is_int($r['version']) && \is_bool($r['android_data']) && (null === $expires || \is_int($expires)));

        return new RichPush(self::text($r['design_id']), $r['version'], self::textOrNull($r['variant']), self::text($r['group']), self::text($r['template']), $r['android_data'], $values, $expires);
    }

    /** The message as a send function gets it. */
    public static function message(mixed $wire): Message
    {
        $given = self::map($wire);
        $channel = self::text($given['channel']);
        $c = self::map($given[$channel]);
        $about = [self::text($given['id']), self::text($given['customer_id']), true === $given['livemode'], self::textOrNull($given['flow_id']), self::textOrNull($given['step_id']), self::textOrNull($given['purpose']), self::text($given['expires_at']), $given['contact'] ?? null];
        if ('sms' === $channel) {
            return new SmsMessage(...[...$about, new SmsContent(self::text($c['text']))]);
        }
        if ('push' === $channel) {
            return new PushMessage(...[...$about, new PushContent(self::textOrNull($c['app_id']), self::text($c['title']), self::text($c['body']), self::textOrNull($c['image_url']), self::textOrNull($c['deep_link']), self::rich($c['rich'] ?? null))]);
        }
        $data = null === $c['template_data'] ? null : \array_map(self::text(...), self::map($c['template_data']));

        return new EmailMessage(...[...$about, new EmailContent(self::text($c['subject']), self::textOrNull($c['from_name']), self::textOrNull($c['html']), self::textOrNull($c['text']), self::textOrNull($c['provider_template_id']), $data, \array_map(self::text(...), self::map($c['headers'])))]);
    }

    /**
     * The outcome as it goes over the wire, and that its note is out of sight.
     *
     * @param array<string, mixed> $case
     */
    public static function checkOutcome(SendOutcome $got, array $case): void
    {
        $id = self::text($case['id']);
        Assert::assertEquals($case['outcome'], $got->wire(), $id);
        Assert::assertSame($case['log'], Note::of($got), "{$id}: the note");
        if (\is_string($case['log'])) {
            Assert::assertStringNotContainsString($case['log'], print_r($got, true) . json_encode($got), $id);
        }
    }

    public static function same(mixed $want, mixed $got, string $where): void
    {
        if (!\is_array($want)) {
            Assert::assertSame($want, $got, $where);

            return;
        }
        if (isset($want['$regex'])) {
            Assert::assertMatchesRegularExpression('~' . self::text($want['$regex']) . '~', self::text($got), $where);

            return;
        }
        if (isset($want['$jwt'])) {
            self::checkJwt(self::map($want['$jwt']), self::text($got), $where);

            return;
        }
        if (isset($want['json_text'])) {
            Assert::assertEquals($want['json_text'], json_decode(self::text($got), true, 64, \JSON_THROW_ON_ERROR), $where);

            return;
        }
        Assert::assertIsArray($got, $where);
        Assert::assertSame([], [...array_diff_key($want, $got), ...array_diff_key($got, $want)], $where);
        foreach ($want as $name => $item) {
            self::same($item, $got[$name], "{$where}.{$name}");
        }
    }

    private static function bytes(string $text): string
    {
        return (string) base64_decode(strtr($text, '-_', '+/'), true);
    }

    /** @param array<string, mixed> $want */
    private static function checkJwt(array $want, string $text, string $where): void
    {
        $prefix = \is_string($want['prefix'] ?? null) ? $want['prefix'] : '';
        Assert::assertTrue(str_starts_with($text, $prefix), $where);
        $parts = explode('.', substr($text, \strlen($prefix)));
        Assert::assertCount(3, $parts, $where);
        Assert::assertEquals($want['header'], json_decode(self::bytes($parts[0]), true), $where);
        Assert::assertEquals($want['claims'], json_decode(self::bytes($parts[1]), true), $where);
        $rsa = 'RS256' === self::map($want['header'])['alg'];
        $signature = self::bytes($parts[2]);
        if (!$rsa) {
            Assert::assertSame(64, \strlen($signature), $where);
            $der = '';
            foreach (str_split($signature, 32) as $number) {
                $number = ltrim($number, "\0");
                $number = \ord($number[0] ?? "\xFF") > 127 ? "\0{$number}" : $number;
                $der .= "\x02" . pack('C', \strlen($number)) . $number;
            }
            $signature = "\x30" . pack('C', \strlen($der)) . $der;
        }
        $key = openssl_pkey_get_private(self::key($rsa ? 'rsa' : 'p256'));
        Assert::assertNotFalse($key);
        $details = self::map(openssl_pkey_get_details($key));
        Assert::assertSame(1, openssl_verify("{$parts[0]}.{$parts[1]}", $signature, self::text($details['key']), \OPENSSL_ALGO_SHA256), "{$where}: the signature");
    }
}
