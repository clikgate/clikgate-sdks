<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Tests;

use Clikgate\Clikgate as Client;
use Clikgate\Laravel\ClikgateServiceProvider;
use Clikgate\Laravel\Events\SigningDecided;
use Clikgate\Laravel\Facades\Clikgate;
use Clikgate\Signing\ApprovalRequest;
use Clikgate\Signing\Canonical;
use Clikgate\Signing\Keys;
use Clikgate\Signing\Request as SigningRequest;
use Clikgate\Signing\Signatures;
use GuzzleHttp\Psr7\Response;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Route;
use Orchestra\Testbench\TestCase;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;

/** Message signing in Laravel: config, the signing route, the worker command, revocation and the decision event. */
final class SigningTest extends TestCase
{
    private const ORG = 'org_01JE0000000000000000000000';
    private const REQUEST_KEY = 'cgrk_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk';

    /** @var array<string, string> */
    private static array $secrets = [];
    /** When the test document ends: a week from the start of the tests. */
    private static ?int $end = null;

    protected function getPackageProviders($app): array
    {
        return [ClikgateServiceProvider::class];
    }

    protected function getPackageAliases($app): array
    {
        return ['Clikgate' => Clikgate::class];
    }

    /** The shared signing vectors' keys (made from labelled text; never real keys). */
    private static function secret(string $name): string
    {
        if ([] === self::$secrets) {
            $file = json_decode((string) file_get_contents(\dirname(__DIR__, 2) . '/conformance/vectors/signing/keys.json'), true);
            \assert(\is_array($file));
            foreach ($file['keys'] as $item) {
                self::$secrets[$item['name']] = implode('', $item['secret_parts']);
            }
        }

        return self::$secrets[$name];
    }

    protected function defineEnvironment($app): void
    {
        $app['config']->set('clikgate.api_key', 'cg_live_laravel000');
        $app['config']->set('clikgate.private_mode', 'false');
        $app['config']->set('app.key', 'base64:' . base64_encode(str_repeat('k', 32)));
        $app['config']->set('clikgate.signing.key', self::secret('ed25519 live key 1'));
        $app['config']->set('clikgate.signing.backup_key', self::secret('ed25519 backup key 1'));
        $app['config']->set('clikgate.signing.test_key', self::secret('ed25519 test key 1'));
        $app['config']->set('clikgate.signing.request_key', self::REQUEST_KEY);
        $app['config']->set('clikgate.signing.rules', ['organization' => self::ORG]);
    }

    protected function defineRoutes($router): void
    {
        Route::middleware('web')->group(static function (): void {
            Route::clikgateSigning('/clikgate/sign');
            Route::clikgateSigningApprovals('/clikgate/approvals');
        });
    }

    private static function document(): string
    {
        return Canonical::canonicalize([
            'v' => 1, 'type' => 'inapp_message', 'org' => self::ORG, 'mode' => 'live', 'apps' => 'all',
            'message_id' => 'iam_01JE0000000000000000000010', 'version' => 1, 'variant' => null, 'preview' => false,
            // A signature lets a message show for a limited time: this one ends in a week
            'not_before' => null, 'not_after' => self::$end ??= time() + 7 * 86_400,
            'message' => ['schema_version' => 1, 'content' => ['schema_version' => 1, 'root' => ['id' => 'root', 'type' => 'container', 'children' => []]], 'translations' => ['en' => ['title' => 'Fund your wallet']], 'assets' => new \stdClass(), 'links' => new \stdClass()],
        ]);
    }

    /** @return array<string, mixed> */
    private static function request(string $id): array
    {
        $now = time();

        return [
            'protocol' => 1, 'id' => $id, 'purpose' => 'publish', 'organization_id' => self::ORG, 'mode' => 'live',
            'created_at' => $now - 5, 'expires_at' => $now + 895,
            'publisher' => ['type' => 'user', 'email' => 'ada@payease.com', 'role' => 'marketing'], 'approver' => null,
            'documents' => [self::document()], 'info' => ['message_name' => 'Fund your wallet'], 'approvals' => [], 'signer_state' => null,
        ];
    }

    /** A stand-in for Clikgate's signing endpoints, as the client's PSR-18 client. */
    private function fakeClikgate(): object
    {
        $fake = new class (self::request('sgr_01JE0000000000000000000050')) implements ClientInterface {
            /** @var list<array{0: string, 1: string, 2: mixed}> */
            public array $calls = [];
            private bool $leased = false;

            /** @param array<string, mixed> $request */
            public function __construct(private readonly array $request) {}

            public function sendRequest(RequestInterface $request): ResponseInterface
            {
                $body = json_decode((string) $request->getBody(), true);
                $this->calls[] = [$request->getMethod(), $request->getUri()->getPath(), $body];
                if (str_ends_with($request->getUri()->getPath(), '/lease')) {
                    $requests = $this->leased ? [] : [['lease_id' => 'lse_1', 'lease_seconds' => 30, 'request' => $this->request]];
                    $this->leased = true;

                    return new Response(200, [], (string) json_encode(['requests' => $requests, 'revoked_key_ids' => []]));
                }

                return new Response(200, [], '{"status":"accepted"}');
            }
        };
        $this->app->singleton(Client::class, fn(): Client => new Client(ClikgateServiceProvider::clientOptions((array) config('clikgate'), $this->app->make('log'), $this->app) + ['httpClient' => $fake]));

        return $fake;
    }

    public function testSigningIsOnFromTheConfigAndItsVariables(): void
    {
        $status = Clikgate::signing()->status();
        self::assertNotNull($status);
        self::assertSame('the environment', $status['keys_from']);
        self::assertSame(['njqwrd5z7c3fhqdz', 'j4ifijqjvixs2b3h', '2hiyfhg5v3ttnvud'], array_column($status['keys'], 'key_id'));
        self::assertSame('code', $status['rules']);
    }

    public function testSigningIsOffWithoutKeys(): void
    {
        foreach (['key', 'backup_key', 'test_key'] as $key) {
            config()->set("clikgate.signing.{$key}", null);
        }
        $this->app->forgetInstance(Client::class);
        self::assertFalse(Clikgate::signing()->enabled());
        config()->set('clikgate.signing.key', self::secret('ed25519 live key 1'));
        config()->set('clikgate.signing.enabled', 'false');
        $this->app->forgetInstance(Client::class);
        self::assertFalse(Clikgate::signing()->enabled());
    }

    public function testTheSigningRouteSignsOnlyWithTheRequestKey(): void
    {
        Event::fake([SigningDecided::class]);
        $body = (string) json_encode(self::request('sgr_01JE0000000000000000000051'));
        $response = $this->call('POST', '/clikgate/sign', [], [], [], ['HTTP_CLIKGATE_SIGNATURE' => SigningRequest::requestSignature($body, self::REQUEST_KEY, time()), 'CONTENT_TYPE' => 'application/json'], $body);
        $response->assertOk();
        self::assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
        $answer = json_decode((string) $response->getContent(), true);
        self::assertIsArray($answer);
        self::assertSame('signed', $answer['status']);
        $public = Keys::publicKeyOf(Keys::parseSecretKey(self::secret('ed25519 live key 1')));
        self::assertTrue(Signatures::verifyDocument($public, 'inapp-message', self::document(), $answer['signatures'][0][0]));
        Event::assertDispatched(SigningDecided::class, static fn(SigningDecided $event): bool => 'signed' === $event->decision['status'] && 'sgr_01JE0000000000000000000051' === $event->decision['request_id']);

        $this->call('POST', '/clikgate/sign', [], [], [], ['CONTENT_TYPE' => 'application/json'], $body)->assertStatus(401);
        $this->call('GET', '/clikgate/sign')->assertStatus(405);
    }

    public function testTheSigningRouteAnswersSigningOffWithoutKeys(): void
    {
        foreach (['key', 'backup_key', 'test_key'] as $key) {
            config()->set("clikgate.signing.{$key}", null);
        }
        $this->app->forgetInstance(Client::class);
        $response = $this->call('POST', '/clikgate/sign', [], [], [], ['CONTENT_TYPE' => 'application/json'], '{}');
        $response->assertStatus(503);
        self::assertSame('signing_off', json_decode((string) $response->getContent(), true)['error']['code'] ?? null);
        self::assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
    }

    public function testTheWorkerCommandSignsOverTheOutgoingConnection(): void
    {
        $fake = $this->fakeClikgate();
        $this->artisan('clikgate:signer', ['--once' => true])->assertExitCode(0);
        $result = array_values(array_filter($fake->calls, static fn(array $call): bool => str_ends_with($call[1], '/result')));
        self::assertCount(1, $result);
        self::assertSame('/v1/signing/requests/sgr_01JE0000000000000000000050/result', $result[0][1]);
        self::assertSame('signed', $result[0][2]['response']['status']);
        $lease = $fake->calls[0][2];
        self::assertSame(0, $lease['wait_seconds']);
        self::assertSame(['live', 'test'], $lease['modes']);
        $this->artisan('clikgate:signer', ['--wait' => '99'])->assertExitCode(2);
    }

    public function testRevokingTheMainKey(): void
    {
        $fake = $this->fakeClikgate();
        $this->artisan('clikgate:signing-revoke', ['key' => 'live', '--force' => true])->assertExitCode(0);
        $sent = array_values(array_filter($fake->calls, static fn(array $call): bool => '/v1/signing/revocations' === $call[1]));
        self::assertCount(1, $sent);
        $backup = Keys::publicKeyOf(Keys::parseSecretKey(self::secret('ed25519 backup key 1')));
        self::assertTrue(Signatures::verifyDocument($backup, 'revocation', $sent[0][2]['signed'], $sent[0][2]['signatures'][0]));
        self::assertSame(['j4ifijqjvixs2b3h'], array_map(static fn($key): string => $key->publicKey()->keyId, Clikgate::signing()->signer()?->signingKeys('live') ?? []));
    }

    public function testApprovalByAnInvokableClassOfYours(): void
    {
        config()->set('clikgate.signing.rules', ['organization' => self::ORG, 'mode' => 'approval']);
        config()->set('clikgate.signing.approve', ApproveEverything::class);
        $this->app->forgetInstance(Client::class);
        $answer = Clikgate::signing()->signer()?->handle(self::request('sgr_01JE0000000000000000000052'));
        self::assertSame('signed', $answer['status'] ?? null);
        self::assertSame(['sgr_01JE0000000000000000000052'], ApproveEverything::$seen);
    }

    public function testAnInvalidKeyFailsAtConstructionWithoutShowingIt(): void
    {
        config()->set('clikgate.signing.key', self::secret('ed25519 test key 1'));
        $this->app->forgetInstance(Client::class);
        try {
            Clikgate::client();
            self::fail('no error');
        } catch (\Clikgate\Exception\ConfigurationException $e) {
            self::assertSame('signing_key_wrong_slot', $e->getErrorCode());
            self::assertStringNotContainsString(substr(self::secret('ed25519 test key 1'), 12, 20), $e->getMessage());
        }
    }
}

/** An approval handler of the app's own, resolved from the container. */
final class ApproveEverything
{
    /** @var list<string> */
    public static array $seen = [];

    /** @return array<string, string> */
    public function __invoke(ApprovalRequest $request): array
    {
        self::$seen[] = $request->id;

        // The ready answer is tied to exactly these documents; a bare 'approved' would count for nothing
        return $request->approve($request->documentsSha256, 'ngozi@payease.com');
    }
}
