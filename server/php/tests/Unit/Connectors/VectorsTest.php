<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Connectors;

use Clikgate\Connectors;
use Clikgate\Connectors\Answer;
use Clikgate\Connectors\Ask;
use Clikgate\Connectors\InvalidToken;
use Clikgate\Connectors\NoAnswer;
use Clikgate\Connectors\Seams;
use Clikgate\Exception\ConfigurationException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/** What each connector asks its provider and what it makes of the answer. Nothing is sent. */
final class VectorsTest extends TestCase
{
    /** Everything PHP can show of a value. */
    private static function shown(object $value): string
    {
        ob_start();
        var_dump($value, (array) $value);
        $out = (string) ob_get_clean();

        return $out . print_r($value, true) . var_export($value, true) . json_encode($value);
    }

    public function testWhatIsWrongIsFoundWhenTheConnectorIsMadeAndNoValueIsShown(): void
    {
        $secrets = ['made-up', 'madeup', 'PRIVATE KEY', substr(Cases::key('rsa'), 40, 40), substr(Cases::key('p256'), 40, 40)];
        $seams = new Seams(static fn(): Answer => throw new \LogicException('no'), Cases::now(...));
        $cases = Cases::items('options');
        self::assertGreaterThan(200, \count($cases));
        foreach ($cases as $i => $case) {
            $name = Cases::camel(Cases::text($case['connector']));
            $where = "{$name} {$i}: " . substr((string) json_encode($case['options']), 0, 250);
            try {
                $made = Connectors::make($name, Cases::options($case['options']), $seams);
                self::assertNull($case['error'], $where);
                foreach ($secrets as $secret) {
                    self::assertStringNotContainsString($secret, self::shown($made), $where);
                }
            } catch (ConfigurationException $e) {
                self::assertSame(['invalid_option', $case['error']], [$e->getErrorCode(), Cases::snake((string) $e->getParam())], $where);
                foreach ([...$secrets, 'evil', 'mauve', 'Bcc'] as $secret) {
                    self::assertStringNotContainsString($secret, $e->getMessage(), $where);
                }
            }
        }
    }

    public function testAConnectorIsNeverSerialised(): void
    {
        $this->expectException(\LogicException::class);
        serialize(Connectors::sendgrid(['apiKey' => 'SG.x', 'fromEmail' => 'hello@shop.example']));
    }

    /** @return iterable<string, array{string}> */
    public static function connectors(): iterable
    {
        foreach (['fcm', 'apns', 'sendgrid', 'brevo', 'ses', 'termii', 'infobip', 'africas_talking', 'twilio'] as $name) {
            yield $name => [$name];
        }
    }

    #[DataProvider('connectors')]
    public function testEveryCase(string $name): void
    {
        $cases = array_filter(Cases::items('cases'), static fn(array $case): bool => $name === $case['connector']);
        self::assertGreaterThanOrEqual(20, \count($cases));
        $now = Cases::now();
        foreach ($cases as $case) {
            $id = Cases::text($case['id']);
            self::assertIsArray($case['exchanges']);
            $left = array_values($case['exchanges']);
            $exchange = static function (Ask $ask) use (&$left, $id): Answer {
                self::assertNotSame([], $left, "{$id}: a call too many to {$ask->url}");
                $next = Cases::map(array_shift($left));
                $request = Cases::map($next['request']);
                self::assertSame($request['url'], $ask->url, $id);
                self::assertSame('POST', $request['method'], $id);
                self::assertTrue($ask->timeout > 0 && $ask->timeout <= 15, $id);
                foreach (Cases::map($request['headers']) as $key => $want) {
                    Cases::same($want, $ask->headers[strtolower($key)] ?? null, "{$id}: {$key}");
                }
                if (isset($request['json'])) {
                    Cases::same($request['json'], json_decode($ask->body, true, 64, \JSON_THROW_ON_ERROR), $id);
                } else {
                    parse_str($ask->body, $form);
                    Cases::same($request['form'], $form, $id);
                }
                $fail = $next['fail'] ?? null;
                if (null !== $fail) {
                    throw new NoAnswer('not_connected' === $fail || 'lost' === $fail || 'timeout' === $fail ? $fail : throw new \LogicException($id));
                }
                $answer = Cases::map($next['answer']);
                $headers = [];
                foreach (Cases::map($answer['headers'] ?? []) as $key => $value) {
                    $headers[strtolower($key)] = Cases::text($value);
                }
                self::assertIsInt($answer['status']);

                return new Answer($answer['status'], $headers, \array_key_exists('json', $answer) ? json_encode($answer['json'], \JSON_THROW_ON_ERROR) : Cases::text($answer['text'] ?? ''));
            };
            $gone = [];
            $options = Cases::options($case['options']);
            if ('fcm' === $name || 'apns' === $name) {
                $options['onInvalidToken'] = static function (InvalidToken $token) use (&$gone): never {
                    self::assertSame(['user_8841', 'app_1'], [$token->customerId, $token->appId]);
                    self::assertStringNotContainsString($token->token, self::shown((object) ['appId' => $token->appId]) . print_r($token, true) . json_encode($token));
                    $gone[] = $token->token;
                    throw new \RuntimeException('the application failed');
                };
            }
            $send = Connectors::make(Cases::camel($name), $options, new Seams($exchange, static fn(): int => $now));
            $message = Cases::message($case['message']);
            $got = $send($message);
            for ($i = 1; $i < ($case['send'] ?? 1); ++$i) {
                $got = $send($message);
            }
            self::assertSame([], $left, "{$id}: calls that weren't made");
            Cases::checkOutcome($got, $case);
            self::assertSame($case['invalid_tokens'] ?? [], $gone, $id);
        }
    }

    public function testSmtpAgainstAStandInMailServer(): void
    {
        $server = new Server(Cases::conformance() . '/mock-server/smtp.mjs');
        $control = Cases::text($server->ready['control']);
        $cases = Cases::items('smtp');
        self::assertGreaterThanOrEqual(25, \count($cases));
        $seams = new Seams(static fn(): Answer => throw new \LogicException('no'), Cases::now(...));
        foreach ($cases as $case) {
            $id = Cases::text($case['id']);
            Server::ask("{$control}/script", json_encode((object) Cases::map($case['server']), \JSON_THROW_ON_ERROR));
            $send = Connectors::make('smtp', ['port' => $server->ready['port']] + Cases::options($case['options']), $seams);
            Cases::checkOutcome($send(Cases::message($case['message'])), $case);

            $session = Server::ask("{$control}/session");
            $want = Cases::map($case['session']);
            $verbs = static fn(mixed $list): array => array_values(array_filter(\is_array($list) ? $list : [], static fn(mixed $verb): bool => 'QUIT' !== $verb));
            foreach ($want as $name => $item) {
                if ('commands' === $name) {
                    // QUIT may still be on its way
                    self::assertSame($verbs($item), $verbs($session['commands']), $id);
                } elseif ('mail' !== $name || null === $item) {
                    self::assertEquals($item, $session[$name], "{$id}: {$name}");
                } else {
                    $mail = Cases::map($session['mail']);
                    $headers = Cases::map($mail['headers']);
                    foreach (Cases::map($item) as $part => $value) {
                        if ('headers' === $part) {
                            foreach (Cases::map($value) as $header => $text) {
                                self::assertSame($text, $headers[$header] ?? null, "{$id}: {$header}");
                            }
                        } elseif ('absent' === $part) {
                            self::assertIsArray($value);
                            foreach ($value as $header) {
                                self::assertArrayNotHasKey(Cases::text($header), $headers, $id);
                            }
                        } else {
                            self::assertEquals($value, $mail[$part], "{$id}: {$part}");
                        }
                    }
                }
            }
        }
    }
}
