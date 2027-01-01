<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Tests;

use Clikgate\Clikgate as Client;
use Clikgate\Laravel\ClikgateServiceProvider;
use Clikgate\Laravel\Facades\Clikgate;
use Clikgate\Laravel\Http\Middleware\CaptureClickId;
use Clikgate\Laravel\Jobs\SendGoal;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Route;
use Orchestra\Testbench\TestCase;

final class ServiceProviderTest extends TestCase
{
    private const CID = 'clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6';

    protected function getPackageProviders($app): array
    {
        return [ClikgateServiceProvider::class];
    }

    protected function getPackageAliases($app): array
    {
        return ['Clikgate' => Clikgate::class];
    }

    protected function tearDown(): void
    {
        CaptureClickId::consentUsing(null);
        parent::tearDown();
    }

    protected function defineEnvironment($app): void
    {
        $app['config']->set('clikgate.api_key', 'cg_test_laravel000');
        $app['config']->set('clikgate.private_mode', 'false');
        $app['config']->set('app.key', 'base64:' . base64_encode(str_repeat('k', 32)));
    }

    protected function defineRoutes($router): void
    {
        Route::middleware('clikgate')->get('/landing', static fn(Request $request): string => (string) $request->clikgateClickId());
        Route::get('/me', static function (Request $request): array {
            $installation = $request->clikgateInstallation();

            return ['installation' => $installation?->toArray()];
        });
        Route::clikgateKeep('/cg/keep');
        Route::middleware('web')->group(static function (): void {
            Route::clikgateKeep('/web/cg/keep');
        });
    }

    public function testInstallationMacroReadsTheHeader(): void
    {
        $header = 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP:6a1f0c2e-0000-4000-8000-000000000001';
        $this->get('/me', ['Clikgate-Installation' => $header])
            ->assertOk()
            ->assertExactJson(['installation' => ['appId' => 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP', 'installationId' => '6a1f0c2e-0000-4000-8000-000000000001']]);
        $this->get('/me', ['Clikgate-Installation' => str_repeat('x', 500)])->assertOk()->assertExactJson(['installation' => null]);
        $this->get('/me', ['Clikgate-Installation' => 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP:6A1F0C2E-0000-4000-8000-000000000001'])->assertOk()->assertExactJson(['installation' => null]);
        $this->get('/me')->assertOk()->assertExactJson(['installation' => null]);
    }

    public function testClientIsASingletonConfiguredFromConfig(): void
    {
        $client = $this->app->make(Client::class);
        self::assertSame($client, $this->app->make(Client::class));
        self::assertSame('test', $client->mode);
        self::assertSame($client, Clikgate::client());
    }

    public function testMiddlewareCapturesAndPersists(): void
    {
        $response = $this->get('https://localhost/landing?cgid=' . self::CID);
        $response->assertOk();
        self::assertSame(self::CID, $response->getContent());
        // Symfony re-renders Set-Cookie (adds expires, lowercases attributes): check the attributes
        $cookie = strtolower(implode("\n", $response->headers->all('set-cookie')));
        self::assertStringContainsString(strtolower('_cg_cgid=' . self::CID), $cookie);
        foreach (['max-age=2592000', 'path=/', 'samesite=lax', 'secure'] as $attribute) {
            self::assertStringContainsString($attribute, $cookie);
        }
        self::assertStringNotContainsString('httponly', $cookie);

        $again = $this->get('/landing', ['Cookie' => '_cg_cgid=' . self::CID]);
        self::assertSame(self::CID, $again->getContent());
    }

    public function testTheCookieIsNotEncrypted(): void
    {
        $middleware = $this->app->make(\Illuminate\Cookie\Middleware\EncryptCookies::class);
        self::assertTrue($middleware->isDisabled('_cg_cgid'));
        self::assertTrue($middleware->isDisabled('_cg_kept'));
        self::assertTrue($middleware->isDisabled('_cg_ok'));
    }

    /** @param array<string, string> $server */
    private function keep(string $uri, array $server, string $body, string $method = 'POST'): \Illuminate\Testing\TestResponse
    {
        return $this->call($method, 'https://localhost' . $uri, [], [], [], $server + ['HTTP_HOST' => 'localhost', 'CONTENT_TYPE' => 'application/json'], $body);
    }

    public function testKeepRouteSetsTheCookieAndTheMarker(): void
    {
        $body = json_encode(['click_id' => self::CID, 'page_click_id' => self::CID, 'attribution' => 'allowed'], \JSON_THROW_ON_ERROR);
        foreach (['/cg/keep', '/web/cg/keep'] as $uri) { // the web group: CSRF is skipped and the cookies stay readable
            $response = $this->keep($uri, ['HTTP_SEC_FETCH_SITE' => 'same-origin'], $body);
            self::assertSame(204, $response->getStatusCode(), $uri);
            self::assertSame('', $response->getContent());
            self::assertFalse($response->headers->has('Location'));
            self::assertSame('no-store, private', $response->headers->get('Cache-Control'));
            $cookies = [];
            foreach ($response->headers->getCookies() as $c) {
                $cookies[$c->getName()] = $c;
            }
            self::assertSame(self::CID, $cookies['_cg_cgid']->getValue());
            self::assertSame('s', $cookies['_cg_kept']->getValue());
            self::assertSame('1', $cookies['_cg_ok']->getValue());
            foreach ([$cookies['_cg_cgid'], $cookies['_cg_kept'], $cookies['_cg_ok']] as $c) {
                self::assertTrue($c->isSecure());
                self::assertFalse($c->isHttpOnly());
                self::assertSame('lax', $c->getSameSite());
                self::assertSame(2592000, $c->getMaxAge());
            }
        }
    }

    public function testKeepRouteRefusesOtherOriginsMethodsAndBodies(): void
    {
        $good = json_encode(['click_id' => self::CID, 'page_click_id' => self::CID, 'attribution' => 'allowed'], \JSON_THROW_ON_ERROR);
        $cases = [
            [403, ['HTTP_ORIGIN' => 'https://evil.example.net'], $good, 'POST'],
            [403, ['HTTP_SEC_FETCH_SITE' => 'cross-site'], $good, 'POST'],
            [403, [], $good, 'POST'],
            [400, ['HTTP_SEC_FETCH_SITE' => 'same-origin'], '{"click_id":"<script>alert(1)</script>","page_click_id":"<script>alert(1)</script>","attribution":"allowed"}', 'POST'],
            // an older web script (no statement) in a consent region, without the _cg_ok marker
            [400, ['HTTP_SEC_FETCH_SITE' => 'same-origin', 'HTTP_CF_IPCOUNTRY' => 'DE'], '{"click_id":"' . self::CID . '","page_click_id":"' . self::CID . '"}', 'POST'],
            [400, ['HTTP_SEC_FETCH_SITE' => 'same-origin'], '{"click_id":"' . self::CID . '","page_click_id":"' . self::CID . '","attribution":"denied"}', 'POST'],
            [405, ['HTTP_SEC_FETCH_SITE' => 'same-origin'], '', 'GET'],
        ];
        foreach ($cases as [$status, $server, $body, $method]) {
            $response = $this->keep('/cg/keep', $server, $body, $method);
            self::assertSame($status, $response->getStatusCode());
            self::assertSame('', $response->getContent());
            self::assertSame([], $response->headers->getCookies());
            self::assertSame('no-store, private', $response->headers->get('Cache-Control'));
        }
        self::assertSame('POST', $this->keep('/cg/keep', [], '', 'GET')->headers->get('Allow'));
        self::assertSame(204, $this->keep('/cg/keep', ['HTTP_ORIGIN' => 'https://localhost'], $good)->getStatusCode());
    }

    /**
     * @param array<string, string> $server
     * @param array<string, string> $cookies the parsed cookies Laravel's `$request->cookie()` reads
     *
     * @return array{0: string, 1: array<string, string>} what the route saw and the cookies set
     */
    private function landing(string $query, array $server, array $cookies = []): array
    {
        $response = $this->call('GET', 'https://localhost/landing' . $query, [], $cookies, [], $server);
        $cookies = [];
        foreach ($response->headers->getCookies() as $c) {
            $cookies[$c->getName()] = (string) $c->getValue();
        }

        return [(string) $response->getContent(), $cookies];
    }

    public function testKeepRouteFromAnOlderWebScriptInNigeriaKeepsAsBefore(): void
    {
        // SPEC 13.2: no statement means consent unknown; outside the consent regions the two cookies of before
        $old = json_encode(['click_id' => self::CID, 'page_click_id' => self::CID], \JSON_THROW_ON_ERROR);
        $response = $this->keep('/cg/keep', ['HTTP_SEC_FETCH_SITE' => 'same-origin', 'HTTP_CF_IPCOUNTRY' => 'NG'], $old, 'POST');
        self::assertSame(204, $response->getStatusCode());
        $names = array_map(static fn($c): string => $c->getName(), $response->headers->getCookies());
        self::assertSame(['_cg_cgid', '_cg_kept'], $names);
    }

    public function testMiddlewareWithoutConsentInTheEea(): void
    {
        // a visitor in Germany without the marker: the query ID is available but not kept, the cookie is not read
        self::assertSame([self::CID, []], $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'DE']));
        self::assertSame(['', []], $this->landing('', ['HTTP_CF_IPCOUNTRY' => 'DE', 'HTTP_COOKIE' => '_cg_cgid=' . self::CID]));
    }

    public function testMiddlewareWithTheMarker(): void
    {
        self::assertSame([self::CID, []], $this->landing('', ['HTTP_CF_IPCOUNTRY' => 'DE', 'HTTP_COOKIE' => '_cg_cgid=' . self::CID . '; _cg_ok=1']));
    }

    public function testMiddlewareConsentCallback(): void
    {
        Clikgate::consentUsing(static fn(Request $request): bool => 'yes' === $request->cookie('banner'));
        [$seen, $cookies] = $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'DE', 'HTTP_COOKIE' => 'banner=yes'], ['banner' => 'yes']);
        self::assertSame(self::CID, $seen);
        self::assertSame(['_cg_cgid' => self::CID, '_cg_kept' => 's', '_cg_ok' => '1'], $cookies);
        self::assertSame([self::CID, []], $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'NG']));
    }

    public function testMiddlewareConsentFromConfig(): void
    {
        $this->app['config']->set('clikgate.cookie.consent', true);
        self::assertSame([self::CID, ['_cg_cgid' => self::CID, '_cg_kept' => 's', '_cg_ok' => '1']], $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'DE']));
        $this->app['config']->set('clikgate.cookie.consent', ConsentFromBanner::class);
        self::assertSame([self::CID, []], $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'NG']));
        self::assertSame([self::CID, ['_cg_cgid' => self::CID, '_cg_kept' => 's', '_cg_ok' => '1']], $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'DE', 'HTTP_COOKIE' => 'banner=yes'], ['banner' => 'yes']));
    }

    public function testMiddlewareConsentFalseInNigeria(): void
    {
        $this->app['config']->set('clikgate.cookie.consent', false);
        self::assertSame(['', []], $this->landing('', ['HTTP_CF_IPCOUNTRY' => 'NG', 'HTTP_COOKIE' => '_cg_cgid=' . self::CID . '; _cg_ok=1']));
        self::assertSame([self::CID, []], $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'NG']));
    }

    public function testMiddlewareInNigeriaAsBefore(): void
    {
        self::assertSame([self::CID, ['_cg_cgid' => self::CID, '_cg_kept' => 's']], $this->landing('?cgid=' . self::CID, ['HTTP_CF_IPCOUNTRY' => 'NG']));
        self::assertSame([self::CID, []], $this->landing('', ['HTTP_CF_IPCOUNTRY' => 'NG', 'HTTP_COOKIE' => '_cg_cgid=' . self::CID]));
    }

    public function testPaymentsAreReachableThroughTheFacade(): void
    {
        self::assertSame(Clikgate::client()->payments, Clikgate::payments());
        $body = Clikgate::payments()->buildFromPaystack(['data' => ['reference' => 'T_1', 'status' => 'success', 'amount' => 750000, 'currency' => 'NGN']]);
        self::assertSame(['provider' => 'paystack', 'reference' => 'T_1', 'status' => 'success', 'amount' => '7500', 'currency' => 'NGN'], $body);
    }

    public function testQueuedSending(): void
    {
        Queue::fake();
        $this->app['config']->set('clikgate.queue', 'redis');
        Clikgate::goal('account_opened', ['reference' => 'APP-1', 'value' => '2000000']);
        Queue::assertPushed(SendGoal::class, static fn(SendGoal $job): bool => 'account_opened' === $job->key && 'APP-1' === $job->options['reference'] && 'redis' === $job->connection);
    }

    public function testQueuedGoalRefusedAsUnknownEndsWithoutFailing(): void
    {
        $answers = [
            [422, '{"error":{"type":"invalid_request","code":"unknown_goal","message":"Not set up.","param":"goal"},"status":"refused","reason":"unknown_goal","counted":false,"goal_kind":null}'],
            [422, '{"status":"refused","reason":"goal_archived"}'],
            [422, '{"error":{"type":"invalid_request","code":"value_required","message":"Needs a value.","param":"value"}}'],
        ];
        $calls = 0;
        $http = new class ($answers, $calls) implements \Psr\Http\Client\ClientInterface {
            /** @param list<array{int, string}> $answers */
            public function __construct(private array $answers, private int &$calls) {}

            public function sendRequest(\Psr\Http\Message\RequestInterface $request): \Psr\Http\Message\ResponseInterface
            {
                ++$this->calls;
                [$status, $body] = array_shift($this->answers) ?? [500, '{}'];

                return new \GuzzleHttp\Psr7\Response($status, ['Content-Type' => 'application/json'], $body);
            }
        };
        $client = new Client(['apiKey' => 'cg_test_laravel000', 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false]);

        foreach (['level_complete', 'old_signup'] as $goal) {
            $job = (new SendGoal($goal, ['reference' => 'APP-1']))->withFakeQueueInteractions();
            $job->handle($client);
            $job->assertNotFailed();
        }
        $job = (new SendGoal('order_paid', ['reference' => 'APP-2']))->withFakeQueueInteractions();
        $job->handle($client);
        $job->assertFailed();
        self::assertSame(3, $calls);
    }

    public function testCreateIdentityTokenThroughTheFacade(): void
    {
        $json = file_get_contents(__DIR__ . '/../../conformance/vectors/identity-token-vectors.json');
        self::assertIsString($json);
        $doc = json_decode($json, true, 512, \JSON_THROW_ON_ERROR);
        self::assertIsArray($doc);
        self::assertIsArray($doc['vectors']);
        $byName = [];
        foreach ($doc['vectors'] as $v) {
            self::assertIsArray($v);
            self::assertIsString($v['name']);
            $byName[$v['name']] = $v;
        }
        $a = $byName['ascii'];
        $other = $byName['other_app_secret'];
        self::assertIsString($a['secret']);
        self::assertIsString($a['token']);
        self::assertIsInt($a['issued_at']);
        self::assertIsString($other['secret']);
        self::assertIsString($other['token']);
        self::assertIsInt($other['issued_at']);
        $this->app['config']->set('clikgate.identity_secret', $a['secret']);
        $this->app['config']->set('clikgate.identity_secrets', json_encode(['app_rider' => $other['secret']]));
        $this->app->forgetInstance(Client::class);
        self::assertSame($a['token'], Clikgate::createIdentityToken('user_42', ['issuedAt' => $a['issued_at']]));
        self::assertSame($other['token'], Clikgate::createIdentityToken('user_42', ['appId' => 'app_rider', 'issuedAt' => $other['issued_at']]));
        // Version 2 with the account date
        self::assertIsArray($doc['v2']);
        foreach ($doc['v2'] as $v) {
            self::assertIsArray($v);
            if ('v2_ascii' === $v['name']) {
                self::assertSame($v['token'], Clikgate::createIdentityToken('user_42', ['issuedAt' => $v['issued_at'], 'customerSince' => $v['customer_since']]));
            }
        }
        self::assertInstanceOf(\Clikgate\KnownCustomers::class, Clikgate::knownCustomers());
    }

    public function testTypedResourcesAreReachableThroughTheFacade(): void
    {
        self::assertInstanceOf(\Clikgate\Referrals::class, Clikgate::referrals());
        self::assertInstanceOf(\Clikgate\ReferralCodes::class, Clikgate::referralCodes());
        self::assertInstanceOf(\Clikgate\CreatorProgramme::class, Clikgate::creatorProgramme());
        self::assertInstanceOf(\Clikgate\Privacy::class, Clikgate::privacy());
        self::assertInstanceOf(\Clikgate\People::class, Clikgate::people());
        self::assertInstanceOf(\Clikgate\Installs::class, Clikgate::installs());
        self::assertInstanceOf(\Clikgate\Codes::class, Clikgate::codes());
        self::assertInstanceOf(\Clikgate\Customers::class, Clikgate::customers());
        self::assertInstanceOf(\Clikgate\Segments::class, Clikgate::segments());
        self::assertInstanceOf(\Clikgate\QuestionAnswers::class, Clikgate::questionAnswers());
        self::assertInstanceOf(\Clikgate\Flows::class, Clikgate::flows());
        self::assertInstanceOf(\Clikgate\WebsiteMessages::class, Clikgate::websiteMessages());
        self::assertInstanceOf(\Clikgate\DiscountCodeLists::class, Clikgate::discountCodeLists());
        self::assertInstanceOf(\Clikgate\CustomerImports::class, Clikgate::customerImports());
        self::assertInstanceOf(\Clikgate\Installations::class, Clikgate::installations());
        self::assertInstanceOf(\Clikgate\Carts::class, Clikgate::carts());
        self::assertInstanceOf(\Clikgate\Push::class, Clikgate::push());
        self::assertSame(Clikgate::push(), $this->app->make(\Clikgate\Clikgate::class)->push);
        $body = '{"id":"evt_1","object":"event","type":"referrer.created","data":{"object":{"object":"referrer","id":"rfr_1","customer_user_id":"user-42"}}}';
        $t = time();
        $event = Clikgate::verifyWebhook($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", 'whsec_x'), 'whsec_x');
        self::assertSame('referrer.created', $event['type']);
        self::assertSame('user-42', $event->asReferrer()?->customerId);
    }

    public function testCustomerWebhookEventsPassThroughTheFacade(): void
    {
        $body = '{"id":"evt_1","object":"event","type":"segment.entered","data":{"object":{"object":"segment_membership","customer_id":"CUS-1","segment_id":"seg_1","occurred_at":"2026-10-26T11:00:00Z","livemode":false}}}';
        $t = time();
        $event = Clikgate::verifyWebhook($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", 'whsec_x'), 'whsec_x');
        self::assertSame('seg_1', $event->asSegmentMembership()?->segmentId);
        self::assertNull($event->asCustomerStatusChange());
    }

    public function testDefaultReferrerPassesThroughTheFacade(): void
    {
        $requests = [];
        $http = new class ($requests) implements \Psr\Http\Client\ClientInterface {
            /** @param list<\Psr\Http\Message\RequestInterface> $requests */
            public function __construct(private array &$requests) {}

            public function sendRequest(\Psr\Http\Message\RequestInterface $request): \Psr\Http\Message\ResponseInterface
            {
                $this->requests[] = $request;

                return new \GuzzleHttp\Psr7\Response(201, ['Content-Type' => 'application/json'], '{"object":"referrer","id":"rfr_1","program_id":"rpg_default","customer_user_id":"user-42","code":"ADA42"}');
            }
        };
        $this->app->instance(Client::class, new Client(['apiKey' => 'cg_test_laravel000', 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false]));
        $referrer = Clikgate::referrals()->getOrCreateDefaultReferrer(['customerId' => 'user-42', 'appId' => 'app_1']);
        self::assertSame('rpg_default', $referrer->programId);
        self::assertTrue($referrer->created);
        self::assertCount(1, $requests);
        self::assertSame('/v1/referral-programs/default/referrers', $requests[0]->getUri()->getPath());
        self::assertSame(['customer_user_id' => 'user-42', 'app_id' => 'app_1'], json_decode((string) $requests[0]->getBody(), true));
    }

    public function testReferrerCodePassesThroughTheFacade(): void
    {
        $bodies = [];
        $http = new class ($bodies) implements \Psr\Http\Client\ClientInterface {
            /** @param list<mixed> $bodies */
            public function __construct(private array &$bodies) {}

            public function sendRequest(\Psr\Http\Message\RequestInterface $request): \Psr\Http\Message\ResponseInterface
            {
                $this->bodies[] = json_decode((string) $request->getBody(), true);

                return new \GuzzleHttp\Psr7\Response(201, ['Content-Type' => 'application/json'], '{"object":"referrer","id":"rfr_1","customer_user_id":"user-42","code":"ADA2026"}');
            }
        };
        $this->app->instance(Client::class, new Client(['apiKey' => 'cg_test_laravel000', 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false]));
        $referrer = Clikgate::referrals()->getOrCreateReferrer('rpg_1', ['customerId' => 'user-42', 'code' => 'ADA2026', 'externalCode' => 'ada-old']);
        self::assertSame('ADA2026', $referrer->code);
        self::assertTrue($referrer->created);
        self::assertSame([['customer_user_id' => 'user-42', 'code' => 'ADA2026', 'external_code' => 'ada-old']], $bodies);
    }

    public function testMalformedIdentitySecretsFailOnlyWhenTokensAreCreated(): void
    {
        $this->app['config']->set('clikgate.identity_secrets', '{not json');
        $this->app->forgetInstance(Client::class);
        self::assertSame('test', Clikgate::client()->mode);
        try {
            Clikgate::createIdentityToken('user_42', ['appId' => 'app_rider']);
            self::fail('expected ConfigurationException');
        } catch (\Clikgate\Exception\ConfigurationException $e) {
            self::assertSame('invalid_identity_secrets', $e->getErrorCode());
            self::assertStringNotContainsString('not json', $e->getMessage());
        }
    }
}

/** An invokable consent check for `cookie.consent` (SPEC 13.2). */
final class ConsentFromBanner
{
    public function __invoke(Request $request): bool
    {
        return 'yes' === $request->cookie('banner');
    }
}
