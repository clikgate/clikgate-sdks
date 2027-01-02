<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Connectors;

use Clikgate\Connectors;
use Clikgate\Connectors\Answer;
use Clikgate\Connectors\Ask;
use Clikgate\Connectors\CurlExchange;
use Clikgate\Connectors\NoAnswer;
use Clikgate\Connectors\Seams;
use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Http\CurlTransport;
use Clikgate\Messages\Note;
use Clikgate\Tests\Unit\Messages\Api;
use PHPUnit\Framework\Attributes\RequiresPhpExtension;
use PHPUnit\Framework\TestCase;

/**
 * The connectors' own calls, against servers on this machine: above all, when it is certain that nothing was sent and
 * when it isn't.
 */
final class TransportTest extends TestCase
{
    private static ?Server $server = null;
    private int $now = 1;

    public static function setUpBeforeClass(): void
    {
        self::$server = new Server(__DIR__ . '/servers.mjs');
    }

    public static function tearDownAfterClass(): void
    {
        self::$server = null;
    }

    private static function port(string $name): int
    {
        $port = self::$server?->ready[$name];
        self::assertIsInt($port);

        return $port;
    }

    private static function url(string $name, string $path = '/x?y=1', string $scheme = 'http'): string
    {
        return "{$scheme}://127.0.0.1:" . self::port($name) . $path;
    }

    private static function ask(string $url, float $timeout = 2.0): Ask
    {
        return new Ask($url, ['content-type' => 'application/json'], '{"a":"é"}', $timeout);
    }

    private function exchange(bool $http2 = false): CurlExchange
    {
        return new CurlExchange($http2, fn(): int => $this->now);
    }

    private static function failsAs(string $kind, CurlExchange $exchange, Ask $ask): void
    {
        try {
            $exchange->send($ask);
            self::fail("{$ask->url} must fail");
        } catch (NoAnswer $e) {
            self::assertSame($kind, $e->kind, $ask->url);
            self::assertNull($e->getPrevious());
        }
    }

    public function testEachCallHasAConnectionOfItsOwnAndTheAnswerIsReadWhole(): void
    {
        $before = Server::ask(self::url('http', '/seen'));
        $exchange = $this->exchange();
        for ($i = 0; $i < 2; ++$i) {
            $answer = $exchange->send(self::ask(self::url('http')));
            self::assertSame([302, 7, 'ok é'], [$answer->status, $answer->retryAfter(), $answer->text]);
        }
        $seen = Server::ask(self::url('http', '/seen'));
        self::assertIsInt($before['sockets']);
        self::assertSame($before['sockets'] + 3, $seen['sockets']);
        self::assertSame([['POST', '10', '{"a":"é"}'], ['POST', '10', '{"a":"é"}']], $seen['bodies']);
    }

    public function testNotConnectedLostAndTimeoutAreToldApart(): void
    {
        $exchange = $this->exchange();
        self::failsAs('not_connected', $exchange, self::ask(self::url('closed')));
        self::failsAs('not_connected', $exchange, self::ask('http://no-such-host.invalid/'));
        $before = Server::ask(self::url('http', '/seen'))['raw'];
        self::assertIsInt($before);
        self::failsAs('lost', $exchange, self::ask(self::url('drop')));
        self::assertSame($before + 1, Server::ask(self::url('http', '/seen'))['raw'], 'said once');
        // TLS that never comes about: nothing was written
        self::failsAs('not_connected', $exchange, self::ask(self::url('drop', '/', 'https')));
        self::failsAs('timeout', $exchange, self::ask(self::url('hang'), 0.2));
        self::failsAs('not_connected', $exchange, self::ask(self::url('hang', '/', 'https'), 0.2));
    }

    public function testAnAnswerWithoutAnEndIsNotReadForEver(): void
    {
        self::failsAs('lost', $this->exchange(), self::ask(self::url('http', '/endless'), 10.0));
    }

    public function testOverHttp2OneConnectionIsKept(): void
    {
        $sessions = static fn(): mixed => Server::ask(self::url('http', '/seen'))['sessions'];
        $first = $sessions();
        self::assertIsInt($first);
        $exchange = $this->exchange(true);
        for ($i = 0; $i < 2; ++$i) {
            $answer = $exchange->send(self::ask(self::url('http2', '/3/device/a1')));
            self::assertSame([410, 9, '{"reason":"Unregistered"}'], [$answer->status, $answer->retryAfter(), $answer->text]);
        }
        self::assertSame($first + 1, $sessions());
        $this->now += 300_000;
        $exchange->send(self::ask(self::url('http2', '/3/device/a1')));
        self::assertSame($first + 2, $sessions(), 'a new one after five minutes');
        // Closed by the other side: the next message goes over a new one, once
        $exchange->send(self::ask(self::url('http2', '/last')));
        usleep(1_500_000);
        $exchange->send(self::ask(self::url('http2', '/after')));
        $seen = Server::ask(self::url('http', '/seen'));
        self::assertSame($first + 3, $seen['sessions']);
        self::assertIsArray($seen['streams']);
        self::assertSame(['/last', '/after'], \array_slice($seen['streams'], -2));
    }

    #[RequiresPhpExtension('pcntl')]
    #[RequiresPhpExtension('posix')]
    public function testAKeptConnectionIsNotSharedAfterAFork(): void
    {
        $seen = static fn(string $what): mixed => Server::ask(self::url('http', '/seen'))[$what];
        $kept = $this->exchange(true);
        $http = new CurlTransport(false);
        $call = function () use ($kept, $http): void {
            $kept->send(self::ask(self::url('http2', '/fork')));
            $http->send('GET', self::url('http', '/fork'), [], null, 2);
        };
        $call();
        $sessions = $seen('sessions');
        $sockets = $seen('sockets');
        self::assertIsInt($sessions);
        self::assertIsInt($sockets);
        $child = pcntl_fork();
        if (0 === $child) {
            try {
                $call();
            } finally {
                posix_kill((int) getmypid(), \SIGKILL); // without the end of this test run, which is the parent's
            }
        }
        pcntl_waitpid($child, $status);
        self::assertSame($sessions + 1, $seen('sessions'), 'the child has its own');
        $call();
        self::assertSame($sessions + 1, $seen('sessions'), 'the parent keeps its own');
        // One of the child, and one for each of the three looks at what was seen
        self::assertSame($sockets + 4, $seen('sockets'));
    }

    public function testOverHttp2RefusedLostAndTimeoutAreToldApart(): void
    {
        self::failsAs('not_connected', $this->exchange(true), self::ask(self::url('closed')));
        self::failsAs('not_connected', $this->exchange(true), self::ask(self::url('http2', '/refuse')));
        self::failsAs('lost', $this->exchange(true), self::ask(self::url('http2', '/drop')));
        self::failsAs('timeout', $this->exchange(true), self::ask(self::url('http2', '/hang'), 0.2));
        $kept = $this->exchange(true);
        $kept->send(self::ask(self::url('http2', '/ok')));
        self::failsAs('lost', $kept, self::ask(self::url('http2', '/drop')));
        $kept = $this->exchange(true);
        $kept->send(self::ask(self::url('http2', '/ok')));
        // On a kept connection, curl says that the stream was refused (and not that the connection was lost) from 8.19.0 on
        $curl = curl_version();
        $curl = \is_array($curl) ? $curl['version'] : null;
        if (\defined('CURLOPT_DEBUGFUNCTION') && \is_string($curl) && version_compare($curl, '8.19.0', '>=')) {
            self::failsAs('not_connected', $kept, self::ask(self::url('http2', '/refuse')));
        } else {
            // This PHP or curl can't tell it from a connection that was lost: never sent again
            self::failsAs('lost', $kept, self::ask(self::url('http2', '/refuse')));
        }
        $streams = Server::ask(self::url('http', '/seen'))['streams'];
        self::assertIsArray($streams);
        self::assertSame(['/refuse', '/drop', '/hang', '/ok', '/drop', '/ok', '/refuse'], \array_slice($streams, -7), 'none of them twice');
    }

    public function testAMailServerThatIsNotThereOrNotSecure(): void
    {
        $case = Cases::items('smtp')[0];
        $message = Cases::message($case['message']);
        foreach ([['closed', 'none', 'not_connected'], ['closed', 'tls', 'not_connected'], ['drop', 'tls', 'not_connected'], ['hang', 'tls', 'not_connected'], ['hang', 'starttls', 'timeout']] as [$server, $security, $note]) {
            $send = Connectors::smtp(['host' => '127.0.0.1', 'port' => self::port($server), 'security' => $security, 'fromEmail' => 'hello@shop.example', 'timeout' => 0.3]);
            $got = $send($message);
            self::assertSame(['status' => 'retry', 'code' => 'provider_unavailable'], $got->wire(), "{$server} {$security}");
            self::assertSame("smtp: {$note}", Note::of($got), "{$server} {$security}");
        }
    }

    public function testASecureMailServerIsTrustedByItsCertificateOnly(): void
    {
        $folder = sys_get_temp_dir() . '/clikgate-smtp-' . bin2hex(random_bytes(6));
        mkdir($folder, 0o700);
        // A certificate for "localhost" alone, made for this test
        file_put_contents("{$folder}/openssl.cnf", "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost\nbasicConstraints=critical,CA:TRUE\n");
        // An EC key has no length, but PHP before 8.4 checks one for every kind of key (and this file sets none)
        $how = ['config' => "{$folder}/openssl.cnf", 'private_key_type' => \OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1', 'private_key_bits' => 2048, 'digest_alg' => 'sha256'];
        $key = openssl_pkey_new($how);
        self::assertNotFalse($key);
        $request = openssl_csr_new(['commonName' => 'localhost'], $key, $how);
        self::assertInstanceOf(\OpenSSLCertificateSigningRequest::class, $request);
        self::assertInstanceOf(\OpenSSLAsymmetricKey::class, $key);
        $certificate = openssl_csr_sign($request, null, $key, 1, $how);
        self::assertNotFalse($certificate);
        openssl_pkey_export_to_file($key, "{$folder}/key.pem", null, $how);
        openssl_x509_export_to_file($certificate, "{$folder}/cert.pem");
        try {
            $server = new Server(__DIR__ . '/secure-smtp.mjs', "{$folder}/key.pem", "{$folder}/cert.pem");
            foreach (['starttls', 'tls'] as $security) {
                $port = $server->ready[$security];
                self::assertIsInt($port);
                $start = 'starttls' === $security ? ['plain EHLO', 'plain STARTTLS'] : [];
                self::assertSame(['smtp: not_connected', $start], self::sendSecurely($server, 'localhost', $port, $security, null), 'a certificate nobody vouches for');
                self::assertSame(['smtp: not_connected', $start], self::sendSecurely($server, '127.0.0.1', $port, $security, "{$folder}/cert.pem"), 'a certificate of another name');
                [$said, $got] = self::sendSecurely($server, 'localhost', $port, $security, "{$folder}/cert.pem");
                self::assertSame('accepted', $said);
                self::assertSame([...$start, 'secure EHLO', 'secure AUTH', 'secure MAIL', 'secure RCPT', 'secure DATA'], \array_slice($got, 0, \count($start) + 5));
                // Larger than one piece of a secure connection
                self::assertGreaterThan(200_000, (int) substr($got[\count($start) + 5], 8));
            }
        } finally {
            \array_map(unlink(...), glob("{$folder}/*") ?: []);
            rmdir($folder);
        }
    }

    /**
     * Sends one email in a PHP of its own, which trusts `$trusted`.
     *
     * @return array{0: string, 1: list<string>} the note or `accepted`, and what the server got
     */
    private static function sendSecurely(Server $server, string $host, int $port, string $security, ?string $trusted): array
    {
        $code = 'require $argv[1]; $send = Clikgate\Connectors::smtp(["host" => $argv[2], "port" => (int) $argv[3], "security" => $argv[4], "username" => "a", "password" => "b", "fromEmail" => "hello@shop.example", "timeout" => 5]);'
            . ' $content = new Clikgate\Messages\EmailContent("Hi", null, null, str_repeat("0123456789 ", 20000), null, null, []);'
            . ' $got = $send(new Clikgate\Messages\EmailMessage("srq_1", "user_1", false, null, null, null, "2030-01-01T00:00:00Z", "ada@shop.example", $content));'
            . ' echo Clikgate\Messages\Note::of($got) ?? $got->status;';
        // Quoted: a path such as Windows' C:\Users\RUNNER~1\… is not a value php.ini can read otherwise
        $process = proc_open([\PHP_BINARY, '-d', 'openssl.cafile="' . ($trusted ?? __DIR__ . '/none.pem') . '"', '-r', $code, '--', \dirname(__DIR__, 3) . '/vendor/autoload.php', $host, (string) $port, $security], [1 => ['pipe', 'w']], $pipes);
        self::assertNotFalse($process);
        $said = (string) stream_get_contents($pipes[1]);
        proc_close($process);
        usleep(50_000);
        $control = $server->ready['control'];
        self::assertIsInt($control);
        $socket = stream_socket_client("tcp://127.0.0.1:{$control}");
        self::assertNotFalse($socket);
        $got = json_decode((string) stream_get_contents($socket), true);
        self::assertIsArray($got);

        return [$said, array_values(\array_map(Cases::text(...), $got))];
    }

    public function testSesFindsItsCredentialsInTheEnvironment(): void
    {
        $cases = array_column(Cases::items('cases'), null, 'id');
        $message = Cases::message($cases['ses.sent']['message']);
        $before = [getenv('AWS_ACCESS_KEY_ID'), getenv('AWS_SECRET_ACCESS_KEY')];
        putenv('AWS_ACCESS_KEY_ID=AKIAENVIRONMENT');
        putenv('AWS_SECRET_ACCESS_KEY=made-up');
        try {
            $asked = [];
            $seams = new Seams(static function (Ask $ask) use (&$asked): Answer {
                $asked[] = $ask->headers['authorization'];

                return new Answer(200, [], '{"MessageId":"1"}');
            }, Cases::now(...));
            $send = Connectors::make('ses', ['region' => 'eu-west-1', 'fromEmail' => 'hello@shop.example'], $seams);
            self::assertSame('accepted', $send($message)->status);
            self::assertCount(1, $asked);
            self::assertStringStartsWith('AWS4-HMAC-SHA256 Credential=AKIAENVIRONMENT/20261026/eu-west-1/ses/aws4_request', $asked[0]);
        } finally {
            foreach (['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] as $i => $name) {
                putenv(false === $before[$i] ? $name : "{$name}={$before[$i]}");
            }
        }
        // A function that finds none, and one that fails
        foreach ([[static fn(): ?array => null, 'failed'], [static fn() => throw new \RuntimeException('made-up'), 'retry']] as [$credentials, $status]) {
            $got = Connectors::ses(['region' => 'eu-west-1', 'fromEmail' => 'hello@shop.example', 'credentials' => $credentials])($message);
            self::assertSame([$status, 'ses: credentials'], [$got->status, Note::of($got)]);
        }
    }

    public function testAProviderThatIsNotThere(): void
    {
        $send = Connectors::termii(['apiKey' => 'x', 'sender' => 'Shop', 'baseUrl' => self::url('closed', '')]);
        $got = $send(Cases::message(['contact' => '+2348030000000'] + Cases::map(Cases::items('cases')[array_search('termii.sent', array_column(Cases::items('cases'), 'id'), true) ?: 0]['message'])));
        self::assertSame(['termii: not_connected', 'retry'], [Note::of($got), $got->status]);
    }

    public function testAConnectorIsOneSendFunctionOfTheClient(): void
    {
        $api = new Api();
        $answer = new Answer(400, [], '{"code":21610,"message":"blocked +2348030000000"}');
        $twilio = Connectors::make('twilio', ['accountSid' => 'AC1', 'authToken' => 'made-up', 'sender' => 'Shop'], new Seams(static fn(Ask $ask): Answer => $answer, Cases::now(...)));
        $messages = $api->client()->messages->onContact(static fn(): string => '+2348030000000')->onSend('sms', $twilio);
        self::assertStringStartsWith('{"status":"skipped","code":"opted_out","attempt_id":"', $messages->handleEvent(Api::event('srq_1'))->body);
        self::assertStringContainsString('srq_1 is skipped, opted_out (twilio: 400 21610)', $api->logged());
        foreach (['234803', 'user_secret', 'blocked', 'made-up'] as $personal) {
            self::assertStringNotContainsString($personal, $api->logged());
        }
        try {
            $messages->onSend('email', $twilio);
            self::fail('a connector of another channel must be refused');
        } catch (ClikgateException $e) {
            self::assertSame('invalid_argument', $e->getErrorCode());
        }
        $this->expectException(ConfigurationException::class);
        Connectors::make('pigeon', []);
    }
}
