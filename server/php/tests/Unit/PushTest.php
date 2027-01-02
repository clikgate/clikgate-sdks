<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Enum\EventType;
use Clikgate\Enum\PushProvider;
use Clikgate\ErrorContext;
use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\NotFoundException;
use Clikgate\Model\PushCredential;
use Clikgate\Webhooks;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;

final class PushTest extends TestCase
{
    private const KEY = 'cg_test_unit000000000000';
    private const SECRET = 'whsec_unit_push';
    private const APP = 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP';
    private const P8 = "-----BEGIN PRIVATE KEY-----\nPUSHSECRETP8KEYTEXT000\n-----END PRIVATE KEY-----";
    private const ACCOUNT_SECRET = 'SERVICEACCOUNTSECRETKEY';
    private const TOKEN = 'fcm-test-device-token-7Hq2KxP0aZ';

    /** @param list<array{int, mixed}> $answers */
    private static function http(array $answers): RecordingClient
    {
        return new RecordingClient(static function () use (&$answers): ResponseInterface {
            [$status, $body] = array_shift($answers) ?? [200, []];

            return 204 === $status
                ? new Response(204)
                : new Response($status, ['Content-Type' => 'application/json'], json_encode($body, \JSON_THROW_ON_ERROR));
        });
    }

    /** @param array<string, mixed> $extra */
    private static function client(RecordingClient $http, array $extra = []): Clikgate
    {
        return new Clikgate(['apiKey' => self::KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false, 'maxRetries' => 0] + $extra);
    }

    /** @return array<string, mixed> */
    private static function credential(string $provider = 'apns', string $status = 'untested'): array
    {
        return [
            'id' => 'pcr_1', 'object' => 'push_credential', 'app_id' => self::APP, 'provider' => $provider, 'status' => $status,
            'apns_key_id' => 'ABC123DEFG', 'apns_team_id' => 'DEF123GHIJ', 'apns_topic' => 'com.shop.app', 'apns_environment' => 'production',
            'fcm_project_id' => null, 'fcm_client_email' => null, 'last_tested_at' => null, 'last_error' => null,
            'created_at' => '2026-10-26T11:00:00Z', 'updated_at' => '2026-10-26T11:00:00Z', 'livemode' => false, 'added_later' => 'kept',
        ];
    }

    public function testGetSendingStatusParsesEveryFieldAndSendsNoKey(): void
    {
        $http = self::http([[200, [
            'object' => 'push_sending_status', 'app_id' => self::APP, 'clikgate_sends' => true, 'uninstall_checks' => false,
            'credentials' => [['provider' => 'fcm', 'status' => 'valid'], ['provider' => 'a_provider_added_later', 'status' => 'untested']],
            'can_turn_on' => true, 'devices_with_token' => 1204, 'tokens_delete_at' => null,
            'last_7_days' => ['delivered' => 3810, 'failed' => 22, 'pending' => 3, 'opened' => 640], 'livemode' => false, 'new_field' => 1,
        ]]]);
        $status = self::client($http)->push->getSendingStatus(self::APP);
        self::assertSame('GET', $http->requests[0]->getMethod());
        self::assertSame('/v1/apps/' . self::APP . '/push-sending', $http->requests[0]->getUri()->getPath());
        self::assertSame('', $http->requests[0]->getHeaderLine('Idempotency-Key'));
        self::assertSame('push_sending_status', $status->object);
        self::assertSame(self::APP, $status->appId);
        self::assertTrue($status->clikgateSends);
        self::assertFalse($status->uninstallChecks);
        self::assertSame(['fcm', 'a_provider_added_later'], \array_map(static fn($c): string => $c->provider, $status->credentials));
        self::assertSame('valid', $status->credentials[0]->status);
        self::assertTrue($status->canTurnOn);
        self::assertSame(1204, $status->devicesWithToken);
        self::assertNull($status->tokensDeleteAt);
        self::assertSame(3810, $status->last7Days->delivered);
        self::assertSame(22, $status->last7Days->failed);
        self::assertSame(3, $status->last7Days->pending);
        self::assertSame(640, $status->last7Days->opened);
        self::assertSame(1, $status['new_field']);
    }

    public function testUpdateSendingSendsOnlyTheSwitchAndReturnsTheStoredSettings(): void
    {
        $app = ['id' => self::APP, 'object' => 'app', 'sdk_settings' => ['uninstall_tracking' => ['enabled' => false], 'push_sending' => ['clikgate_sends' => true, 'stored_later' => 'x']]];
        $http = self::http([[200, $app], [200, $app]]);
        $push = self::client($http)->push;
        $settings = $push->updateSending(self::APP, ['clikgateSends' => true]);
        $push->updateSending(self::APP, ['clikgateSends' => false], ['idempotencyKey' => 'my-key']);
        self::assertTrue($settings->clikgateSends);
        self::assertSame('x', $settings['stored_later']);
        self::assertSame(['PATCH', 'PATCH'], \array_map(static fn($r): string => $r->getMethod(), $http->requests));
        self::assertSame('/v1/apps/' . self::APP . '/sdk-settings', $http->requests[0]->getUri()->getPath());
        self::assertSame([['push_sending' => ['clikgate_sends' => true]], ['push_sending' => ['clikgate_sends' => false]]], $http->bodies());
        $keys = $http->headers('Idempotency-Key');
        self::assertMatchesRegularExpression('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/', $keys[0]);
        self::assertSame('my-key', $keys[1]);
    }

    public function testSetApnsCredentialsPutsTheKeyWithoutAnIdempotencyKey(): void
    {
        $http = self::http([[200, self::credential()], [200, self::credential()]]);
        $push = self::client($http)->push;
        $credential = $push->setApnsCredentials(self::APP, ['keyId' => 'ABC123DEFG', 'teamId' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => self::P8]);
        $push->setApnsCredentials(self::APP, ['keyId' => 'ABC123DEFG', 'teamId' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => self::P8, 'environment' => 'sandbox']);
        self::assertSame('PUT', $http->requests[0]->getMethod());
        self::assertSame('/v1/apps/' . self::APP . '/push-credentials/apns', $http->requests[0]->getUri()->getPath());
        self::assertSame([
            ['key_id' => 'ABC123DEFG', 'team_id' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => self::P8],
            ['key_id' => 'ABC123DEFG', 'team_id' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => self::P8, 'environment' => 'sandbox'],
        ], $http->bodies());
        self::assertSame(['', ''], $http->headers('Idempotency-Key'));
        self::assertInstanceOf(PushCredential::class, $credential);
        self::assertSame('pcr_1', $credential->id);
        self::assertSame(PushProvider::Apns, $credential->provider);
        self::assertSame('untested', $credential->status);
        self::assertSame('ABC123DEFG', $credential->apnsKeyId);
        self::assertSame('DEF123GHIJ', $credential->apnsTeamId);
        self::assertSame('com.shop.app', $credential->apnsTopic);
        self::assertSame('production', $credential->apnsEnvironment);
        self::assertNull($credential->fcmProjectId);
        self::assertSame('2026-10-26T11:00:00Z', $credential->createdAt);
        self::assertSame('kept', $credential['added_later']);
    }

    public function testSetFcmCredentialsSendsTheServiceAccountAsGiven(): void
    {
        $account = ['type' => 'service_account', 'project_id' => 'shop-prod', 'private_key' => self::ACCOUNT_SECRET, 'client_email' => 'clikgate@shop-prod.iam.gserviceaccount.com'];
        $text = json_encode($account, \JSON_THROW_ON_ERROR);
        $answer = ['provider' => 'fcm', 'fcm_project_id' => 'shop-prod', 'fcm_client_email' => 'clikgate@shop-prod.iam.gserviceaccount.com'] + self::credential('fcm');
        $http = self::http([[200, $answer], [200, $answer]]);
        $push = self::client($http)->push;
        $credential = $push->setFcmCredentials(self::APP, ['projectId' => 'shop-prod', 'serviceAccountJson' => $account]);
        $push->setFcmCredentials(self::APP, ['projectId' => 'shop-prod', 'serviceAccountJson' => $text]);
        self::assertSame('/v1/apps/' . self::APP . '/push-credentials/fcm', $http->requests[0]->getUri()->getPath());
        self::assertSame([
            ['project_id' => 'shop-prod', 'service_account_json' => $account],
            ['project_id' => 'shop-prod', 'service_account_json' => $text],
        ], $http->bodies());
        self::assertSame(['', ''], $http->headers('Idempotency-Key'));
        self::assertSame('fcm', $credential->provider);
        self::assertSame('shop-prod', $credential->fcmProjectId);
        self::assertSame('clikgate@shop-prod.iam.gserviceaccount.com', $credential->fcmClientEmail);
    }

    public function testListAndDeleteCredentials(): void
    {
        $http = self::http([[200, ['object' => 'list', 'data' => [self::credential(), self::credential('fcm', 'invalid')]]], [204, null]]);
        $push = self::client($http)->push;
        $list = $push->listCredentials(self::APP);
        $push->deleteCredentials(self::APP, PushProvider::Fcm);
        self::assertSame('list', $list->object);
        self::assertSame(['apns', 'fcm'], \array_map(static fn(PushCredential $c): string => $c->provider, $list->data));
        self::assertSame('invalid', $list->data[1]->status);
        self::assertSame('GET', $http->requests[0]->getMethod());
        self::assertSame('/v1/apps/' . self::APP . '/push-credentials', $http->requests[0]->getUri()->getPath());
        self::assertSame('', $http->requests[0]->getHeaderLine('Idempotency-Key'));
        self::assertSame('DELETE', $http->requests[1]->getMethod());
        self::assertSame('/v1/apps/' . self::APP . '/push-credentials/fcm', $http->requests[1]->getUri()->getPath());
        self::assertSame('', (string) $http->requests[1]->getBody());
        self::assertSame('', $http->requests[1]->getHeaderLine('Idempotency-Key'));
    }

    public function testDeleteCredentialsEncodesTheProviderAndMapsNotFound(): void
    {
        $http = self::http([[404, ['error' => ['type' => 'not_found', 'code' => 'resource_missing', 'message' => 'No such push key.']]]]);
        try {
            self::client($http)->push->deleteCredentials(self::APP, 'a/b');
            self::fail('expected NotFoundException');
        } catch (NotFoundException $e) {
            self::assertSame(404, $e->getHttpStatus());
        }
        self::assertSame('/v1/apps/' . self::APP . '/push-credentials/a%2Fb', $http->requests[0]->getUri()->getPath());
    }

    public function testTestCredentialsSendsTheTokenOnceAndParsesTheAnswer(): void
    {
        $answer = ['object' => 'push_test_result', 'provider' => 'fcm', 'result' => 'a_result_added_later', 'http_status' => 200, 'provider_reason' => null, 'latency_ms' => 182, 'livemode' => false];
        $http = self::http([[200, $answer], [200, $answer]]);
        $push = self::client($http)->push;
        $result = $push->testCredentials(self::APP, ['provider' => PushProvider::Fcm, 'token' => self::TOKEN]);
        $push->testCredentials(self::APP, ['provider' => PushProvider::Fcm, 'token' => self::TOKEN, 'validateOnly' => true]);
        self::assertSame('POST', $http->requests[0]->getMethod());
        self::assertSame('/v1/apps/' . self::APP . '/push-credentials/test', $http->requests[0]->getUri()->getPath());
        self::assertSame([
            ['provider' => 'fcm', 'token' => self::TOKEN],
            ['provider' => 'fcm', 'token' => self::TOKEN, 'validate_only' => true],
        ], $http->bodies());
        self::assertNotSame('', $http->requests[0]->getHeaderLine('Idempotency-Key'));
        self::assertSame('push_test_result', $result->object);
        self::assertSame('fcm', $result->provider);
        self::assertSame('a_result_added_later', $result->result);
        self::assertSame(200, $result->httpStatus);
        self::assertNull($result->providerReason);
        self::assertSame(182, $result->latencyMs);
    }

    public function testFlowPushResults(): void
    {
        $answer = ['object' => 'list', 'flow_id' => 'flw_1', 'data' => [
            ['step_id' => 'stp_push_1', 'delivered' => 10, 'failed' => 2, 'pending' => 1, 'opened' => 4, 'failed_by_reason' => ['unregistered' => 1, 'a_reason_added_later' => 1]],
            ['step_id' => 'stp_push_2', 'delivered' => 0, 'failed' => 0, 'pending' => 0, 'opened' => 0, 'failed_by_reason' => []],
        ]];
        $http = self::http([[200, $answer], [200, $answer]]);
        $flows = self::client($http)->flows;
        $results = $flows->pushResults('flw_1');
        $flows->pushResults('flw_1', ['stepId' => 'stp_push_2']);
        self::assertSame('/v1/flows/flw_1/push-results', $http->requests[0]->getUri()->getPath());
        self::assertSame('', $http->requests[0]->getUri()->getQuery());
        self::assertSame('step_id=stp_push_2', $http->requests[1]->getUri()->getQuery());
        self::assertSame('', $http->requests[1]->getHeaderLine('Idempotency-Key'));
        self::assertSame('flw_1', $results->flowId);
        self::assertSame('stp_push_1', $results->data[0]->stepId);
        self::assertSame(10, $results->data[0]->delivered);
        self::assertSame(2, $results->data[0]->failed);
        self::assertSame(1, $results->data[0]->pending);
        self::assertSame(4, $results->data[0]->opened);
        self::assertSame(['unregistered' => 1, 'a_reason_added_later' => 1], $results->data[0]->failedByReason);
        self::assertSame([], $results->data[1]->failedByReason);
        // an empty map stays {} on the wire
        self::assertStringContainsString('"failed_by_reason":{}', json_encode($results, \JSON_THROW_ON_ERROR));
    }

    public function testLocalChecksSendNothingAndNeverNameTheSecrets(): void
    {
        $http = self::http([]);
        $client = self::client($http);
        $push = $client->push;
        $apns = ['keyId' => 'ABC123DEFG', 'teamId' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => self::P8];
        $fcm = ['projectId' => 'shop-prod', 'serviceAccountJson' => '{"private_key":"' . self::ACCOUNT_SECRET . '"}'];
        $test = ['provider' => 'fcm', 'token' => self::TOKEN];
        $cases = [
            ['app_id', static fn() => $push->getSendingStatus('')],
            ['app_id', static fn() => $push->updateSending('', ['clikgateSends' => true])],
            ['settings', static fn() => $push->updateSending(self::APP, [])],
            ['settings', static fn() => $push->updateSending(self::APP, ['clikgateSends' => null])],
            ['clikgate_sends', static fn() => $push->updateSending(self::APP, ['clikgateSends' => 'yes'])], // @phpstan-ignore argument.type
            ['app_id', static fn() => $push->setApnsCredentials('', $apns)],
            ['key_id', static fn() => $push->setApnsCredentials(self::APP, ['keyId' => ''] + $apns)],
            ['team_id', static fn() => $push->setApnsCredentials(self::APP, ['teamId' => ''] + $apns)],
            ['topic', static fn() => $push->setApnsCredentials(self::APP, ['topic' => ''] + $apns)],
            ['p8', static fn() => $push->setApnsCredentials(self::APP, ['p8' => ''] + $apns)],
            ['environment', static fn() => $push->setApnsCredentials(self::APP, ['environment' => ''] + $apns)],
            ['project_id', static fn() => $push->setFcmCredentials(self::APP, ['projectId' => ''] + $fcm)],
            ['service_account_json', static fn() => $push->setFcmCredentials(self::APP, ['serviceAccountJson' => ''] + $fcm)],
            ['service_account_json', static fn() => $push->setFcmCredentials(self::APP, ['serviceAccountJson' => []] + $fcm)],
            ['app_id', static fn() => $push->listCredentials('')],
            ['provider', static fn() => $push->deleteCredentials(self::APP, '')],
            ['app_id', static fn() => $push->deleteCredentials('', 'fcm')],
            ['provider', static fn() => $push->testCredentials(self::APP, ['provider' => ''] + $test)],
            ['token', static fn() => $push->testCredentials(self::APP, ['token' => ''] + $test)],
            ['validate_only', static fn() => $push->testCredentials(self::APP, ['validateOnly' => 'yes'] + $test)], // @phpstan-ignore argument.type
            ['flow_id', static fn() => $client->flows->pushResults('')],
            ['step_id', static fn() => $client->flows->pushResults('flw_1', ['stepId' => ''])],
        ];
        foreach ($cases as [$param, $call]) {
            try {
                $call();
                self::fail("expected invalid_argument on {$param}");
            } catch (InvalidRequestException $e) {
                self::assertSame('invalid_argument', $e->getErrorCode());
                self::assertSame($param, $e->getParam());
                self::assertNull($e->getHttpStatus());
                foreach (['PUSHSECRETP8KEYTEXT', self::ACCOUNT_SECRET, self::TOKEN] as $secret) {
                    self::assertStringNotContainsString($secret, $e->getMessage());
                }
            }
        }
        self::assertSame([], $http->requests);
    }

    public function testApiErrorsAndLogsNeverCarryTheSecrets(): void
    {
        $logger = new RecordingLogger();
        $errors = [];
        $answers = [
            [422, ['error' => ['type' => 'invalid_request', 'code' => 'invalid_apns_key', 'message' => 'The key could not be read.', 'param' => 'p8']]],
            [422, ['error' => ['type' => 'invalid_request', 'code' => 'invalid_service_account', 'message' => 'The service account could not be used.', 'param' => 'service_account_json']]],
            [400, ['error' => ['type' => 'invalid_request', 'code' => 'validate_only_not_supported', 'message' => 'validate_only works with fcm only.', 'param' => 'validate_only']]],
            [400, ['error' => ['type' => 'invalid_request', 'code' => 'push_credentials_missing', 'message' => 'Upload a push key first.', 'param' => 'push_sending.clikgate_sends']]],
        ];
        $client = self::client(self::http($answers), ['logger' => $logger, 'onError' => static function (ClikgateException $e, ErrorContext $ctx) use (&$errors): void {
            $errors[] = json_encode([$e->getMessage(), (array) $ctx]);
        }]);
        $calls = [
            ['invalid_apns_key', 'p8', static fn() => $client->push->setApnsCredentials(self::APP, ['keyId' => 'ABC123DEFG', 'teamId' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => self::P8])],
            ['invalid_service_account', 'service_account_json', static fn() => $client->push->setFcmCredentials(self::APP, ['projectId' => 'shop-prod', 'serviceAccountJson' => ['private_key' => self::ACCOUNT_SECRET]])],
            ['validate_only_not_supported', 'validate_only', static fn() => $client->push->testCredentials(self::APP, ['provider' => 'apns', 'token' => self::TOKEN, 'validateOnly' => true])],
            ['push_credentials_missing', 'push_sending.clikgate_sends', static fn() => $client->push->updateSending(self::APP, ['clikgateSends' => true])],
        ];
        foreach ($calls as [$code, $param, $call]) {
            try {
                $call();
                self::fail("expected {$code}");
            } catch (InvalidRequestException $e) {
                self::assertSame($code, $e->getErrorCode());
                self::assertSame($param, $e->getParam());
                foreach (['PUSHSECRETP8KEYTEXT', self::ACCOUNT_SECRET, self::TOKEN] as $secret) {
                    self::assertStringNotContainsString($secret, $e->getMessage());
                }
            }
        }
        $lines = \array_map(static fn(array $l): string => $l[1], $logger->lines);
        foreach ([...$lines, ...$errors] as $line) {
            foreach (['PUSHSECRETP8KEYTEXT', self::ACCOUNT_SECRET, self::TOKEN] as $secret) {
                self::assertStringNotContainsString($secret, (string) $line);
            }
        }
    }

    public function testAsPushCredentialMatchesOnlyItsEvent(): void
    {
        $object = self::credential('apns', 'invalid');
        $object['last_error'] = 'InvalidProviderToken';
        $body = json_encode(['id' => 'evt_1', 'object' => 'event', 'type' => 'app.push_credentials_invalid', 'api_version' => '2026-10-01', 'created_at' => '2026-10-26T12:00:00Z', 'organization_id' => 'org_1', 'livemode' => false, 'data' => ['object' => $object, 'previous_attributes' => null, 'provider_reason' => 'InvalidProviderToken', 'http_status' => 403]], \JSON_THROW_ON_ERROR);
        $event = self::verify($body);
        self::assertSame(EventType::AppPushCredentialsInvalid, $event->type);
        $credential = $event->asPushCredential();
        self::assertNotNull($credential);
        self::assertSame('invalid', $credential->status);
        self::assertSame('InvalidProviderToken', $credential->lastError);
        self::assertSame('InvalidProviderToken', $event->data['provider_reason']);
        self::assertSame(403, $event->data['http_status']);

        $other = json_encode(['id' => 'evt_2', 'object' => 'event', 'type' => 'app.reengaged', 'api_version' => '2026-10-01', 'created_at' => '2026-10-26T12:00:00Z', 'organization_id' => 'org_1', 'livemode' => false, 'data' => ['object' => ['object' => 'install', 'id' => 'ins_1'], 'previous_attributes' => null]], \JSON_THROW_ON_ERROR);
        self::assertNull(self::verify($other)->asPushCredential());
    }

    private static function verify(string $body): \Clikgate\Model\WebhookEvent
    {
        $t = 1_793_016_000;

        return Webhooks::verify($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", self::SECRET), self::SECRET, 300, $t);
    }
}
