<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\ClickIds;
use Clikgate\Psr15\ClikgateMiddleware;
use Nyholm\Psr7\Response;
use Nyholm\Psr7\ServerRequest;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;

/** Consent before the click-ID cookie (SPEC 13.2): the `_cg_ok=1` marker, the `consent` option and the edge rule. */
final class ConsentTest extends TestCase
{
    private const CID = 'clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6';
    private const COOKIE = '_cg_cgid=' . self::CID . '; Path=/; Max-Age=2592000; SameSite=Lax; Secure';
    private const MARKER = '_cg_kept=s; Path=/; Max-Age=2592000; SameSite=Lax; Secure';
    private const CONSENT = '_cg_ok=1; Path=/; Max-Age=2592000; SameSite=Lax; Secure';

    /**
     * @param array<string, string> $headers
     *
     * @return array{url: string, headers: array<string, string>}
     */
    private static function request(array $headers, string $url = 'https://shop.example.com/checkout'): array
    {
        return ['url' => $url, 'headers' => $headers];
    }

    public function testTheEdgeRule(): void
    {
        $ids = new ClickIds();
        $cookie = '_cg_cgid=' . self::CID;
        self::assertNull($ids->fromRequest(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'DE'])));
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie . '; _cg_ok=1', 'CF-IPCountry' => 'DE'])));
        self::assertNull($ids->fromRequest(self::request(['Cookie' => $cookie . '; _cg_ok=0', 'CF-IPCountry' => 'de'])));
        self::assertNull($ids->fromRequest(self::request(['Cookie' => $cookie, 'CloudFront-Viewer-Country' => 'GB'])));
        self::assertNull($ids->fromRequest(self::request(['Cookie' => $cookie, 'x-vercel-ip-country' => ' ch '])));
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'NG'])));
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie])));
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'XX', 'X-Vercel-IP-Country' => 'DE'])));
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'NG', 'CloudFront-Viewer-Country' => 'DE'])));
        // the query parameter and the header are not affected
        self::assertSame(self::CID, $ids->fromRequest(self::request(['CF-IPCountry' => 'DE'], 'https://shop.example.com/?cgid=' . self::CID)));
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'DE', 'Clikgate-Click-Id' => self::CID])));
        self::assertSame('DE', ClickIds::edgeCountry(self::request(['CF-IPCountry' => 'de'])));
        self::assertNull(ClickIds::edgeCountry(self::request(['CF-IPCountry' => 'T1'])));
    }

    public function testTheConsentOptionWins(): void
    {
        $ids = new ClickIds();
        $cookie = '_cg_cgid=' . self::CID;
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'DE']), ['consent' => true]));
        self::assertNull($ids->fromRequest(self::request(['Cookie' => $cookie . '; _cg_ok=1', 'CF-IPCountry' => 'NG']), ['consent' => false]));
        self::assertSame(self::CID, $ids->fromRequest(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'NG']), ['consent' => null]));
        self::assertNull($ids->context(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'FR']))['clickId']);
        self::assertSame('script_cookie', $ids->context(self::request(['Cookie' => $cookie, 'CF-IPCountry' => 'FR']), ['consent' => true])['keptBy']);
        self::assertTrue($ids->cookieAllowed(self::request(['CF-IPCountry' => 'NG'])));
        self::assertFalse($ids->cookieAllowed(self::request(['CF-IPCountry' => 'NG']), false));
        self::assertFalse($ids->cookieAllowed(self::request(['CF-IPCountry' => 'IT'])));
    }

    public function testPersistWithConsent(): void
    {
        $ids = new ClickIds();
        $r = $ids->persist(new Response(), self::CID, ['secure' => true, 'consent' => true]);
        self::assertInstanceOf(ResponseInterface::class, $r);
        self::assertSame([self::COOKIE, self::MARKER, self::CONSENT], $r->getHeader('Set-Cookie'));
        $original = (new Response())->withAddedHeader('Set-Cookie', 'session=abc');
        self::assertSame($original, $ids->persist($original, self::CID, ['consent' => false]));
        self::assertSame(['Set-Cookie: session=abc'], $ids->persist(['Set-Cookie: session=abc'], self::CID, ['consent' => false]));
        $plain = $ids->persist(new Response(), self::CID, ['secure' => true]);
        self::assertInstanceOf(ResponseInterface::class, $plain);
        self::assertSame([self::COOKIE, self::MARKER], $plain->getHeader('Set-Cookie'));
    }

    /**
     * @param array{persist?: bool, days?: int|float, domain?: string, consent?: bool|(callable(ServerRequestInterface): bool)} $options
     * @param array<string, string>                                                                                             $headers
     *
     * @return array{0: ?string, 1: list<string>} the click ID the application saw and the cookies set
     */
    private function middleware(array $options, string $url, array $headers): array
    {
        $handler = new class implements RequestHandlerInterface {
            public mixed $seen = null;

            public function handle(ServerRequestInterface $request): ResponseInterface
            {
                $this->seen = $request->getAttribute(ClikgateMiddleware::ATTRIBUTE);

                return new Response(200);
            }
        };
        $request = new ServerRequest('GET', $url, $headers);
        $response = (new ClikgateMiddleware(null, $options))->process($request, $handler);
        $seen = $handler->seen;

        return [\is_string($seen) ? $seen : null, array_values($response->getHeader('Set-Cookie'))];
    }

    public function testMiddlewareWithoutConsentInTheEea(): void
    {
        // a visitor in Germany, no marker: the query ID is exposed but not kept, the cookie is not read
        self::assertSame([self::CID, []], $this->middleware([], 'https://shop.example.com/?cgid=' . self::CID, ['CF-IPCountry' => 'DE']));
        self::assertSame([null, []], $this->middleware([], 'https://shop.example.com/', ['CF-IPCountry' => 'DE', 'Cookie' => '_cg_cgid=' . self::CID]));
    }

    public function testMiddlewareWithTheMarker(): void
    {
        self::assertSame([self::CID, []], $this->middleware([], 'https://shop.example.com/', ['CF-IPCountry' => 'DE', 'Cookie' => '_cg_cgid=' . self::CID . '; _cg_ok=1']));
    }

    public function testMiddlewareConsentHook(): void
    {
        $hook = static fn(ServerRequestInterface $r): bool => str_contains($r->getHeaderLine('Cookie'), 'banner=yes');
        self::assertSame(
            [self::CID, [self::COOKIE, self::MARKER, self::CONSENT]],
            $this->middleware(['consent' => $hook], 'https://shop.example.com/?cgid=' . self::CID, ['CF-IPCountry' => 'DE', 'Cookie' => 'banner=yes']),
        );
        self::assertSame([self::CID, []], $this->middleware(['consent' => $hook], 'https://shop.example.com/?cgid=' . self::CID, ['CF-IPCountry' => 'NG']));
        self::assertSame([self::CID, [self::COOKIE, self::MARKER, self::CONSENT]], $this->middleware(['consent' => true], 'https://shop.example.com/?cgid=' . self::CID, ['CF-IPCountry' => 'DE']));
    }

    public function testMiddlewareConsentFalseInNigeria(): void
    {
        self::assertSame([null, []], $this->middleware(['consent' => false], 'https://shop.example.com/', ['CF-IPCountry' => 'NG', 'Cookie' => '_cg_cgid=' . self::CID . '; _cg_ok=1']));
        self::assertSame([self::CID, []], $this->middleware(['consent' => false], 'https://shop.example.com/?cgid=' . self::CID, ['CF-IPCountry' => 'NG']));
    }

    public function testMiddlewareInNigeriaAsBefore(): void
    {
        self::assertSame([self::CID, [self::COOKIE, self::MARKER]], $this->middleware([], 'https://shop.example.com/?cgid=' . self::CID, ['CF-IPCountry' => 'NG']));
        self::assertSame([self::CID, []], $this->middleware([], 'https://shop.example.com/', ['CF-IPCountry' => 'NG', 'Cookie' => '_cg_cgid=' . self::CID]));
    }
}
