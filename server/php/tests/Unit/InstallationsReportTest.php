<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Enum\EventType;
use Clikgate\Enum\PushResult;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\PrivateModeFieldRejectedException;
use Clikgate\Http\Clock;
use Clikgate\Installations;
use Clikgate\Webhooks;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;

final class InstallationsReportTest extends TestCase
{
    private const KEY = 'cg_test_unit000000000000';
    private const SECRET = 'whsec_unit_installations';
    private const APP = 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP';
    private const INSTALLATION = '6a1f0c2e-0000-4000-8000-000000000001';
    private const CUSTOMER_ID = 'CUS-CART-secret';
    private const NOW_MS = 1_793_016_000_000;

    /** @param list<array{int, mixed}> $answers */
    private static function http(array $answers): RecordingClient
    {
        return new RecordingClient(static function () use (&$answers): ResponseInterface {
            [$status, $body] = array_shift($answers) ?? [200, []];

            return new Response($status, ['Content-Type' => 'application/json'], json_encode($body, \JSON_THROW_ON_ERROR));
        });
    }

    /** @param array<string, mixed> $extra */
    private static function client(RecordingClient $http, array $extra = []): Clikgate
    {
        $clock = new class implements Clock {
            public function nowMs(): int
            {
                return InstallationsReportTest::nowMs();
            }

            public function sleepMs(int $ms): void {}
        };

        return new Clikgate(['apiKey' => self::KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false, 'maxRetries' => 0, 'clock' => $clock] + $extra);
    }

    public static function nowMs(): int
    {
        return self::NOW_MS;
    }

    /** @return array<string, mixed> */
    private static function outcomes(int $n, string $outcome = 'applied'): array
    {
        $results = [];
        for ($i = 0; $i < $n; ++$i) {
            $results[] = ['index' => $i, 'installation_id' => self::INSTALLATION, 'outcome' => $outcome];
        }

        return ['object' => 'push_results', 'results' => $results, 'livemode' => false];
    }

    public function testSingleReportsSendABatchOfOneAndReturnItsOutcome(): void
    {
        $http = self::http([[200, self::outcomes(1)], [200, self::outcomes(1, 'duplicate')], [200, self::outcomes(1)]]);
        $installations = self::client($http)->installations;
        $outcome = $installations->reportUninstalled(self::INSTALLATION, ['appId' => self::APP, 'provider' => 'apns', 'observedAt' => new \DateTimeImmutable('2026-10-26T12:58:00+01:00')]);
        self::assertSame(0, $outcome->index);
        self::assertSame('applied', $outcome->outcome);
        self::assertSame(self::INSTALLATION, $outcome->installationId);
        self::assertSame('duplicate', $installations->reportStillInstalled(self::INSTALLATION, ['appId' => self::APP, 'observedAt' => '2026-10-26T12:58:00+01:00', 'checkRequestId' => 'ucr_1'])->outcome);
        $installations->reportNoPushToken(self::INSTALLATION, ['appId' => self::APP, 'provider' => 'apns', 'checkRequestId' => 'ucr_1']);

        self::assertSame(['/v1/installations/push-results', '/v1/installations/push-results', '/v1/installations/push-results'], \array_map(static fn($r): string => $r->getUri()->getPath(), $http->requests));
        self::assertSame([
            ['results' => [['app_id' => self::APP, 'installation_id' => self::INSTALLATION, 'result' => 'unregistered', 'observed_at' => '2026-10-26T11:58:00Z', 'provider' => 'apns']]],
            // strings pass through unchanged
            ['results' => [['app_id' => self::APP, 'installation_id' => self::INSTALLATION, 'result' => 'still_installed', 'observed_at' => '2026-10-26T12:58:00+01:00', 'check_request_id' => 'ucr_1']]],
            // unset observedAt is the client clock's now; no_push_token never sends a provider
            ['results' => [['app_id' => self::APP, 'installation_id' => self::INSTALLATION, 'result' => 'no_push_token', 'observed_at' => '2026-10-26T12:00:00Z', 'check_request_id' => 'ucr_1']]],
        ], $http->bodies());
        $keys = $http->headers('Idempotency-Key');
        self::assertCount(3, array_unique($keys));
        self::assertMatchesRegularExpression('/^[0-9a-f-]{36}$/', $keys[0]);
    }

    public function testBatchSendsItemsInOrderAndKeepsUnknownOutcomes(): void
    {
        $answer = ['object' => 'push_results', 'results' => [
            ['index' => 0, 'installation_id' => self::INSTALLATION, 'outcome' => 'applied'],
            ['index' => 1, 'installation_id' => 'b2', 'outcome' => 'queued_for_review', 'note' => 'new'],
        ], 'livemode' => false, 'extra' => true];
        $http = self::http([[200, $answer]]);
        $results = self::client($http)->installations->reportPushResults([
            ['appId' => self::APP, 'installationId' => self::INSTALLATION, 'result' => 'unregistered', 'provider' => 'fcm'],
            ['appId' => self::APP, 'installationId' => 'b2', 'result' => 'a_result_added_later', 'observedAt' => '2026-10-26T11:00:00Z'],
        ]);
        self::assertSame('push_results', $results->object);
        self::assertSame(['applied', 'queued_for_review'], \array_map(static fn($r): string => $r->outcome, $results->results));
        self::assertTrue($results['extra']);
        self::assertSame([['results' => [
            ['app_id' => self::APP, 'installation_id' => self::INSTALLATION, 'result' => 'unregistered', 'observed_at' => '2026-10-26T12:00:00Z', 'provider' => 'fcm'],
            ['app_id' => self::APP, 'installation_id' => 'b2', 'result' => 'a_result_added_later', 'observed_at' => '2026-10-26T11:00:00Z'],
        ]]], $http->bodies());
    }

    public function testLocalChecksSendNothingAndNeverNameTheInstallation(): void
    {
        $http = self::http([]);
        $installations = self::client($http)->installations;
        $item = ['appId' => self::APP, 'installationId' => self::INSTALLATION, 'result' => 'unregistered'];
        $cases = [
            ['invalid_argument', 'items', null, static fn() => $installations->reportPushResults([])],
            ['invalid_argument', 'items', null, static fn() => $installations->reportPushResults('nope')],
            ['too_many_items', 'items', null, static fn() => $installations->reportPushResults(array_fill(0, 501, $item))],
            ['invalid_argument', 'installation_id', null, static fn() => $installations->reportUninstalled('', ['appId' => self::APP])],
            ['invalid_argument', 'app_id', null, static fn() => $installations->reportStillInstalled(self::INSTALLATION, ['appId' => ''])],
            ['invalid_argument', 'app_id', null, static fn() => $installations->reportNoPushToken(self::INSTALLATION, [])], // @phpstan-ignore argument.type
            ['invalid_argument', 'observed_at', null, static fn() => $installations->reportUninstalled(self::INSTALLATION, ['appId' => self::APP, 'observedAt' => 12])], // @phpstan-ignore argument.type
            ['invalid_argument', 'app_id', 1, static fn() => $installations->reportPushResults([$item, ['installationId' => self::INSTALLATION, 'result' => 'unregistered']])],
            ['invalid_argument', 'installation_id', 0, static fn() => $installations->reportPushResults([['appId' => self::APP, 'installationId' => '', 'result' => 'unregistered']])],
            ['invalid_argument', 'result', 0, static fn() => $installations->reportPushResults([['appId' => self::APP, 'installationId' => self::INSTALLATION]])],
            ['invalid_argument', 'items', 0, static fn() => $installations->reportPushResults([[self::INSTALLATION]])],
            ['invalid_argument', 'request_id', null, static fn() => $installations->getCheckRequest('')],
        ];
        foreach ($cases as [$code, $param, $index, $call]) {
            try {
                $call();
                self::fail("expected {$code} on {$param}");
            } catch (InvalidRequestException $e) {
                self::assertSame($code, $e->getErrorCode());
                self::assertSame($param, $e->getParam());
                self::assertSame($index, $e->getIndex());
                self::assertNull($e->getHttpStatus());
                self::assertStringNotContainsString(self::INSTALLATION, $e->getMessage());
            }
        }
        self::assertSame([], $http->requests);
    }

    public function testFiveHundredItemsGoInOneCall(): void
    {
        $http = self::http([[200, self::outcomes(500, 'duplicate')]]);
        $item = ['appId' => self::APP, 'installationId' => self::INSTALLATION, 'result' => 'unregistered'];
        $results = self::client($http)->installations->reportPushResults(array_fill(0, Installations::MAX_ITEMS, $item));
        self::assertCount(500, $results->results);
        self::assertCount(1, $http->requests);
    }

    public function testApiErrorsAndLogsNeverCarryTheInstallation(): void
    {
        $logger = new RecordingLogger();
        $error = ['error' => ['type' => 'invalid_request', 'code' => 'unknown_field', 'message' => 'This field is not accepted.', 'param' => 'results.0.token']];
        $http = self::http([[422, $error]]);
        $client = self::client($http, ['logger' => $logger]);
        try {
            $client->installations->reportUninstalled(self::INSTALLATION, ['appId' => self::APP]);
            self::fail('expected an error');
        } catch (InvalidRequestException $e) {
            self::assertSame('unknown_field', $e->getErrorCode());
            self::assertSame(422, $e->getHttpStatus());
            self::assertNull($e->getIndex());
            self::assertStringNotContainsString(self::INSTALLATION, $e->getMessage());
        }
        foreach ($logger->lines as [, $line]) {
            self::assertStringNotContainsString(self::INSTALLATION, $line);
        }
    }

    public function testGetCheckRequest(): void
    {
        $http = self::http([[200, [
            'object' => 'uninstall_check_request', 'id' => 'ucr_1', 'app_id' => self::APP, 'platform' => 'ios', 'status' => 'partly_answered', 'reason' => 'schedule',
            'sent_at' => '2026-10-26T10:00:00Z', 'respond_by' => '2026-10-27T10:00:00Z', 'installations_count' => 2, 'answered_count' => 1,
            'installations' => [['installation_id' => self::INSTALLATION, 'answered' => true, 'result' => 'unregistered'], ['installation_id' => 'b2', 'answered' => false, 'result' => null]],
            'livemode' => false,
        ]]]);
        $request = self::client($http)->installations->getCheckRequest('ucr_1');
        self::assertSame('GET', $http->requests[0]->getMethod());
        self::assertSame('/v1/uninstall-check-requests/ucr_1', $http->requests[0]->getUri()->getPath());
        self::assertSame('', $http->requests[0]->getHeaderLine('Idempotency-Key'));
        self::assertSame('partly_answered', $request->status);
        self::assertSame('schedule', $request->reason);
        self::assertSame(2, $request->installationsCount);
        self::assertSame(1, $request->answeredCount);
        self::assertSame('2026-10-27T10:00:00Z', $request->respondBy);
        self::assertTrue($request->installations[0]->answered);
        self::assertSame('unregistered', $request->installations[0]->result);
        self::assertFalse($request->installations[1]->answered);
        self::assertNull($request->installations[1]->result);
    }

    public function testApnsHelper(): void
    {
        self::assertSame(PushResult::Delivered, Installations::pushResultFromApns(200));
        self::assertSame(PushResult::Unregistered, Installations::pushResultFromApns(410, '{"reason":"Unregistered","timestamp":1793015880000}'));
        self::assertSame(PushResult::Unregistered, Installations::pushResultFromApns(410, ['reason' => 'Unregistered']));
        self::assertSame(PushResult::Other, Installations::pushResultFromApns(410, '{"reason":"ExpiredToken"}'));
        self::assertSame(PushResult::Other, Installations::pushResultFromApns(410, 'Unregistered'));
        self::assertSame(PushResult::Other, Installations::pushResultFromApns(410, null));
        self::assertSame(PushResult::Other, Installations::pushResultFromApns(410, '"Unregistered"'));
        self::assertSame(PushResult::Other, Installations::pushResultFromApns(400, '{"reason":"BadDeviceToken"}'));
        self::assertSame(PushResult::Other, Installations::pushResultFromApns(400, '{"reason":"DeviceTokenNotForTopic"}'));
        self::assertSame(PushResult::Other, Installations::pushResultFromApns(500, '{"reason":"Unregistered"}'));
    }

    public function testFcmHelper(): void
    {
        foreach ([null, ''] as $success) {
            self::assertSame(PushResult::Delivered, Installations::pushResultFromFcm($success));
        }
        foreach (['UNREGISTERED', 'unregistered', 'NOT_FOUND', 'not_found', 'messaging/registration-token-not-registered', 'registration-token-not-registered', ' Messaging/Registration-Token-Not-Registered '] as $code) {
            self::assertSame(PushResult::Unregistered, Installations::pushResultFromFcm($code), $code);
        }
        foreach (['INVALID_ARGUMENT', 'QUOTA_EXCEEDED', 'UNAVAILABLE', 'SENDER_ID_MISMATCH', 'messaging/invalid-argument'] as $code) {
            self::assertSame(PushResult::Other, Installations::pushResultFromFcm($code), $code);
        }
        self::assertSame(PushResult::Unregistered, Installations::pushResultFromFcm(['error' => ['code' => 404, 'status' => 'NOT_FOUND', 'details' => [['@type' => 'type.googleapis.com/google.firebase.fcm.v1.FcmError', 'errorCode' => 'UNREGISTERED']]]]));
        self::assertSame(PushResult::Unregistered, Installations::pushResultFromFcm(['error' => ['code' => 404, 'status' => 'NOT_FOUND']]));
        // the first errorCode wins over the status
        self::assertSame(PushResult::Other, Installations::pushResultFromFcm(['error' => ['status' => 'NOT_FOUND', 'details' => [['errorCode' => 'QUOTA_EXCEEDED']]]]));
        self::assertSame(PushResult::Other, Installations::pushResultFromFcm(['error' => ['code' => 500]]));
        self::assertSame(PushResult::Other, Installations::pushResultFromFcm([]));
        self::assertSame(PushResult::Other, Installations::pushResultFromFcm(['error' => 'UNREGISTERED']));
    }

    public function testCartEvents(): void
    {
        $logger = new RecordingLogger();
        $answer = ['object' => 'cart_events', 'accepted' => 1, 'duplicates' => 1, 'dropped' => 0, 'not_stored' => null, 'livemode' => false];
        $http = self::http([[200, $answer], [200, ['not_stored' => 'a_reason_added_later'] + $answer]]);
        $carts = self::client($http, ['logger' => $logger])->carts;
        $result = $carts->reportEvents(['customerId' => self::CUSTOMER_ID, 'events' => [
            ['eventId' => 'cart-7f3a9c21', 'type' => 'add_to_cart', 'productId' => 'sku_123', 'quantity' => 2, 'unitAmountMinor' => 450000, 'currency' => 'NGN', 'occurredAt' => new \DateTimeImmutable('2026-10-26T11:30:00.250Z')],
            ['eventId' => 'cart-7f3a9c22', 'type' => 'checkout_started', 'productId' => null],
        ]]);
        self::assertSame(1, $result->accepted);
        self::assertSame(1, $result->duplicates);
        self::assertSame(0, $result->dropped);
        self::assertNull($result->notStored);
        $consent = ['analytics' => 'granted', 'attribution' => 'granted', 'ad_user_data' => 'denied', 'ad_personalization' => 'denied'];
        self::assertSame('a_reason_added_later', $carts->reportEvents(['clickId' => 'clk_1', 'consent' => $consent, 'events' => [['eventId' => 'cart-viewed-001', 'type' => 'cart_viewed', 'occurredAt' => '2026-10-26T12:30:00+01:00']]])->notStored);
        self::assertSame([
            ['customer_id' => self::CUSTOMER_ID, 'events' => [
                ['event_id' => 'cart-7f3a9c21', 'type' => 'add_to_cart', 'product_id' => 'sku_123', 'quantity' => 2, 'unit_amount_minor' => 450000, 'currency' => 'NGN', 'occurred_at' => '2026-10-26T11:30:00.250Z'],
                ['event_id' => 'cart-7f3a9c22', 'type' => 'checkout_started', 'occurred_at' => '2026-10-26T12:00:00Z'],
            ]],
            ['click_id' => 'clk_1', 'consent' => $consent, 'events' => [['event_id' => 'cart-viewed-001', 'type' => 'cart_viewed', 'occurred_at' => '2026-10-26T12:30:00+01:00']]],
        ], $http->bodies());
        self::assertSame('/v1/carts/events', $http->requests[0]->getUri()->getPath());
        self::assertNotSame('', $http->requests[0]->getHeaderLine('Idempotency-Key'));
        foreach ($logger->lines as [, $line]) {
            self::assertStringNotContainsString(self::CUSTOMER_ID, $line);
        }
    }

    public function testCartEventsLocalChecksAndPrivateModeRefusal(): void
    {
        $error = ['error' => ['type' => 'invalid_request', 'code' => 'private_mode_field_rejected', 'message' => 'customer_id is not accepted in private mode.', 'param' => 'customer_id']];
        $http = self::http([[422, $error]]);
        $carts = self::client($http)->carts;
        foreach ([['customerId' => self::CUSTOMER_ID, 'events' => []], ['customerId' => self::CUSTOMER_ID]] as $params) {
            try {
                $carts->reportEvents($params); // @phpstan-ignore argument.type
                self::fail('expected invalid_argument');
            } catch (InvalidRequestException $e) {
                self::assertSame('invalid_argument', $e->getErrorCode());
                self::assertSame('events', $e->getParam());
                self::assertStringNotContainsString(self::CUSTOMER_ID, $e->getMessage());
            }
        }
        try {
            $carts->reportEvents(['events' => [['eventId' => 'cart-1', 'type' => 'cart_viewed', 'occurredAt' => 5]]]); // @phpstan-ignore argument.type
            self::fail('expected invalid_argument');
        } catch (InvalidRequestException $e) {
            self::assertSame('occurred_at', $e->getParam());
            self::assertSame(0, $e->getIndex());
        }
        self::assertSame([], $http->requests);
        try {
            $carts->reportEvents(['customerId' => self::CUSTOMER_ID, 'events' => [['eventId' => 'cart-7f3a9c21', 'type' => 'cart_viewed']]]);
            self::fail('expected the 422');
        } catch (PrivateModeFieldRejectedException $e) {
            self::assertSame('customer_id', $e->getField());
            self::assertSame(422, $e->getHttpStatus());
        }
    }

    public function testUninstallCheckRequestEventIsTyped(): void
    {
        $t = 1_793_016_000;
        $verify = static function (string $type, array $object) use ($t) {
            $body = json_encode(['id' => 'evt_1', 'object' => 'event', 'type' => $type, 'api_version' => '2026-10-01', 'created_at' => '2026-10-26T12:00:00Z', 'organization_id' => 'org_1', 'livemode' => false, 'data' => ['object' => $object, 'previous_attributes' => null]], \JSON_THROW_ON_ERROR);

            return Webhooks::verify($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", self::SECRET), self::SECRET, 300, $t);
        };
        $event = $verify(EventType::InstallationUninstallCheckRequested, [
            'object' => 'uninstall_check_request', 'id' => 'ucr_1', 'app_id' => self::APP, 'platform' => 'android', 'respond_by' => '2026-10-27T12:00:00Z',
            'installations' => [['installation_id' => self::INSTALLATION], ['installation_id' => 'b2']], 'extra' => 'kept',
        ]);
        $request = $event->asUninstallCheckRequest();
        self::assertNotNull($request);
        self::assertSame('ucr_1', $request->id);
        self::assertSame('android', $request->platform);
        self::assertSame([self::INSTALLATION, 'b2'], \array_map(static fn($i): string => $i->installationId, $request->installations));
        self::assertNull($request->installations[0]->answered);
        self::assertNull($request->status);
        self::assertNull($request->installationsCount);
        self::assertSame('kept', $request['extra']);
        $wire = $request->toArray();
        foreach (['status', 'reason', 'sent_at', 'installations_count', 'answered_count'] as $field) {
            self::assertArrayHasKey($field, $wire);
            self::assertNull($wire[$field]);
        }
        self::assertNull($event->asInstall());
        self::assertTrue(EventType::isKnown('installation.uninstall_check_requested'));

        $uninstalled = $verify(EventType::InstallUninstalled, ['object' => 'install', 'id' => 'ins_1', 'app_id' => self::APP, 'installation_id' => self::INSTALLATION, 'uninstall_status' => 'uninstalled', 'uninstall_source' => 'server_report']);
        self::assertNull($uninstalled->asUninstallCheckRequest());
        self::assertSame('server_report', $uninstalled->asInstall()?->uninstallSource);
        self::assertNull($verify(EventType::InstallAttributed, ['object' => 'install', 'id' => 'ins_1'])->asInstall()?->uninstallSource);
    }
}
