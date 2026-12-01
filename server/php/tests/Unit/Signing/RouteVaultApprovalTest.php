<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Clikgate;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Signing\Approval;
use Clikgate\Signing\ApprovalPage;
use Clikgate\Signing\ApprovalRequest;
use Clikgate\Signing\HttpApi;
use Clikgate\Signing\HttpResponse;
use Clikgate\Signing\Request;
use Clikgate\Signing\RouteHandler;
use Clikgate\Signing\RulesFile;
use Clikgate\Signing\Signatures;
use Clikgate\Signing\Signer;
use Clikgate\Signing\SigningUnavailableException;
use Clikgate\Signing\Vault\Resolver;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7\ServerRequest;
use PHPUnit\Framework\TestCase;

/** The signing route (PSR-15), key vaults against stand-ins holding real keys, and approval. */
final class RouteVaultApprovalTest extends TestCase
{
    private const REQUEST_KEY = 'cgrk_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk';

    public function testThePsr15RouteSignsWithTheRequestKeyAndRefusesWithoutIt(): void
    {
        $clock = Fixtures::clock();
        $clikgate = new Clikgate(['apiKey' => 'cg_live_route', 'clock' => $clock, 'logger' => Fixtures::logger(), 'signing' => ['key' => Fixtures::secret('ed25519 live key 1'), 'requestKey' => self::REQUEST_KEY, 'env' => []]]);
        $handler = $clikgate->signing->handler(new Psr17Factory());
        $body = (string) json_encode(Fixtures::request('sgr_01JE0000000000000000000040'));
        $signed = new ServerRequest('POST', 'https://payease.example/clikgate/sign', ['Clikgate-Signature' => Request::requestSignature($body, self::REQUEST_KEY, Fixtures::NOW), 'Content-Type' => 'application/json'], $body, '1.1', ['REMOTE_ADDR' => '203.0.113.9']);
        $response = $handler->handle($signed);
        self::assertSame(200, $response->getStatusCode());
        self::assertSame('no-store', $response->getHeaderLine('Cache-Control'));
        $answer = json_decode((string) $response->getBody(), true);
        self::assertIsArray($answer);
        self::assertSame('signed', $answer['status']);
        self::assertTrue(Signatures::verifyDocument(Vectors::key('ed25519 live key 1')['publicKey'], 'inapp-message', Fixtures::document(), $answer['signatures'][0][0]));

        $unsigned = new ServerRequest('POST', 'https://payease.example/clikgate/sign', [], $body);
        self::assertSame(401, $handler->handle($unsigned)->getStatusCode());
        $get = new ServerRequest('GET', 'https://payease.example/clikgate/sign');
        self::assertSame('POST', $handler->handle($get)->getHeaderLine('Allow'));

        $noKey = new Clikgate(['apiKey' => 'cg_live_route', 'clock' => $clock, 'logger' => Fixtures::logger(), 'signing' => ['key' => Fixtures::secret('ed25519 live key 1'), 'env' => []]]);
        $refused = json_decode((string) $noKey->signing->handler(new Psr17Factory())->handle($signed)->getBody(), true);
        self::assertSame('request_key_not_set', $refused['error']['code'] ?? null);
    }

    public function testTheRouteFollowsTheAddressListAndTheEnvironment(): void
    {
        $env = ['CLIKGATE_SIGNING_KEY' => Fixtures::secret('ed25519 live key 1'), 'CLIKGATE_SIGNING_REQUEST_KEY' => self::REQUEST_KEY, 'CLIKGATE_SIGNING_ALLOWED_IPS' => '203.0.113.0/24, 2001:db8::/32', 'CLIKGATE_SIGNING_TRUSTED_PROXIES' => '1'];
        $signer = Signer::create(['env' => $env, 'now' => static fn(): int => Fixtures::NOW * 1000, 'logger' => Fixtures::logger()]);
        self::assertNotNull($signer);
        $route = new RouteHandler($signer);
        $body = (string) json_encode(Fixtures::request('sgr_01JE0000000000000000000041'));
        $header = Request::requestSignature($body, self::REQUEST_KEY, Fixtures::NOW);
        self::assertSame(200, $route->handle('POST', ['clikgate-signature' => $header, 'X-Forwarded-For' => '198.51.100.1, 203.0.113.50'], $body, '10.0.0.2')->status);
        self::assertSame(403, $route->handle('POST', ['clikgate-signature' => $header, 'X-Forwarded-For' => '203.0.113.50, 198.51.100.1'], $body, '10.0.0.2')->status);
    }

    public function testTheRouteAnswersSigningOffWithoutKeys(): void
    {
        $clikgate = new Clikgate(['apiKey' => 'cg_live_route', 'clock' => Fixtures::clock(), 'logger' => Fixtures::logger(), 'signing' => ['env' => []]]);
        self::assertFalse($clikgate->signing->enabled());
        $response = $clikgate->signing->handler(new Psr17Factory())->handle(new ServerRequest('POST', 'https://payease.example/clikgate/sign', [], '{}'));
        self::assertSame(503, $response->getStatusCode());
        self::assertSame('signing_off', json_decode((string) $response->getBody(), true)['error']['code'] ?? null);
        self::assertSame('no-store', $response->getHeaderLine('Cache-Control'));
    }

    public function testRequestsTooLargeOrNotJsonAreRefused(): void
    {
        $signer = Signer::create(['key' => Fixtures::secret('ed25519 live key 1'), 'requestKey' => self::REQUEST_KEY, 'env' => [], 'now' => static fn(): int => Fixtures::NOW * 1000, 'logger' => Fixtures::logger()]);
        self::assertNotNull($signer);
        $route = new RouteHandler($signer);
        // Nothing is read for a caller who sent no signature at all
        self::assertSame(401, $route->handle('POST', [], str_repeat('x', Request::MAX_BYTES + 1))->status);
        self::assertSame(413, $route->handle('POST', ['Clikgate-Signature' => 't=1,v1=00'], str_repeat('x', Request::MAX_BYTES + 1))->status);
        self::assertSame(413, $route->beforeBody('POST', ['Clikgate-Signature' => 't=1,v1=00'], null, Request::MAX_BYTES + 1)?->status);
        $text = '{"not json';
        self::assertSame(400, $route->handle('POST', ['Clikgate-Signature' => Request::requestSignature($text, self::REQUEST_KEY, Fixtures::NOW)], $text)->status);
    }

    /** @return array<string, string> */
    private static function references(): array
    {
        return [
            'gcp-kms' => 'gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live',
            'aws-kms' => 'aws-kms://eu-west-1/alias/clikgate-live',
            'azure-kv' => 'azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef',
        ];
    }

    public function testKeyVaultsSignWithKeysThatNeverLeaveThem(): void
    {
        foreach (self::references() as $vault => $reference) {
            foreach (['ed25519', 'p256'] as $algorithm) {
                // Azure offers no Ed25519; the P-256 stand-in signs with ext-gmp
                if (('azure-kv' === $vault && 'ed25519' === $algorithm) || ('p256' === $algorithm && !\extension_loaded('gmp'))) {
                    continue;
                }
                $name = "{$algorithm} live key 1";
                $fake = new FakeVault($vault, $reference, Vectors::key($name)['publicKey']);
                $secret = Vectors::key($name)['signingKey'];
                // The vault signs with the key it holds: the signing input (Ed25519) or its digest (P-256), DER for ECDSA where the vault uses it
                $fake->signer = static function (string $message) use ($algorithm, $secret, $vault, $name): string {
                    if ('ed25519' === $algorithm) {
                        return $secret->sign($message);
                    }
                    $raw = P256::sign(Vectors::key($name)['secret']->bytes(), $message);

                    return 'azure-kv' === $vault ? $raw : Signatures::ecdsaRawToDer($raw);
                };
                $signer = Signer::create(['key' => $reference, 'env' => ['AWS_ACCESS_KEY_ID' => 'AKIDEXAMPLE', 'AWS_SECRET_ACCESS_KEY' => 'example'], 'http' => $fake, 'vault' => static fn(string $ref, string $role) => (new Resolver($fake, ['AWS_ACCESS_KEY_ID' => 'AKIDEXAMPLE', 'AWS_SECRET_ACCESS_KEY' => 'example'], static fn(): int => Fixtures::NOW * 1000, static fn(string $p): string => '', static fn(): string => 'token', null, static fn(): string => 'token'))->resolve($ref, $role), 'now' => static fn(): int => Fixtures::NOW * 1000, 'logger' => Fixtures::logger()]);
                self::assertNotNull($signer);
                self::assertSame(1, preg_match("/live key [a-z2-7]{16} \\({$vault}\\)/", $signer->startupLine()), "{$vault} {$algorithm}");
                $answer = $signer->handle(Fixtures::request('sgr_01JE0000000000000000000042'));
                self::assertSame('signed', $answer['status'], "{$vault} {$algorithm}");
                self::assertTrue(Signatures::verifyDocument(Vectors::key($name)['publicKey'], 'inapp-message', Fixtures::document(), $answer['signatures'][0][0]), "{$vault} {$algorithm}");
                // Down: not a refusal, nothing is answered
                $fake->failures = 1;
                try {
                    $signer->handle(Fixtures::request('sgr_01JE0000000000000000000043'));
                    self::fail('no error');
                } catch (SigningUnavailableException) {
                }
                // An answer that isn't this key's signature never leaves the signer
                $fake->signer = static fn(string $message): string => 'azure-kv' === $vault || 'ed25519' === $algorithm ? str_repeat("\1", 64) : Signatures::ecdsaRawToDer(str_repeat("\1", 64));
                try {
                    $signer->handle(Fixtures::request('sgr_01JE0000000000000000000044'));
                    self::fail('no error');
                } catch (SigningUnavailableException) {
                }
            }
        }
    }

    public function testAVaultKeyNotInPublicKeysStopsTheStart(): void
    {
        $fake = new FakeVault('gcp-kms', self::references()['gcp-kms'], Vectors::key('ed25519 live key 1')['publicKey']);
        try {
            new Clikgate(['apiKey' => 'cg_live_v', 'logger' => Fixtures::logger(), 'httpClient' => new Psr18Bridge($fake), 'signing' => ['env' => ['GOOGLE_APPLICATION_CREDENTIALS' => ''], 'key' => self::references()['gcp-kms'], 'rules' => ['public_keys' => [Fixtures::publicText('ed25519 live key 2')]], 'vault' => static fn(string $ref, string $role) => (new Resolver($fake, [], static fn(): int => 0, static fn(string $p): string => '', static fn(): string => 'token'))->resolve($ref, $role)]]);
            self::fail('no error');
        } catch (ConfigurationException $e) {
            self::assertSame('signing_key_not_listed', $e->getErrorCode());
        }
        try {
            new Clikgate(['apiKey' => 'cg_live_v', 'logger' => Fixtures::logger(), 'signing' => ['env' => [], 'key' => 'gcp-kms://projects/x', 'vault' => static fn() => throw new \RuntimeException('down')]]);
            self::fail('no error');
        } catch (ConfigurationException $e) {
            self::assertSame('signing_vault_unavailable', $e->getErrorCode());
        }
    }

    public function testApprovalByCallbackByWebhookAndByLinksWithTheReviewPage(): void
    {
        $now = Fixtures::NOW;
        $base = ['key' => Fixtures::secret('ed25519 live key 1'), 'env' => ['APPROVAL_SECRET' => 'shh', 'APPROVAL_SLACK' => 'https://hooks.slack.example/T1'], 'now' => static function () use (&$now): int {
            return $now * 1000;
        }, 'logger' => Fixtures::logger()];
        $request = Fixtures::request('sgr_01JE0000000000000000000045');

        // A callback in your own code, which answers with the ready answers for exactly these documents
        $decision = new \ArrayObject(['answer' => 'pending']);
        $signer = Signer::create($base + ['rules' => ['mode' => 'approval'], 'approve' => static function (ApprovalRequest $view) use ($decision): array|string {
            self::assertSame(64, \strlen($view->documentsSha256));
            self::assertSame($view->documentsSha256, $view['documents_sha256']);

            return match ($decision['answer']) {
                'approved' => $view->approve($view->documentsSha256, 'Tunde'),
                'refused' => $view->refuse($view->documentsSha256, 'Tunde'),
                default => (string) $decision['answer'],
            };
        }]);
        self::assertNotNull($signer);
        $held = $signer->handle($request);
        self::assertSame('held', $held['status']);
        // A bare word names no documents: it counts for nothing
        $decision['answer'] = 'approved_as_a_bare_word';
        self::assertSame('held', $signer->handle($request)['status']);
        $decision['answer'] = 'approved';
        self::assertSame('signed', $signer->handle(array_merge($request, ['signer_state' => $held['signer_state']]))['status']);
        $decision['answer'] = 'refused';
        self::assertSame('refused_by_approver', $signer->handle($request)['reasons'][0]['code']);

        // A webhook, signed with your secret
        $http = new FakeHttp(static function (string $method, string $url, array $headers, ?string $body): HttpResponse {
            self::assertSame(Approval::webhookSignature((string) $body, 'shh', Fixtures::NOW), $headers['Clikgate-Signing-Signature'] ?? null);
            $sent = json_decode((string) $body, true);

            return new HttpResponse(200, (string) json_encode(['decision' => 'approved', 'documents_sha256' => $sent['request']['documents_sha256'], 'approver' => 'tunde@payease.com']));
        });
        $signer = Signer::create($base + ['rules' => RulesFile::parse("mode: approval\napproval:\n  webhook:\n    url: https://admin.payease.example/approvals\n    secret_env: APPROVAL_SECRET\n"), 'http' => $http]);
        self::assertSame('signed', $signer?->handle($request)['status']);

        // Links: the review page shows the message, and its form hands a decision to Clikgate
        $fake = new FakeClikgate([Fixtures::publicText('ed25519 live key 1')], [$request], static fn(): int => Fixtures::NOW);
        $slack = new FakeHttp(static fn(): HttpResponse => new HttpResponse(200, 'ok'));
        $signer = Signer::create($base + ['rules' => RulesFile::parse("mode: approval\napproval:\n  links:\n    base_url: https://admin.payease.example/clikgate/approvals\n    slack_webhook_env: APPROVAL_SLACK\n"), 'http' => $slack]);
        self::assertNotNull($signer);
        $held = $signer->handle($request);
        self::assertSame(['held', 300], [$held['status'], $held['hold']['retry_after']]);
        $sent = json_decode((string) $slack->calls[0][3], true);
        self::assertIsArray($sent);
        self::assertSame(1, preg_match('#Review it: (https://admin\.payease\.example/clikgate/approvals\?token=\S+)#', (string) $sent['text'], $m));
        $api = new HttpApi('cg_live_review', 'https://api.clikgate.com', $fake, 'tests');
        $page = new ApprovalPage($signer, $api);
        $url = substr($m[1], \strlen('https://admin.payease.example'));
        $shown = $page->handle('GET', $url);
        self::assertSame(200, $shown->status);
        self::assertStringContainsString('Fund your wallet', $shown->body);
        self::assertSame('no-referrer', $shown->headers['Referrer-Policy']);
        parse_str((string) parse_url($m[1], \PHP_URL_QUERY), $query);
        $posted = $page->handle('POST', '/clikgate/approvals', http_build_query(['token' => $query['token'], 'decision' => 'approved', 'approver' => 'Tunde']));
        self::assertSame([200, 'Approved'], [$posted->status, 1 === preg_match('#<h1>(\w+)</h1>#', $posted->body, $h) ? $h[1] : null]);
        // Clikgate offers the request again with the decision; now it is signed
        $offered = $fake->state['requests']['sgr_01JE0000000000000000000045']['request'];
        $offered['signer_state'] = $held['signer_state'];
        self::assertSame('signed', $signer->handle($offered)['status']);
        // The same decision for other content counts for nothing
        $other = $offered;
        $other['documents'] = [Fixtures::document('live', 2)];
        self::assertSame('held', $signer->handle($other)['status']);
        // Past the timeout the request is refused
        $now += 73 * 3600;
        self::assertSame('approval_timed_out', $signer->handle(array_merge(Fixtures::request('sgr_01JE0000000000000000000045', 'live', null, $now), ['signer_state' => $held['signer_state']]))['reasons'][0]['code']);
    }
}
