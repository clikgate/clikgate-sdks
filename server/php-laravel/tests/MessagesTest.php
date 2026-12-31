<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Tests;

use Clikgate\Clikgate as Client;
use Clikgate\Laravel\ClikgateServiceProvider;
use Clikgate\Laravel\Facades\Clikgate;
use Clikgate\Laravel\Messages\Functions;
use Clikgate\Laravel\Messages\MailSender;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\PushMessage;
use Clikgate\Messages\RichPush;
use Clikgate\Messages\SmsMessage;
use Clikgate\Messages\ValuesRequest;
use GuzzleHttp\Psr7\Response;
use Illuminate\Mail\Events\MessageSending;
use Illuminate\Mail\Events\MessageSent;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Route;
use Orchestra\Testbench\TestCase;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;
use Symfony\Component\Mailer\Exception\UnexpectedResponseException;
use Symfony\Component\Mailer\Transport\Smtp\SmtpTransport;

/** Messages your server sends, in Laravel: the config, the route, the worker command and Laravel's own Mail. */
final class MessagesTest extends TestCase
{
    private const SECRET = 'whsec_laravel';
    private const HTML = '<p>Hi {{first_name}} @if(true) {!! 1 !!} <?php echo 1; ?></p>';

    /** @var resource|null */
    private $smtp = null;
    private string $smtpLog = '';

    protected function getPackageProviders($app): array
    {
        return [ClikgateServiceProvider::class];
    }

    protected function getPackageAliases($app): array
    {
        return ['Clikgate' => Clikgate::class];
    }

    protected function defineEnvironment($app): void
    {
        $config = $app['config'];
        $config->set('clikgate.api_key', 'cg_test_laravel000');
        $config->set('clikgate.private_mode', 'false');
        $config->set('app.key', 'base64:' . base64_encode(str_repeat('k', 32)));
        $config->set('mail.default', 'array');
        $config->set('mail.from', ['address' => 'hello@shop.example', 'name' => 'Shop']);
        $config->set('clikgate.messages.webhook_secret', 'whsec_old, ' . self::SECRET);
        $config->set('clikgate.messages.variables', ['first_name' => "The customer's first name"]);
        $config->set('clikgate.messages.values', CustomerValues::class);
        $config->set('clikgate.messages.contact', CustomerContact::class);
        $config->set('clikgate.messages.send', ['email' => MailSender::class, 'sms' => SendSms::class]);
    }

    protected function defineRoutes($router): void
    {
        Route::middleware('web')->group(static function (): void {
            Route::clikgateMessages('/clikgate/messages');
        });
    }

    protected function setUp(): void
    {
        parent::setUp();
        SendSms::$sent = [];
        SendPush::$sent = [];
        $this->fake = new class implements ClientInterface {
            /** @var list<array{0: string, 1: mixed}> */
            public array $calls = [];
            /** @var list<array<string, mixed>> */
            public array $queue = [];

            public function sendRequest(RequestInterface $request): ResponseInterface
            {
                $path = $request->getUri()->getPath();
                $this->calls[] = [$path, json_decode((string) $request->getBody(), true)];
                if (str_ends_with($path, '/lease')) {
                    $given = array_map(static fn(array $item): array => ['lease_id' => 'lse_1', 'lease_seconds' => 60, 'request' => $item], $this->queue);
                    $this->queue = [];

                    return new Response(200, [], (string) json_encode(['requests' => $given]));
                }

                return new Response(200, [], '{"id":"srq_1","status":"sending"}');
            }
        };
        $this->app->singleton(Client::class, fn(): Client => new Client(ClikgateServiceProvider::clientOptions((array) config('clikgate'), $this->app->make('log'), $this->app) + ['httpClient' => $this->fake]));
    }

    private object $fake;

    protected function tearDown(): void
    {
        if (null !== $this->smtp) {
            proc_terminate($this->smtp);
            proc_close($this->smtp);
            @unlink($this->smtpLog);
        }
        parent::tearDown();
    }

    /** Points Laravel's Mail to a stand-in SMTP server. */
    private function smtp(string $mode, array $extra = []): void
    {
        $this->smtpLog = (string) tempnam(sys_get_temp_dir(), 'smtp');
        $process = proc_open([\PHP_BINARY, __DIR__ . '/fake-smtp.php', $mode], [1 => ['pipe', 'w'], 2 => ['file', $this->smtpLog, 'w']], $pipes);
        self::assertIsResource($process);
        $this->smtp = $process;
        $port = (int) fgets($pipes[1]);
        self::assertGreaterThan(0, $port);
        config()->set('mail.default', 'smtp');
        config()->set('mail.mailers.smtp', $extra + ['transport' => 'smtp', 'host' => '127.0.0.1', 'port' => $port, 'timeout' => 5]);
    }

    /** @return list<string> the emails the stand-in SMTP server received */
    private function received(): array
    {
        $out = [];
        foreach (file($this->smtpLog) ?: [] as $line) {
            if (str_starts_with($line, 'MAIL ')) {
                $out[] = (string) json_decode(substr($line, 5));
            }
        }

        return $out;
    }

    /** @return array<string, mixed> */
    private static function request(string $channel, array $extra = []): array
    {
        $content = ['email' => ['subject' => 'Hello {{first_name}}', 'from_name' => 'Ngozi', 'html' => self::HTML . '<a href="{{unsubscribe_url}}">Stop</a>', 'text' => 'Hi {{first_name}} {{ $name }}', 'provider_template_id' => null], 'sms' => ['text' => 'Hi {{first_name}}']];

        return $extra + [
            'object' => 'send_request', 'id' => 'srq_1', 'protocol' => 1, 'livemode' => false, 'channel' => $channel, 'customer_id' => 'user_1',
            'flow_id' => 'flw_1', 'step_id' => 'stp_1', 'purpose' => 'marketing', 'expires_at' => gmdate('Y-m-d\TH:i:s\Z', time() + 3_600), 'variable_style' => '{{ }}',
            'variables' => [['name' => 'first_name', 'source' => 'server', 'kind' => 'text', 'fallback' => null], ['name' => 'unsubscribe_url', 'source' => 'server', 'kind' => 'link', 'fallback' => null]],
            $channel => $content[$channel],
        ];
    }

    private static function event(string $channel, array $extra = []): array
    {
        return ['id' => 'evt_1', 'object' => 'event', 'type' => 'send_request.created', 'data' => ['object' => self::request($channel, $extra) + ['lease_id' => 'lse_1']]];
    }

    /** @return array<string, mixed> what Clikgate is told about one email */
    private function outcome(array $extra = []): array
    {
        $answer = Clikgate::messages()->handleEvent(self::event('email', $extra));
        self::assertSame(200, $answer->status);

        return self::withoutAttempt($answer->body);
    }

    /** @return array<string, mixed> an answer's JSON, whose `attempt_id` is there and is taken out: it is another one each time */
    private static function withoutAttempt(string $json): array
    {
        $body = json_decode($json, true);
        self::assertMatchesRegularExpression('/\A[0-9a-f]{32}\z/', $body['attempt_id']);
        unset($body['attempt_id']);

        return $body;
    }

    public function testTheWorkerCommandSendsWithTheClassesOfTheConfiguration(): void
    {
        $this->fake->queue = [self::request('sms')];
        $this->artisan('clikgate:messages', ['--once' => true, '--wait' => '0'])->assertExitCode(0);
        self::assertSame(['+2348030000000 Hi Ada'], SendSms::$sent);
        $bodies = array_column($this->fake->calls, 1, 0);
        self::assertSame([['name' => 'first_name', 'description' => "The customer's first name"]], $bodies['/v1/send-requests/server']['variables']);
        self::assertSame(['email', 'sms'], $bodies['/v1/send-requests/server']['channels']);
        self::assertSame(0, $bodies['/v1/send-requests/lease']['wait_seconds']);
        self::assertSame(['lease_id' => 'lse_1', 'attempt_id' => $bodies['/v1/send-requests/srq_1/start']['attempt_id'], 'status' => 'accepted'], $bodies['/v1/send-requests/srq_1/result']);
    }

    public function testTheWorkerCommandSaysWhatIsWrong(): void
    {
        $this->artisan('clikgate:messages', ['--wait' => '99'])->assertExitCode(2);
        config()->set('clikgate.messages.send', ['email' => 'App\\NotThere']);
        $this->artisan('clikgate:messages', ['--once' => true])->expectsOutputToContain('clikgate.messages.send.email')->assertExitCode(1);
        config()->set('clikgate.messages.send', ['fax' => MailSender::class]);
        $this->artisan('clikgate:messages', ['--once' => true])->expectsOutputToContain('unknown channel')->assertExitCode(1);
        config()->set('clikgate.messages.send', []);
        $this->app->forgetInstance(Client::class);
        $this->artisan('clikgate:messages', ['--once' => true])->expectsOutputToContain('Nothing to send with')->assertExitCode(1);
    }

    public function testTheRouteAnswersOnlyWhatClikgateSigned(): void
    {
        $body = (string) json_encode(self::event('sms'));
        $headers = static fn(string $secret): array => ['HTTP_CLIKGATE_SIGNATURE' => 't=' . time() . ',v1=' . hash_hmac('sha256', time() . ".{$body}", $secret), 'CONTENT_TYPE' => 'application/json'];
        $response = $this->call('POST', '/clikgate/messages', [], [], [], $headers(self::SECRET), $body);
        $response->assertOk();
        self::assertSame(['status' => 'accepted'], self::withoutAttempt((string) $response->getContent()));
        self::assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
        self::assertCount(1, SendSms::$sent);
        $this->call('POST', '/clikgate/messages', [], [], [], $headers('whsec_other'), $body)->assertStatus(401);
        $this->call('GET', '/clikgate/messages')->assertStatus(405);
        config()->set('clikgate.messages.webhook_secret', null);
        $this->call('POST', '/clikgate/messages', [], [], [], $headers(self::SECRET), $body)->assertStatus(503);
        self::assertCount(1, SendSms::$sent);
    }

    public function testAClassThatReturnsFalseFailed(): void
    {
        config()->set('clikgate.messages.send.sms', RefuseSms::class);
        $this->app->forgetInstance(Client::class);
        self::assertSame(['status' => 'failed', 'code' => 'internal'], self::withoutAttempt(Clikgate::messages()->handleEvent(self::event('sms'))->body));
    }

    public function testFunctionsSetInAServiceProviderWin(): void
    {
        $seen = [];
        Clikgate::messages()->onSend('sms', static function (SmsMessage $message) use (&$seen): void {
            $seen[] = $message->id;
        });
        Clikgate::messages()->handleEvent(self::event('sms'));
        self::assertSame([['srq_1'], []], [$seen, SendSms::$sent]);
        self::assertSame('Hi Ada', Clikgate::messages()->fill('Hi {{first_name}}', ['first_name' => 'Ada'], ['format' => 'text']));
    }

    public function testASendClassForPushGetsTheRichPushDesign(): void
    {
        config()->set('clikgate.messages.send.push', SendPush::class);
        $this->app->forgetInstance(Client::class);
        $rich = ['design_id' => 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4RP', 'version' => 3, 'variant' => null, 'group' => 'pug_yYW9QB9aUaVwXaonkkk5kYTewl', 'template' => 'countdown', 'android_data' => true,
            'values' => [['name' => 'reward_amount', 'kind' => 'text', 'template' => '{{first_name}}']], 'fixed_values' => ['ends_at' => 1798761600], 'expires_at' => null];
        $request = ['channel' => 'push', 'push' => ['app_id' => 'app_1', 'title' => 'Hi {{first_name}}', 'body' => 'Your bill is due', 'image_url' => null, 'deep_link' => null, 'rich' => $rich]] + self::request('sms');
        unset($request['sms']);
        $event = ['id' => 'evt_1', 'object' => 'event', 'type' => 'send_request.created', 'data' => ['object' => $request + ['lease_id' => 'lse_1']]];
        self::assertSame(['status' => 'accepted'], self::withoutAttempt(Clikgate::messages()->handleEvent($event)->body));
        self::assertSame([[
            'cg_t' => 'rp', 'cg_d' => 'srq_1', 'cg_m' => 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4RP', 'cg_v' => '3', 'cg_g' => 'pug_yYW9QB9aUaVwXaonkkk5kYTewl',
            'cg_x' => '{"ends_at":1798761600,"reward_amount":"Ada"}', 'cg_ft' => 'Hi Ada', 'cg_fb' => 'Your bill is due',
        ]], SendPush::$sent);
    }

    public function testMailSenderSendsWithLaravelsMail(): void
    {
        self::assertSame(['status' => 'accepted'], $this->outcome());
        $sent = Mail::mailer('array')->getSymfonyTransport()->messages();
        self::assertCount(1, $sent);
        $mail = $sent[0]->getOriginalMessage();
        self::assertSame('Hello Ada', $mail->getSubject());
        self::assertSame('ada@shop.example', $mail->getTo()[0]->getAddress());
        self::assertSame(['hello@shop.example', 'Ngozi'], [$mail->getFrom()[0]->getAddress(), $mail->getFrom()[0]->getName()]);
        // As it was written: Blade and PHP in the content are text
        self::assertStringContainsString('<p>Hi Ada @if(true) {!! 1 !!} <?php echo 1; ?></p>', (string) $mail->getHtmlBody());
        self::assertSame('Hi Ada {{ $name }}', $mail->getTextBody());
        $headers = $mail->getHeaders()->toString();
        self::assertStringContainsString('Message-ID: <srq_1@shop.example>', $headers);
        self::assertStringContainsString('List-Unsubscribe: <' . CustomerValues::link() . '>', str_replace("\r\n ", '', $headers));
    }

    public function testMailSenderNeedsAnAddressAndAContent(): void
    {
        config()->set('clikgate.messages.contact', null);
        $this->app->forgetInstance(Client::class);
        self::assertSame(['status' => 'failed', 'code' => 'not_configured'], $this->outcome());
        config()->set('clikgate.messages.contact', CustomerContact::class);
        $this->app->forgetInstance(Client::class);
        self::assertSame(['status' => 'failed', 'code' => 'not_configured'], $this->outcome(['email' => ['subject' => 'Hi', 'provider_template_id' => 'd-1']]));
    }

    public function testAListenerCanHoldAnEmailBackAndOneThatThrowsAfterwardsChangesNothing(): void
    {
        Event::listen(MessageSent::class, static function (): void {
            // As a listener that sends an email of its own would
            throw new UnexpectedResponseException('ada@shop.example', 451);
        });
        self::assertSame(['status' => 'accepted'], $this->outcome());
        Event::listen(MessageSending::class, static fn(): bool => false);
        self::assertSame(['status' => 'failed', 'code' => 'internal'], $this->outcome(['id' => 'srq_2']));
        self::assertCount(1, Mail::mailer('array')->getSymfonyTransport()->messages());
    }

    public function testMailFakeWorks(): void
    {
        Mail::fake();
        self::assertSame(['status' => 'accepted'], $this->outcome());
    }

    public function testOverSmtp(): void
    {
        $this->smtp('accept');
        self::assertSame(['status' => 'accepted'], $this->outcome());
        self::assertSame(['status' => 'accepted'], $this->outcome(['id' => 'srq_2']));
        $mails = $this->received();
        self::assertCount(2, $mails);
        // A folded or encoded List-Unsubscribe can't be read by mail programs
        self::assertStringContainsString('<' . CustomerValues::link() . '>', $mails[0]);
        self::assertStringContainsString('From: Ngozi <hello@shop.example>', $mails[0]);
    }

    public function testOnlyWhatWasCertainlyNotTakenIsTriedAgain(): void
    {
        $cases = [
            'busy' => [['status' => 'retry', 'code' => 'provider_unavailable'], 0],
            'later' => [['status' => 'retry', 'code' => 'provider_unavailable'], 0],
            'no_such_person' => [['status' => 'failed', 'code' => 'provider_rejected'], 0],
            'bad_login' => [['status' => 'failed', 'code' => 'not_configured'], 0],
            // The server has the email and its answer was lost: it may be on its way
            'lost_after_data' => [['status' => 'failed', 'code' => 'internal'], 1],
            // Taken; the connection ended before the goodbye
            'lost_after_accept' => [['status' => 'accepted'], 1],
        ];
        $number = 0;
        foreach ($cases as $mode => [$expected, $received]) {
            $this->smtp($mode, 'bad_login' === $mode ? ['username' => 'ada', 'password' => 'secret'] : []);
            Mail::purge('smtp');
            self::assertSame($expected, $this->outcome(['id' => 'srq_' . ++$number]), $mode);
            self::assertCount($received, $this->received(), $mode);
            proc_terminate($this->smtp);
            proc_close($this->smtp);
            $this->smtp = null;
            unlink($this->smtpLog);
        }
        // Nobody listens there any more
        self::assertSame(['status' => 'retry', 'code' => 'provider_unavailable'], $this->outcome(['id' => 'srq_closed']));
    }

    public function testASendFunctionCanBeAProviderConnectorOfTheConfiguration(): void
    {
        $this->smtp('ok');
        $port = config('mail.mailers.smtp.port');
        config()->set('clikgate.messages.send', [
            'email' => ['connector' => 'smtp', 'host' => '127.0.0.1', 'port' => $port, 'security' => 'none', 'username' => null, 'password' => null, 'timeout' => 5],
            'sms' => ['connector' => 'termii', 'api_key' => 'made-up', 'sender' => 'Shop', 'base_url' => 'http://127.0.0.1:1'],
        ]);
        // As `php artisan config:cache` writes it and reads it back
        self::assertSame(config('clikgate.messages.send'), eval('return ' . var_export(config('clikgate.messages.send'), true) . ';'));
        self::assertNull($this->app->make(Functions::class)->problem());
        self::assertSame(['status' => 'accepted'], $this->outcome());
        self::assertCount(1, $this->received());
        self::assertStringContainsString('From: "Ngozi" <hello@shop.example>', $this->received()[0]);
        $answer = Clikgate::messages()->handleEvent(self::event('sms', ['id' => 'srq_2']));
        self::assertSame(['status' => 'retry', 'code' => 'provider_unavailable'], self::withoutAttempt($answer->body), 'nobody listens there');
    }

    public function testAConnectorWithWrongOptionsIsNamedBeforeTheWorkerStarts(): void
    {
        $good = ['connector' => 'africas_talking', 'api_key' => 'made-up', 'username' => 'shop'];
        $problems = [
            ['sms', ['connector' => 'termii', 'api_key' => null, 'sender' => 'Shop', 'base_url' => 'https://x.example'], 'apiKey is missing'],
            ['sms', ['api_key' => 'made-up'], 'There is no connector of that name'],
            ['sms', ['connector' => 'pigeon'], 'There is no connector of that name'],
            ['sms', $good + ['colour' => 'mauve'], 'there is no option colour'],
            ['email', ['connector' => 'ses', 'region' => 'eu-west-1', 'credentials' => ['access_key_id' => 'made-up']], 'credentials need accessKeyId'],
            ['push', ['connector' => 'fcm', 'service_account' => '{}', 'on_invalid_token' => 'App\Nothing'], 'on_invalid_token must be a class with an __invoke() method'],
            ['push', $good, 'sends sms messages'],
        ];
        foreach ($problems as [$channel, $given, $problem]) {
            config()->set('clikgate.messages.send', [$channel => $given]);
            $said = (string) $this->app->make(Functions::class)->problem();
            self::assertStringStartsWith("clikgate.messages.send.{$channel}: ", $said);
            self::assertStringContainsString($problem, $said);
            self::assertStringNotContainsString('made-up', $said);
            $this->artisan('clikgate:messages', ['--once' => true])->expectsOutputToContain($problem)->assertExitCode(1);
        }
        config()->set('clikgate.messages.send', ['sms' => $good, 'email' => ['connector' => 'ses', 'region' => 'eu-west-1', 'credentials' => ['access_key_id' => 'made-up', 'secret_access_key' => 'made-up']]]);
        self::assertNull($this->app->make(Functions::class)->problem());
        // What else the client is for goes on
        config()->set('clikgate.messages.send', ['sms' => ['connector' => 'termii']]);
        self::assertSame(['status' => 'failed', 'code' => 'internal'], self::withoutAttempt(Clikgate::messages()->handleEvent(self::event('sms'))->body));
    }

    public function testAFailedReconnectionAfterAnEmailWasTakenIsNotARetry(): void
    {
        $this->smtp('busy_after_one', ['restart_threshold' => 1]);
        $transport = Mail::mailer('smtp')->getSymfonyTransport();
        self::assertInstanceOf(SmtpTransport::class, $transport);
        $transport->setRestartThreshold(1);
        self::assertNotSame('retry', $this->outcome()['status']);
        self::assertCount(1, $this->received());
    }

    public function testAnIdleConnectionThatTheServerClosedIsNotUsed(): void
    {
        $this->smtp('lost_after_accept');
        self::assertSame(['status' => 'accepted'], $this->outcome());
        self::assertSame(['status' => 'accepted'], $this->outcome(['id' => 'srq_2']));
        self::assertCount(2, $this->received());
    }
}

final class CustomerValues
{
    public static function link(): string
    {
        return 'https://shop.example/stop?u=user_1&s=' . str_repeat('0123456789abcdef', 12);
    }

    /** @return array<string, mixed> */
    public function __invoke(ValuesRequest $request): array
    {
        return ['first_name' => 'Ada', 'unsubscribe_url' => self::link()];
    }
}

final class CustomerContact
{
    public function __invoke(ContactRequest $request): ?string
    {
        return 'email' === $request->channel ? 'ada@shop.example' : '+2348030000000';
    }
}

final class RefuseSms
{
    public function __invoke(SmsMessage $message): bool
    {
        return false;
    }
}

final class SendSms
{
    /** @var list<string> */
    public static array $sent = [];

    public function __invoke(SmsMessage $message): void
    {
        self::$sent[] = "{$message->contact} {$message->sms->text}";
    }
}

final class SendPush
{
    /** @var list<array<string, string>> */
    public static array $sent = [];

    public function __invoke(PushMessage $message): void
    {
        self::$sent[] = RichPush::data($message)->data ?? [];
    }
}
