<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Http\CurlTransport;
use Clikgate\Http\Psr18Transport;
use Clikgate\Http\RawResponse;
use Clikgate\Http\ResponseTooLargeException;
use Clikgate\Http\Transport;
use Clikgate\Signing\TransportHttp;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\StreamInterface;

/** An answer is never read past the bound of its call, when the transport can stop early. */
final class BoundedReadTest extends TestCase
{
    public function testPsr18StopsReadingTheStreamAtTheBound(): void
    {
        $body = new EndlessStream();
        $client = new class ($body) implements ClientInterface {
            public function __construct(private readonly StreamInterface $body) {}

            public function sendRequest(RequestInterface $request): ResponseInterface
            {
                return (new Response(200))->withBody($this->body);
            }
        };
        $factory = new Psr17Factory();
        $http = new TransportHttp(new Psr18Transport($client, $factory, $factory));
        try {
            $http->requestBounded('GET', 'https://api.clikgate.com/x', [], null, 10.0, 1_048_576);
            self::fail('no bound');
        } catch (ResponseTooLargeException $e) {
            self::assertSame(200, $e->status);
        }
        self::assertLessThanOrEqual(1_048_576 + 65_536, $body->read);
        self::assertTrue($body->closed);
    }

    public function testPsr18KeepsAnAnswerWithinTheBound(): void
    {
        $factory = new Psr17Factory();
        $client = new class ($factory) implements ClientInterface {
            public function __construct(private readonly Psr17Factory $factory) {}

            public function sendRequest(RequestInterface $request): ResponseInterface
            {
                return (new Response(200))->withBody($this->factory->createStream(str_repeat('y', 200_000)));
            }
        };
        $answer = (new TransportHttp(new Psr18Transport($client, $factory, $factory)))->requestBounded('GET', 'https://api.clikgate.com/x', [], null, 10.0, 200_000);
        self::assertSame(200_000, \strlen($answer->body));
    }

    public function testATransportThatCantStreamIsBoundedOnceTheAnswerIsHere(): void
    {
        $transport = new class implements Transport {
            public function send(string $method, string $url, array $headers, ?string $body, float $timeout): RawResponse
            {
                return new RawResponse(200, [], str_repeat('z', 11));
            }
        };
        $this->expectException(ResponseTooLargeException::class);
        (new TransportHttp($transport))->requestBounded('GET', 'https://api.clikgate.com/x', [], null, 10.0, 10);
    }

    public function testCurlStopsReceivingAtTheBound(): void
    {
        if (!\function_exists('curl_init') || !\function_exists('proc_open')) {
            self::markTestSkipped('needs ext-curl and proc_open');
        }
        $dir = sys_get_temp_dir() . '/cg-bounded-' . bin2hex(random_bytes(4));
        mkdir($dir);
        // Sends 8 MiB in chunks, and notes how far it got before the client hung up
        file_put_contents("{$dir}/index.php", '<?php ignore_user_abort(true); header("Content-Type: application/octet-stream"); for ($i = 0; $i < 128; ++$i) { echo str_repeat("a", 65536); flush(); if (connection_aborted()) { break; } usleep(2000); }');
        $port = random_int(20_000, 40_000);
        $nowhere = '\\' === \DIRECTORY_SEPARATOR ? 'NUL' : '/dev/null';
        $process = proc_open([\PHP_BINARY, '-S', "127.0.0.1:{$port}", '-t', $dir], [['pipe', 'r'], ['file', $nowhere, 'w'], ['file', $nowhere, 'w']], $pipes);
        self::assertIsResource($process);
        try {
            $until = microtime(true) + 5;
            while (false === @fsockopen('127.0.0.1', $port) && microtime(true) < $until) {
                usleep(50_000);
            }
            $http = new TransportHttp(new CurlTransport(false));
            try {
                $http->requestBounded('GET', "http://127.0.0.1:{$port}/", [], null, 10.0, 1_048_576);
                self::fail('no bound');
            } catch (ResponseTooLargeException $e) {
                self::assertSame(200, $e->status);
            }
            $small = $http->requestBounded('GET', "http://127.0.0.1:{$port}/", [], null, 10.0, 16 * 1_048_576);
            self::assertSame(128 * 65_536, \strlen($small->body));
        } finally {
            proc_terminate($process);
            proc_close($process);
            unlink("{$dir}/index.php");
            rmdir($dir);
        }
    }
}
