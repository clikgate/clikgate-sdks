<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Http\CurlTransport;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;

/** No API key, identity secret or proxy password shows in a dump, an export, a cast, JSON or serialisation of the client. */
final class NoSecretLeaksTest extends TestCase
{
    private const API_KEY = 'cg_test_leakcheck000000';
    private const IDENTITY_SECRET = 'cgis_leakcheck_secret_000000000000';
    private const OTHER_SECRET = 'cgis_leakcheck_other_0000000000000';
    private const PROXY_PASSWORD = 'leakcheck-proxy-password';

    private static function assertNoSecret(string $text, string $how): void
    {
        foreach ([self::API_KEY, self::IDENTITY_SECRET, self::OTHER_SECRET, self::PROXY_PASSWORD] as $secret) {
            self::assertStringNotContainsString($secret, $text, "a secret shows through {$how}");
        }
    }

    /** Every way PHP shows an object, followed into nested objects (their private properties too) and arrays. */
    private static function views(mixed $value): string
    {
        ob_start();
        var_dump($value);
        $out = (string) ob_get_clean();
        $out .= print_r($value, true);
        $out .= var_export($value, true);
        $out .= (string) json_encode($value);
        $seen = [];
        $walk = static function (mixed $item, int $depth) use (&$walk, &$out, &$seen): void {
            if ($depth > 10) {
                return;
            }
            if ($item instanceof \Closure) {
                return;
            }
            if (\is_object($item)) {
                $id = spl_object_id($item);
                if (isset($seen[$id])) {
                    return;
                }
                $seen[$id] = true;
                ob_start();
                var_dump($item);
                $out .= (string) ob_get_clean();
                $item = (array) $item;
            }
            if (\is_array($item)) {
                foreach ($item as $name => $inner) {
                    $out .= "{$name}=";
                    $walk($inner, $depth + 1);
                }
            } elseif (\is_scalar($item)) {
                $out .= (string) $item . "\n";
            }
        };
        $walk($value, 0);

        return $out;
    }

    private function client(RecordingClient $http): Clikgate
    {
        return new Clikgate(['apiKey' => self::API_KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false]);
    }

    public function testDumpingTheWholeClientNeverShowsASecret(): void
    {
        $clikgate = new Clikgate([
            'apiKey' => self::API_KEY,
            'identitySecret' => self::IDENTITY_SECRET,
            'identitySecrets' => ['app_1' => self::OTHER_SECRET],
            'proxy' => 'http://user:' . self::PROXY_PASSWORD . '@127.0.0.1:9',
            'shutdownHooks' => false,
        ]);
        self::assertNoSecret(self::views($clikgate), 'the client');
        foreach ((array) $clikgate as $name => $part) {
            self::assertNoSecret(self::views($part), "the client's {$name}");
        }
        self::assertNoSecret(self::views(new CurlTransport('http://user:' . self::PROXY_PASSWORD . '@127.0.0.1:9')), 'the transport');
        // The secrets still work
        self::assertNotSame('', $clikgate->createIdentityToken('user-1'));
        self::assertNotSame('', $clikgate->createIdentityToken('user-1', ['appId' => 'app_1']));
    }

    public function testTheClientIsNeverSerialised(): void
    {
        $clikgate = new Clikgate(['apiKey' => self::API_KEY, 'identitySecret' => self::IDENTITY_SECRET, 'httpClient' => new RecordingClient(), 'shutdownHooks' => false]);
        $this->expectException(\LogicException::class);
        serialize($clikgate);
    }

    /** @return list<array{string}> */
    public static function badKeys(): array
    {
        return [[''], ['two words'], ["line\r\nbreak"], ["new\nline"], ["tab\there"], ["nul\x00"], ["del\x7f"], ['café'], [str_repeat('k', 256)]];
    }

    #[DataProvider('badKeys')]
    public function testABadIdempotencyKeyIsRefusedBeforeAnythingIsSent(string $key): void
    {
        $http = new RecordingClient();
        $clikgate = $this->client($http);
        try {
            $clikgate->links->create(['destination_url' => 'https://example.com/a'], ['idempotencyKey' => $key]);
            self::fail('no error');
        } catch (InvalidRequestException $e) {
            self::assertSame('invalid_argument', $e->getErrorCode());
            self::assertSame('idempotency_key', $e->getParam());
            self::assertNull($e->getHttpStatus());
        }
        self::assertSame([], $http->requests);
    }

    public function testTheLongestIdempotencyKeyIsSentAsGiven(): void
    {
        $http = new RecordingClient(static fn(): ResponseInterface => new Response(201, ['Content-Type' => 'application/json'], '{"object":"link","id":"lnk_1"}'));
        $this->client($http)->links->create(['destination_url' => 'https://example.com/a'], ['idempotencyKey' => str_repeat('k', 255)]);
        self::assertSame([str_repeat('k', 255)], $http->headers('Idempotency-Key'));
    }

    public function testADotPathIdIsRefusedBeforeAnythingIsSent(): void
    {
        $http = new RecordingClient(static fn(): ResponseInterface => new Response(200, ['Content-Type' => 'application/json'], '{"object":"link","id":"lnk_1"}'));
        $clikgate = $this->client($http);
        foreach (['.', '..'] as $id) {
            foreach ([fn() => $clikgate->links->get($id), fn() => $clikgate->api->adConnections->deleteAdConnection($id)] as $call) {
                try {
                    $call();
                    self::fail('no error');
                } catch (InvalidRequestException $e) {
                    self::assertSame('invalid_argument', $e->getErrorCode());
                }
            }
        }
        self::assertSame([], $http->requests);
        $clikgate->links->get('...');
        self::assertCount(1, $http->requests);
    }

    public function testTheBuiltInTransportRefusesAHeaderWithALineBreak(): void
    {
        $transport = new CurlTransport(false);
        foreach ([['Idempotency-Key' => "a\r\nX-Injected: 1"], ["X-Bad\r\nX-Injected" => '1'], ['X-Nul' => "a\x00b"]] as $headers) {
            try {
                $transport->send('POST', 'http://127.0.0.1:9/v1/links', $headers, '{}', 0.2);
                self::fail('no error');
            } catch (InvalidRequestException $e) {
                self::assertSame('invalid_argument', $e->getErrorCode());
            }
        }
    }
}
