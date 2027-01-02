<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Messages;

use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\ConfigurationException;
use Clikgate\LeaseLoop;
use Clikgate\Messages;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\EmailContent;
use Clikgate\Messages\EmailMessage;
use Clikgate\Messages\PushContent;
use Clikgate\Messages\SendOutcome;
use Clikgate\Messages\SmsContent;
use Clikgate\Messages\SmsMessage;
use Clikgate\Messages\ValuesRequest;
use Clikgate\Messages\Worker;
use Clikgate\Tests\Unit\Signing\Fixtures;
use Nyholm\Psr7\ServerRequest;
use PHPUnit\Framework\TestCase;

/** Sending messages from your own server, next to what the conformance suite covers. */
final class MessagesTest extends TestCase
{
    /**
     * @param array<string, mixed> $extra
     *
     * @return array<mixed, mixed>
     */
    private static function answer(Messages $messages, string $id, array $extra = []): array
    {
        $answer = $messages->handleEvent(Api::event($id, $extra));

        return self::withoutAttempt($answer->body);
    }

    /**
     * An answer's JSON, whose `attempt_id` is there and is taken out: it is another one each time.
     *
     * @return array<mixed, mixed>
     */
    private static function withoutAttempt(string $json): array
    {
        if ('' === $json) {
            return [];
        }
        $body = json_decode($json, true);
        self::assertIsArray($body);
        self::assertIsString($body['attempt_id'] ?? null);
        self::assertMatchesRegularExpression('/\A[0-9a-f]{32}\z/', $body['attempt_id']);
        unset($body['attempt_id']);

        return $body;
    }

    // THE WORKER

    public function testTheContentOfAMessageIsDumpedWithoutItsTexts(): void
    {
        $text = 'Hi Ada';
        foreach ([new SmsContent($text), new PushContent('app_1', $text, $text, null, null), new EmailContent($text, $text, $text, $text, 'd-1', ['first_name' => 'Ada'], [])] as $content) {
            ob_start();
            var_dump($content);
            $shown = ob_get_clean() . print_r($content, true);
            self::assertStringNotContainsString('Ada', $shown);
        }
        self::assertSame('{"text":"Hi Ada"}', json_encode(new SmsContent($text)));
    }

    public function testMessagesAreSentOneAfterAnotherAndEachIsAnswered(): void
    {
        $api = new Api();
        $api->queue = \array_map(static fn(int $i): array => Api::sms("srq_{$i}"), range(1, 7));
        $seen = [];
        $messages = $api->client()->messages->onSend('sms', static function (SmsMessage $message) use (&$seen): void {
            $seen[] = $message->id . ' ' . $message->sms->text;
        });
        $worker = $messages->worker(0);
        self::assertSame([5, 2, 0], [$worker->pollOnce(), $worker->pollOnce(), $worker->pollOnce()]);
        self::assertCount(7, $seen);
        self::assertSame('srq_1 Hi there', $seen[0]);
        self::assertCount(1, $api->bodies('server'), 'the variables are said once');
        self::assertSame(array_fill(0, 7, 'accepted'), array_column($api->bodies('result'), 'status'));
        $lease = $api->bodies('lease')[0];
        self::assertSame([1, 0, 5, ['sms']], [$lease['protocol'], $lease['wait_seconds'], $lease['max_requests'], $lease['channels']]);
        $starts = array_column($api->bodies('start'), 'attempt_id');
        self::assertCount(7, array_unique($starts, \SORT_REGULAR), 'a fresh attempt for each handling');
        self::assertMatchesRegularExpression('/\A[0-9a-f]{32}\z/', \is_string($starts[0]) ? $starts[0] : '');
    }

    public function testTheVariablesAreSaidAgainWhenTheyChangeAndAfterTwelveHours(): void
    {
        $api = new Api();
        $messages = $api->client()->messages->onSend('sms', static fn() => null)->setVariables([['name' => 'a', 'description' => 'A', 'value' => 'secret']]);
        $worker = $messages->worker(0);
        $worker->pollOnce();
        $worker->pollOnce();
        self::assertCount(1, $api->bodies('server'));
        self::assertSame([['name' => 'a', 'description' => 'A']], $api->bodies('server')[0]['variables'], 'never a value');
        $messages->onSend('email', static fn() => null);
        $worker->pollOnce();
        self::assertCount(2, $api->bodies('server'));
        self::assertSame(['email', 'sms'], $api->bodies('server')[1]['channels']);
        $api->clock->ms += 12 * 3_600_000;
        $worker->pollOnce();
        self::assertCount(3, $api->bodies('server'));
    }

    public function testVariablesThatAreNotTakenDoNotStopTheMessages(): void
    {
        $api = new Api();
        $api->queue = [Api::sms('srq_1')];
        $api->script['server'] = [Api::error(422, 'invalid_variables')];
        $api->client()->messages->onSend('sms', static fn() => null)->worker(0)->pollOnce();
        self::assertCount(1, $api->bodies('result'));
        self::assertStringContainsString('invalid_variables', $api->logged());
    }

    public function testAnEmptyAnswerThatComesAtOnceIsNotABusyLoop(): void
    {
        $api = new Api();
        $api->client()->messages->onSend('sms', static fn() => null)->worker()->run(null, 3);
        self::assertSame(array_fill(0, 3, LeaseLoop::MIN_POLL_INTERVAL_MS), $api->clock->sleeps);
    }

    public function testFailedPollsWaitLongerAndTheThirdIsOneWarning(): void
    {
        $api = new Api();
        $api->script['lease'] = [new \Nyholm\Psr7\Response(200, [], '{}'), Api::json(200, ['no']), Api::error(500, 'down'), new \Nyholm\Psr7\Response(200, [], '{'), Api::error(503, 'down'), Api::error(503, 'down')];
        $worker = $api->client()->messages->onSend('sms', static fn() => null)->worker();
        $worker->run(null, 6);
        // The first is an object without requests: an empty answer. The others can't be read or were refused
        self::assertSame(LeaseLoop::MIN_POLL_INTERVAL_MS, $api->clock->sleeps[0]);
        self::assertCount(6, $api->clock->sleeps);
        foreach ([1_000, 1_000, 2_000, 4_000, 8_000, 16_000] as $i => $most) {
            self::assertLessThanOrEqual($most, $api->clock->sleeps[$i]);
        }
        self::assertSame(1, substr_count($api->logged(), "can't be reached"));
        self::assertFalse($worker->isRunning());
    }

    public function testARefusedKeyIsSaidOnce(): void
    {
        foreach (['insufficient_scope' => 'needs the scope messages:send', 'flows_sending_off' => 'switched off for this organisation'] as $code => $expected) {
            $api = new Api();
            $api->script['lease'] = [Api::error(403, $code), Api::error(403, $code)];
            $api->client()->messages->onSend('sms', static fn() => null)->worker()->run(null, 2);
            self::assertSame([LeaseLoop::AUTH_BACKOFF_MS, LeaseLoop::AUTH_BACKOFF_MS], $api->clock->sleeps);
            self::assertSame(1, substr_count($api->logged(), $expected));
        }
    }

    public function testAWorkerThatIsToldToStopFinishesTheMessageInHand(): void
    {
        $api = new Api();
        $api->queue = [Api::sms('srq_1'), Api::sms('srq_2')];
        $messages = $api->client()->messages;
        $worker = null;
        $messages->onSend('sms', static function () use (&$worker): void {
            self::assertInstanceOf(Worker::class, $worker);
            $worker->stop();
        });
        $worker = $messages->worker();
        $worker->run();
        self::assertCount(1, $api->bodies('start'), 'the second is offered again by Clikgate');
        self::assertSame('accepted', $api->bodies('result')[0]['status']);
    }

    public function testAWorkerNeedsASendFunction(): void
    {
        $this->expectException(ConfigurationException::class);
        (new Api())->client()->messages->worker();
    }

    // WHAT THE FUNCTIONS DO

    public function testAnExceptionOrATimeoutOfASendFunctionIsFailedAndNeverLogged(): void
    {
        $api = new Api();
        $time = 0.0;
        $messages = $this->messages($api, ['sendTimeout' => 5], static function () use (&$time): float {
            return $time;
        });
        $messages->onValues(static fn(): array => throw new \RuntimeException('no row for user_secret_8841'));
        $messages->onSend('sms', static fn() => throw new \RuntimeException('Could not deliver to +2348012345678'));
        self::assertSame(['status' => 'failed', 'code' => 'internal'], self::answer($messages, 'srq_1'));
        $messages->onSend('sms', static fn(): int => intdiv(1, 0));
        self::assertSame(['status' => 'failed', 'code' => 'internal'], self::answer($messages, 'srq_2'), 'an Error too');
        $messages->onSend('sms', static function () use (&$time): SendOutcome {
            $time += 5.1;

            return SendOutcome::retry('rate_limited');
        });
        self::assertSame(['status' => 'failed', 'code' => 'internal'], self::answer($messages, 'srq_3'), 'too late is not a retry');
        foreach (['user_secret', '+234', 'no row'] as $secret) {
            self::assertStringNotContainsString($secret, $api->logged());
        }
        self::assertStringContainsString('threw RuntimeException', $api->logged());
        self::assertStringContainsString('took longer than 5 s', $api->logged());
    }

    public function testSlowOrBrokenValuesUseTheFallbacksOrAreTriedAgain(): void
    {
        $api = new Api();
        $time = 0.0;
        $messages = $this->messages($api, [], static function () use (&$time): float {
            return $time;
        });
        $texts = [];
        $messages->onSend('sms', static function (SmsMessage $message) use (&$texts): void {
            $texts[] = $message->sms->text;
        });
        $messages->onValues(static function (ValuesRequest $request) use (&$time): array {
            $time += 2.1;

            return array_fill_keys($request->needed, 'Ada');
        });
        self::assertSame(['status' => 'accepted'], self::answer($messages, 'srq_1'));
        $needed = ['variables' => [['name' => 'first_name', 'source' => 'server', 'kind' => 'text', 'fallback' => null]]];
        self::assertSame(['status' => 'retry', 'code' => 'values_unavailable'], self::answer($messages, 'srq_2', $needed));
        $messages->onValues(static fn(): array => []);
        self::assertSame(['status' => 'skipped', 'code' => 'missing_variable'], self::answer($messages, 'srq_3', $needed));
        $messages->onValues(static function (): \Generator {
            yield 'first_name' => 'Ada';
        });
        self::assertSame(['status' => 'accepted'], self::answer($messages, 'srq_4', $needed));
        self::assertSame(['Hi there', 'Hi Ada'], $texts);
        self::assertCount(2, $api->bodies('start'), 'nothing is started that is not sent');
    }

    public function testAnOutcomeIsSentAsAKnownWordAndCode(): void
    {
        $cases = [
            [SendOutcome::accepted(), ['status' => 'accepted']],
            [null, ['status' => 'accepted']],
            ['sent', ['status' => 'accepted']],
            [0, ['status' => 'accepted']],
            ['', ['status' => 'accepted']],
            [true, ['status' => 'accepted']],
            [false, ['status' => 'failed', 'code' => 'internal']],
            [['status' => 'delivered'], ['status' => 'accepted']],
            [(object) ['status' => 'failed', 'code' => 'provider_rejected', 'message' => 'secret detail'], ['status' => 'failed', 'code' => 'provider_rejected']],
            [SendOutcome::retry('rate_limited', 3), ['status' => 'retry', 'code' => 'rate_limited', 'retry_after_seconds' => 30]],
            [SendOutcome::retry('rate_limited', 90.2), ['status' => 'retry', 'code' => 'rate_limited', 'retry_after_seconds' => 91]],
            [SendOutcome::retry('rate_limited', \INF), ['status' => 'retry', 'code' => 'rate_limited', 'retry_after_seconds' => 21_600]],
            [SendOutcome::retry('rate_limited', \NAN), ['status' => 'retry', 'code' => 'rate_limited']],
            [SendOutcome::skipped('opted_out'), ['status' => 'skipped', 'code' => 'opted_out']],
            [SendOutcome::failed('ada@shop.example'), ['status' => 'failed', 'code' => 'internal']],
            [['status' => 'retry'], ['status' => 'failed', 'code' => 'internal']],
        ];
        $api = new Api();
        $messages = $api->client()->messages;
        foreach ($cases as $i => [$returned, $expected]) {
            $messages->onSend('sms', static fn(): mixed => $returned);
            self::assertSame($expected, self::answer($messages, "srq_{$i}"), "outcome {$i}");
        }
        self::assertStringNotContainsString('ada@', $api->logged());
    }

    public function testASendFunctionThatReturnsFalseFailedAndIsNotCalledAgain(): void
    {
        $api = new Api();
        $calls = 0;
        $messages = $api->client()->messages->onSend('sms', static function () use (&$calls): bool {
            ++$calls;

            return false;
        });
        self::assertSame(['status' => 'failed', 'code' => 'internal'], self::answer($messages, 'srq_1'));
        self::assertSame(202, $messages->handleEvent(Api::event('srq_1'))->status);
        self::assertSame(1, $calls);
        self::assertStringContainsString('the sms send function returned false for srq_1', $api->logged());
        $api->queue = [Api::sms('srq_2')];
        $messages->worker(0)->pollOnce();
        self::assertSame([['lease_id' => Api::lease('srq_2'), 'attempt_id' => $api->started['srq_2'], 'status' => 'failed', 'code' => 'internal']], $api->bodies('result'));
    }

    public function testOneDeliveryToTwoProcessesIsSentOnce(): void
    {
        $api = new Api();
        $sent = 0;
        $send = static function () use (&$sent): void {
            ++$sent;
        };
        $first = $api->client()->messages->onSend('sms', $send);
        $second = $api->client()->messages->onSend('sms', $send);
        // The first start reached Clikgate and its answer was lost: the same attempt is said again
        $lost = new class ('reset') extends \RuntimeException implements \Psr\Http\Client\ClientExceptionInterface {};
        $api->script['start'] = [$lost];
        self::assertSame(['status' => 'accepted'], self::answer($first, 'srq_1'));
        self::assertSame(202, $second->handleEvent(Api::event('srq_1'))->status);
        self::assertSame(202, $first->handleEvent(Api::event('srq_1'))->status, 'and once in one process');
        self::assertSame(1, $sent);
        $attempts = array_column($api->bodies('start'), 'attempt_id');
        self::assertCount(3, $attempts);
        self::assertSame($attempts[0], $attempts[1]);
        self::assertNotSame($attempts[1], $attempts[2]);
    }

    public function testARetryMayBeSentAgain(): void
    {
        $api = new Api();
        $sent = 0;
        $messages = $api->client()->messages->onSend('sms', static function () use (&$sent): ?SendOutcome {
            return 1 === ++$sent ? SendOutcome::retry('provider_unavailable') : null;
        });
        self::assertSame('retry', self::answer($messages, 'srq_1')['status']);
        $api->started = [];
        self::assertSame('accepted', self::answer($messages, 'srq_1')['status']);
    }

    public function testNothingIsSentWhenTheStartIsRefused(): void
    {
        $api = new Api();
        $messages = $api->client(['maxRetries' => 0])->messages->onSend('sms', static fn() => self::fail('It must not be sent.'));
        $api->script['start'] = [Api::error(503, 'down'), Api::error(409, 'lease_expired'), Api::error(403, 'insufficient_scope')];
        self::assertSame(['status' => 'retry', 'code' => 'internal'], self::answer($messages, 'srq_1'));
        self::assertSame(202, $messages->handleEvent(Api::event('srq_2'))->status);
        self::assertSame(503, $messages->handleEvent(Api::event('srq_3'))->status);
    }

    public function testTheContentOfAnEmailAndWhatOfItCanBePrinted(): void
    {
        $api = new Api();
        $seen = null;
        $messages = $api->client()->messages
            ->onValues(static fn(): array => ['first_name' => '"><b>'])
            ->onContact(static fn(ContactRequest $request): string => "{$request->customerId}@{$request->channel}.example")
            ->onSend('email', static function (EmailMessage $message) use (&$seen): void {
                $seen = $message;
            });
        self::answer($messages, 'srq_1', ['channel' => 'email', 'email' => ['subject' => 'Hi {{first_name}}', 'html' => '<p title="{{first_name}}">{{first_name}}</p>', 'text' => null]]);
        self::assertInstanceOf(EmailMessage::class, $seen);
        self::assertSame('Hi "><b>', $seen->email->subject);
        self::assertSame('<p title="&quot;&gt;&lt;b&gt;">&quot;&gt;&lt;b&gt;</p>', $seen->email->html);
        self::assertSame([null, null, null, []], [$seen->email->fromName, $seen->email->text, $seen->email->templateData, $seen->email->headers]);
        self::assertSame('user_secret_8841@email.example', $seen->contact);
        foreach ([(string) $seen, json_encode($seen, \JSON_THROW_ON_ERROR), print_r($seen, true)] as $shown) {
            self::assertStringContainsString('srq_1', $shown);
            self::assertStringNotContainsString('user_secret', $shown);
            self::assertStringNotContainsString('<b>', $shown);
        }
    }

    // THE ROUTE

    /** @param array<string, mixed> $options */
    private function messages(Api $api, array $options, \Closure $timer): Messages
    {
        $client = $api->client();
        $core = (new \ReflectionProperty($client, 'core'))->getValue($client);
        self::assertInstanceOf(\Clikgate\Core::class, $core);

        return new Messages($options, $core, false, static fn(): ?\Clikgate\Signing\Rules => null, $timer);
    }

    public function testAnAnswerLaterThanEightSecondsIsAlsoSentThroughTheApi(): void
    {
        $api = new Api();
        $time = 0.0;
        $messages = $this->messages($api, [], static function () use (&$time): float {
            return $time;
        });
        $messages->onSend('sms', static function () use (&$time): void {
            $time += 9;
        });
        self::assertSame(['status' => 'accepted'], self::answer($messages, 'srq_1'));
        self::assertSame([['lease_id' => Api::lease('srq_1'), 'attempt_id' => $api->started['srq_1'], 'status' => 'accepted']], $api->bodies('result'));
        $messages->onSend('sms', static fn() => null);
        self::answer($messages, 'srq_2');
        self::assertCount(1, $api->bodies('result'));
    }

    private static function signed(string $body, string $secret): string
    {
        return 't=' . Api::NOW . ',v1=' . hash_hmac('sha256', Api::NOW . ".{$body}", $secret);
    }

    public function testTheRouteAndItsPsr15Form(): void
    {
        $api = new Api();
        $messages = $api->client()->messages->onSend('sms', static fn() => null);
        $body = json_encode(Api::event('srq_1'), \JSON_THROW_ON_ERROR);
        putenv('CLIKGATE_WEBHOOK_SECRET=whsec_environment');
        try {
            $answer = $messages->route()->handle('POST', ['Clikgate-Signature' => [self::signed($body, 'whsec_environment')]], $body);
            self::assertSame([200, ['status' => 'accepted']], [$answer->status, self::withoutAttempt($answer->body)]);
        } finally {
            putenv('CLIKGATE_WEBHOOK_SECRET');
        }
        self::assertSame(503, $messages->route()->handle('POST', ['Clikgate-Signature' => 'x'], $body)->status, 'no secret');
        self::assertSame(401, $messages->route('whsec_x')->handle('POST', [], $body)->status);

        $handler = $messages->handler(['whsec_new', 'whsec_old']);
        $body = json_encode(Api::event('srq_2'), \JSON_THROW_ON_ERROR);
        $request = new ServerRequest('POST', 'https://shop.example/clikgate/messages', ['Clikgate-Signature' => self::signed($body, 'whsec_old')], $body);
        $response = $handler->handle($request);
        self::assertSame([200, ['status' => 'accepted'], 'no-store'], [$response->getStatusCode(), self::withoutAttempt((string) $response->getBody()), $response->getHeaderLine('Cache-Control')]);
        self::assertSame(405, $handler->handle(new ServerRequest('GET', '/'))->getStatusCode());
        $read = (new ServerRequest('POST', '/', ['Clikgate-Signature' => 'x', 'Content-Length' => '12'], ''))->withParsedBody(['id' => 'evt_1']);
        self::assertStringContainsString('raw_body_required', (string) $handler->handle($read)->getBody());
        $large = new ServerRequest('POST', '/', ['Clikgate-Signature' => 'x'], str_repeat('a', Messages\MessagesRoute::MAX_BYTES + 1));
        self::assertSame(413, $handler->handle($large)->getStatusCode());
        self::assertSame(400, $messages->handleEvent(['type' => 'send_request.created', 'data' => ['object' => ['id' => 'srq_9']]])->status);
        self::assertSame(200, $messages->handleEvent(['type' => 'goal.completed'])->status);
    }

    // SIGNING, OPTIONS, REPORTS

    public function testWithMessageSigningOnItsTextRulesLookAtTheContentFirst(): void
    {
        $api = new Api();
        $api->clock->ms = Fixtures::NOW * 1000;
        $client = $api->client(['signing' => ['testKey' => Fixtures::secret('p256 test key 1'), 'rules' => ['version' => 1, 'web' => ['domains' => ['shop.example.com']]]]]);
        $sent = [];
        $client->messages->onSend('sms', static function (SmsMessage $message) use (&$sent): void {
            $sent[] = $message->id;
        });
        $later = ['expires_at' => '2030-01-01T00:00:00Z'];
        self::assertSame(['status' => 'failed', 'code' => 'content_refused'], self::answer($client->messages, 'srq_1', $later + ['sms' => ['text' => 'Reply with your PIN to keep your account.']]));
        self::assertSame(['status' => 'failed', 'code' => 'link_not_allowed'], self::answer($client->messages, 'srq_2', $later + ['sms' => ['text' => 'See https://bad.example/a']]));
        self::assertSame(['status' => 'accepted'], self::answer($client->messages, 'srq_3', $later + ['sms' => ['text' => 'See https://shop.example.com/a']]));
        self::assertSame(['srq_3'], $sent);
        self::assertNotSame($client->messages->worker(), $client->signing->worker(), 'two connections');
    }

    public function testTheDomainsOfTheSigningSettingsAreDeclared(): void
    {
        $file = json_decode((string) file_get_contents(\dirname(__DIR__, 4) . '/conformance/vectors/message-link-rules-cases.json'), true, 64, \JSON_THROW_ON_ERROR);
        self::assertIsArray($file);
        self::assertIsArray($file['cases']);
        self::assertGreaterThanOrEqual(5, \count($file['cases']));
        foreach ($file['cases'] as $case) {
            self::assertIsArray($case);
            self::assertIsString($case['id']);
            $api = new Api();
            $api->clock->ms = Fixtures::NOW * 1000;
            $options = null === $case['settings'] ? [] : ['signing' => ['testKey' => Fixtures::secret('p256 test key 1'), 'rules' => $case['settings'], 'approve' => static fn(): bool => true]];
            $messages = $api->client($options)->messages->onSend('sms', static fn() => null);
            $messages->declare();
            $messages->worker(0)->pollOnce();
            $bodies = $api->bodies('server');
            self::assertCount(2, $bodies, $case['id']);
            foreach ($bodies as $body) {
                self::assertSame($case['link_rules'], $body['link_rules'] ?? null, $case['id']);
                self::assertSame(null !== $case['link_rules'], \array_key_exists('link_rules', $body), $case['id']);
            }
        }
    }

    public function testNothingIsDeclaredWhenTheSettingsCannotBeRead(): void
    {
        $api = new Api();
        $client = $api->client();
        $core = (new \ReflectionProperty($client, 'core'))->getValue($client);
        self::assertInstanceOf(\Clikgate\Core::class, $core);
        $messages = new Messages([], $core, false, static fn() => throw new \RuntimeException('gone'));
        $messages->onSend('sms', static fn() => null);
        try {
            $messages->declare();
            self::fail('declare() must say so');
        } catch (\RuntimeException $e) {
            self::assertSame('gone', $e->getMessage());
        }
        self::assertSame([], $api->calls);
    }

    public function testAnOptOutAlwaysSaysWhenAndSaysTheSameAgain(): void
    {
        $api = new Api();
        $api->script['message-opt-outs'] = [Api::error(500, 'internal_error')];
        $messages = $api->client()->messages;
        $api->clock->ms = Api::NOW * 1000 + 250;
        $messages->optOut('user_1', 'email');
        $bodies = $api->bodies('message-opt-outs');
        self::assertCount(2, $bodies);
        self::assertSame([['customer_id' => 'user_1', 'channel' => 'email', 'opted_out' => true, 'at' => '2026-10-26T12:00:00.250Z']], $bodies[0]['opt_outs']);
        self::assertSame($bodies[0], $bodies[1]);
    }

    public function testAConnectorsNoteIsOneLineOfTheLog(): void
    {
        $api = new Api();
        $messages = $api->client()->messages;
        $outcome = Messages\Note::add(SendOutcome::skipped('opted_out'), 'twilio: 400 21610');
        self::assertStringNotContainsString('twilio', print_r($outcome, true) . var_export($outcome, true) . json_encode($outcome) . serialize($outcome));
        $messages->onSend('sms', static fn() => $outcome);
        self::assertSame(['status' => 'skipped', 'code' => 'opted_out'], self::answer($messages, 'srq_1'));
        self::assertStringContainsString('srq_1 is skipped, opted_out (twilio: 400 21610)', $api->logged());
        self::assertSame(1, substr_count($api->logged(), '(twilio: '));
        self::assertNull(Messages\Note::of(Messages\Note::add(SendOutcome::failed('internal'), "twilio: +234\n")));
        $messages->onSend('sms', static fn() => Messages\Note::add(SendOutcome::accepted(), 'twilio: 201'));
        self::answer($messages, 'srq_2');
        self::assertSame(1, substr_count($api->logged(), '(twilio: '));
    }

    public function testOptionsThatMakeNoSenseAreRefusedWhenTheClientIsMade(): void
    {
        $bad = [
            ['variableStyle' => '<>'], ['valuesTimeout' => 0], ['valuesTimeout' => 31], ['valuesTimeout' => true], ['sendTimeout' => -1], ['sendTimeout' => 601], ['sendTimeout' => \NAN],
            ['concurrency' => 0], ['concurrency' => 21], ['concurrency' => 1.5], ['style' => '{{ }}'], ['x'], 'x',
        ];
        foreach ($bad as $i => $value) {
            try {
                (new Api())->client(['messages' => $value]);
                self::fail("options {$i} must be refused");
            } catch (ConfigurationException $e) {
                self::assertSame(['invalid_option', 'messages'], [$e->getErrorCode(), $e->getParam()], "options {$i}");
            }
        }
        $messages = (new Api())->client()->messages;
        $wrong = [
            static fn() => $messages->onSend('whatsapp', static fn() => null),
            static fn() => $messages->setVariables(array_fill(0, 201, ['name' => 'a'])),
            static fn() => $messages->setVariables(['name' => 'a']),
            static fn() => $messages->reportDelivery([['id' => 'srq_1', 'status' => '']]),
            static fn() => $messages->start('srq_1', 'lease', 'ABC'),
            static fn() => $messages->result('srq_1', 'lease', SendOutcome::accepted(), 'ABC'),
            static fn() => $messages->fill("a\xFF", [], ['format' => 'text']),
            static fn() => $messages->result('srq_1', 'lease', SendOutcome::failed('rate_limited')),
        ];
        foreach ($wrong as $i => $run) {
            try {
                $run();
                self::fail("call {$i} must be refused");
            } catch (ClikgateException $e) {
                self::assertNull($e->getHttpStatus(), "call {$i}");
            }
        }
    }

    public function testARefusedOptOutIsNeverLostWithoutAWord(): void
    {
        $api = new Api();
        $api->script['message-opt-outs'] = [Api::json(200, ['accepted' => 0, 'rejected' => [['index' => 0, 'code' => 'invalid_customer_id']]]), Api::json(200, ['accepted' => 1, 'rejected' => []])];
        $messages = $api->client()->messages;
        try {
            $messages->optOut('user_secret_8841', 'email');
            self::fail('It must throw.');
        } catch (ClikgateException $e) {
            self::assertSame('invalid_customer_id', $e->getErrorCode());
            self::assertStringNotContainsString('user_secret', $e->getMessage());
        }
        $messages->optIn('user_1', 'sms', ['at' => new \DateTimeImmutable('2026-10-26T13:00:00+01:00')]);
        self::assertSame(['opt_outs' => [['customer_id' => 'user_1', 'channel' => 'sms', 'opted_out' => false, 'at' => '2026-10-26T12:00:00Z']]], $api->bodies('message-opt-outs')[1]);
    }
}
