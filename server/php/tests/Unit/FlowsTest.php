<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Enum\EventType;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Model\WebhookEvent;
use Clikgate\Webhooks;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;

final class FlowsTest extends TestCase
{
    private const KEY = 'cg_test_unit000000000000';
    private const SECRET = 'whsec_unit_flows';
    private const CUSTOMER_ID = 'CUS-88-secret';

    /** @param list<array{int, mixed}> $answers */
    private static function http(array $answers): RecordingClient
    {
        return new RecordingClient(static function () use (&$answers): ResponseInterface {
            [$status, $body] = array_shift($answers) ?? [200, []];
            if (\is_string($body)) {
                return new Response($status, ['Content-Type' => 'text/csv'], $body);
            }

            return new Response($status, ['Content-Type' => 'application/json'], null === $body ? '' : json_encode($body, \JSON_THROW_ON_ERROR));
        });
    }

    /** @param array<string, mixed> $extra */
    private static function client(RecordingClient $http, array $extra = []): Clikgate
    {
        return new Clikgate(['apiKey' => self::KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false, 'maxRetries' => 0] + $extra);
    }

    private static function bodyText(RecordingClient $http, int $i): string
    {
        return (string) $http->requests[$i]->getBody();
    }

    public function testCustomerIdsGoInTheBodyOnlyAndAreNeverLogged(): void
    {
        $logger = new RecordingLogger();
        $answer = ['object' => 'flow_people_request', 'accepted' => 2, 'unknown' => 1, 'livemode' => false];
        $http = self::http([[200, $answer], [200, $answer], [200, $answer], [200, $answer]]);
        $flows = self::client($http, ['logger' => $logger])->flows;
        $result = $flows->addPeople('flw_1', [self::CUSTOMER_ID, 'CUS-2']);
        self::assertSame(2, $result->accepted);
        self::assertSame(1, $result->unknown);
        $flows->removePeople('flw_1', [self::CUSTOMER_ID]);
        $flows->addSegment('flw_1', 'seg_1');
        $flows->removeEveryone('flw_1');
        self::assertSame(['/v1/flows/flw_1/people', '/v1/flows/flw_1/people/remove', '/v1/flows/flw_1/people', '/v1/flows/flw_1/people/remove'], \array_map(static fn($r): string => $r->getUri()->getPath(), $http->requests));
        foreach ($http->requests as $r) {
            self::assertSame('POST', $r->getMethod());
            self::assertSame('', $r->getUri()->getQuery());
            self::assertNotSame('', $r->getHeaderLine('Idempotency-Key'));
        }
        self::assertSame('{"customer_ids":["CUS-88-secret","CUS-2"]}', self::bodyText($http, 0));
        self::assertSame('{"segment_id":"seg_1"}', self::bodyText($http, 2));
        self::assertSame('{"everyone":true}', self::bodyText($http, 3));
        self::assertStringNotContainsString(self::CUSTOMER_ID, json_encode($logger->lines, \JSON_THROW_ON_ERROR));
    }

    public function testLocalChecksSendNothing(): void
    {
        $http = self::http([]);
        $c = self::client($http);
        $cases = [
            'flow_id' => static fn() => $c->flows->get(''),
            'customer_ids' => static fn() => $c->flows->addPeople('flw_1', []),
            'version_id' => static fn() => $c->flows->getVersion('flw_1', ''),
            'step_id' => static fn() => $c->flows->pickAbTestWinner('flw_1', '', 'b'),
            'path_key' => static fn() => $c->flows->pickAbTestWinner('flw_1', 'stp_1', ''),
            'category' => static fn() => $c->flows->breakdown('flw_1', ''),
            'reason' => static fn() => $c->flows->reject('flw_1', ''),
            'segment_id' => static fn() => $c->flows->addSegment('flw_1', ''),
            'message_id' => static fn() => $c->websiteMessages->get(''),
            'variant' => static fn() => $c->websiteMessages->pickWinner('iam_1', ''),
            'list_id' => static fn() => $c->discountCodeLists->delete(''),
            'codes' => static fn() => $c->discountCodeLists->addCodes('dcl_1', []),
            'rows' => static fn() => $c->customerImports->importRows([]),
            'import_id' => static fn() => $c->customerImports->get(''),
        ];
        foreach ($cases as $param => $call) {
            try {
                $call();
                self::fail("{$param}: no exception");
            } catch (InvalidRequestException $e) {
                self::assertSame('invalid_argument', $e->getErrorCode(), $param);
                self::assertSame($param, $e->getParam(), $param);
                self::assertNull($e->getHttpStatus(), $param);
            }
        }
        try {
            $c->flows->addPeople('flw_1', [42]);
            self::fail('no exception');
        } catch (InvalidRequestException $e) {
            self::assertSame('customer_ids', $e->getParam());
        }
        self::assertCount(0, $http->requests);
    }

    public function testListPagesWithTheCursorKeepsTheFiltersAndTakesDates(): void
    {
        $item = static fn(string $id): array => ['object' => 'flow', 'id' => $id, 'name' => 'Welcome', 'status' => 'live', 'people_in_flow' => null, 'people_in_flow_text' => 'Fewer than 10', 'hidden' => ['people_in_flow' => 'fewer_than_10']];
        $http = self::http([
            [200, ['object' => 'list', 'data' => [$item('flw_1')], 'has_more' => true, 'next_cursor' => 'cur_2', 'live_flow_limit' => null, 'hidden' => []]],
            [200, ['object' => 'list', 'data' => [$item('flw_2')], 'has_more' => false, 'next_cursor' => null, 'hidden' => []]],
        ]);
        $ids = [];
        foreach (self::client($http)->flows->list(['status' => 'live', 'from' => new \DateTimeImmutable('2026-11-17T23:00:00+01:00'), 'to' => '2026-12-16', 'limit' => 1]) as $flow) {
            $ids[] = $flow->id;
            self::assertNull($flow->peopleInFlow);
            self::assertSame(['people_in_flow' => 'fewer_than_10'], $flow->hidden);
        }
        self::assertSame(['flw_1', 'flw_2'], $ids);
        self::assertSame('status=live&from=2026-11-17&to=2026-12-16&limit=1', $http->requests[0]->getUri()->getQuery());
        self::assertSame('status=live&from=2026-11-17&to=2026-12-16&limit=1&starting_after=cur_2', $http->requests[1]->getUri()->getQuery());
        self::assertSame('', self::bodyText($http, 0));
    }

    public function testReportsAreTypedAndEmptyMapsStayObjects(): void
    {
        $http = self::http([[200, [
            'object' => 'flow_results', 'flow_id' => 'flw_1', 'version_id' => null,
            'totals' => ['entered' => 1204, 'control' => null, 'conversion_rate' => 0.176, 'hidden' => ['control' => 'fewer_than_10']],
            'ended_by_reason' => [['reason' => 'unsubscribed', 'count' => null, 'text' => 'Fewer than 10', 'hidden' => ['count' => 'fewer_than_10']]],
            'not_entered_by_reason' => [], 'trend' => [],
            'lift' => ['available' => false, 'verdict' => 'fewer_than_10', 'hidden' => []],
            'livemode' => false,
        ]]]);
        $results = self::client($http)->flows->results('flw_1', ['versionId' => 'flv_1']);
        self::assertSame('version_id=flv_1', $http->requests[0]->getUri()->getQuery());
        $totals = $results->totals;
        self::assertNotNull($totals);
        self::assertSame(1204, $totals->entered);
        self::assertNull($totals->control);
        self::assertSame(0.176, $totals->conversionRate);
        self::assertSame(['control' => 'fewer_than_10'], $totals->hidden);
        self::assertSame('Fewer than 10', $results->endedByReason[0]->text);
        self::assertSame('fewer_than_10', $results->lift?->verdict);
        self::assertStringContainsString('"lift":{"available":false,"verdict":"fewer_than_10","hidden":{}}', json_encode($results, \JSON_THROW_ON_ERROR));
    }

    public function testBodiesSendTheGivenFieldsAndMapsAsObjects(): void
    {
        $flow = ['object' => 'flow', 'id' => 'flw_1', 'name' => 'Welcome', 'status' => 'draft', 'approval' => ['required' => true]];
        $message = ['object' => 'website_message', 'id' => 'iam_1', 'name' => 'Bar', 'status' => 'draft'];
        $http = self::http([[201, $flow], [200, $flow], [200, ['object' => 'flow_check', 'ok' => true, 'problems' => []]], [201, $message], [200, $message], [200, $flow]]);
        $c = self::client($http);
        $created = $c->flows->create(['name' => 'Welcome', 'definition' => []]);
        self::assertTrue($created->approval?->required);
        $c->flows->update('flw_1', ['description' => null, 'canvas' => []]);
        self::assertTrue($c->flows->check('flw_1')->ok);
        $c->websiteMessages->create(['name' => 'Bar', 'format' => 'top_bar', 'content' => [], 'place_key' => null, 'not_a_field' => 1]);
        $c->websiteMessages->update('iam_1', ['place_key' => null, 'show_on_checkout' => true]);
        $c->flows->approve('flw_1');
        self::assertSame('{"name":"Welcome","definition":{}}', self::bodyText($http, 0));
        self::assertSame('{"description":null,"canvas":{}}', self::bodyText($http, 1));
        self::assertSame('{}', self::bodyText($http, 2));
        self::assertSame('{"name":"Bar","format":"top_bar","content":{}}', self::bodyText($http, 3));
        self::assertSame('{"place_key":null,"show_on_checkout":true}', self::bodyText($http, 4));
        self::assertSame('PATCH', $http->requests[4]->getMethod());
        self::assertSame('', self::bodyText($http, 5));
        self::assertSame('/v1/flows/flw_1/approve', $http->requests[5]->getUri()->getPath());
    }

    public function testReportsForOneVersionAndPositionalCallsKeepTheirMeaning(): void
    {
        $http = self::http([[200, ['tests' => []]], [200, ['rows' => []]], [200, ['rows' => []]], [200, ['rows' => []]], [200, "day\n"]]);
        $c = self::client($http);
        $c->flows->abTests('flw_1', ['versionId' => 'flv_1'], ['maxRetries' => 0]);
        $c->flows->breakdown('flw_1', 'country', ['versionId' => 'flv_1', 'from' => '2026-11-01'], ['maxRetries' => 0]);
        $c->flows->abTestBreakdown('flw_1', 'stp_1', 'platform', ['maxRetries' => 0]);
        $c->flows->abTestBreakdown('flw_1', 'stp_1', 'platform', options: ['versionId' => 'flv_1']);
        $c->flows->export('flw_1', ['report' => 'steps', 'versionId' => 'flv_1']);
        self::assertSame([
            '/v1/flows/flw_1/ab-tests?version_id=flv_1',
            '/v1/flows/flw_1/breakdown?category=country&version_id=flv_1&from=2026-11-01',
            '/v1/flows/flw_1/ab-tests/stp_1/breakdown?category=platform',
            '/v1/flows/flw_1/ab-tests/stp_1/breakdown?category=platform&version_id=flv_1',
            '/v1/flows/flw_1/export?report=steps&version_id=flv_1',
        ], \array_map(static fn($r): string => $r->getUri()->getPath() . '?' . $r->getUri()->getQuery(), $http->requests));
    }

    public function testExportGivesTheCsvTextAndNeverLogsIt(): void
    {
        $logger = new RecordingLogger();
        $csv = "day,entered\n2026-12-15,40\n";
        $http = self::http([[200, $csv]]);
        $text = self::client($http, ['logger' => $logger])->flows->export('flw_1', ['report' => 'steps', 'from' => '2026-12-01']);
        self::assertSame($csv, $text);
        self::assertSame('/v1/flows/flw_1/export', $http->requests[0]->getUri()->getPath());
        self::assertSame('report=steps&from=2026-12-01', $http->requests[0]->getUri()->getQuery());
        self::assertStringNotContainsString('2026-12-15,40', json_encode($logger->lines, \JSON_THROW_ON_ERROR));
    }

    public function testDiscountCodesAndImportedRowsAreNeverLogged(): void
    {
        $logger = new RecordingLogger();
        $http = self::http([
            [200, ['object' => 'discount_code_upload', 'added' => 1, 'duplicates' => 0, 'refused' => 1, 'refused_by_reason' => ['looks_personal' => 1], 'refused_rows' => ['looks_personal' => [2]], 'list' => ['object' => 'discount_code_list', 'id' => 'dcl_1', 'name' => 'Dec', 'total' => 1, 'available' => 1, 'assigned' => 0, 'status' => 'low']]],
            [200, ['object' => 'customer_import', 'id' => 'cim_1', 'source' => 'api', 'status' => 'queued', 'total_rows' => 1, 'refused_by_reason' => [], 'refused_rows' => []]],
            [204, null],
        ]);
        $c = self::client($http, ['logger' => $logger]);
        $upload = $c->discountCodeLists->addCodes('dcl_1', ['XMAS-SECRET', '08031234567']);
        self::assertSame(['looks_personal' => [2]], $upload->refusedRows);
        self::assertSame('low', $upload->list?->status);
        $import = $c->customerImports->importRows([[
            'customer_id' => self::CUSTOMER_ID,
            'customer_since' => new \DateTimeImmutable('2024-03-01T01:00:00+01:00'),
            'attributes' => ['plan' => 'gold-secret'],
            'payments' => [['amount_minor' => 250000, 'currency' => 'NGN', 'paid_at' => '2026-11-02T10:00:00Z']],
        ]]);
        self::assertSame('queued', $import->status);
        self::assertSame('{"object":"customer_import","id":"cim_1","source":"api","status":"queued","total_rows":1,"refused_by_reason":{},"refused_rows":{}}', json_encode($import, \JSON_THROW_ON_ERROR));
        $c->discountCodeLists->delete('dcl_1');
        self::assertSame('{"codes":["XMAS-SECRET","08031234567"]}', self::bodyText($http, 0));
        self::assertSame('{"rows":[{"customer_id":"CUS-88-secret","customer_since":"2024-03-01T00:00:00Z","attributes":{"plan":"gold-secret"},"payments":[{"amount_minor":250000,"currency":"NGN","paid_at":"2026-11-02T10:00:00Z"}]}]}', self::bodyText($http, 1));
        self::assertSame('DELETE', $http->requests[2]->getMethod());
        $logged = json_encode($logger->lines, \JSON_THROW_ON_ERROR);
        foreach (['XMAS-SECRET', '08031234567', self::CUSTOMER_ID, 'gold-secret', '250000'] as $secret) {
            self::assertStringNotContainsString($secret, $logged);
        }
    }

    public function testWebsiteMessageReportsAndPaging(): void
    {
        $http = self::http([
            [200, ['object' => 'list', 'data' => [['object' => 'website_message', 'id' => 'iam_1', 'name' => 'Bar', 'status' => 'live', 'domains' => ['shop.example.ng']]], 'has_more' => false, 'next_cursor' => null, 'live_messages' => 1, 'live_message_limit' => null]],
            [200, ['object' => 'website_message_results', 'message_id' => 'iam_1', 'totals' => ['views' => 10, 'answers' => null], 'variants' => [['key' => 'a', 'views' => 5]], 'pages' => [], 'verdict' => null]],
            [200, ['object' => 'website_message_ab_breakdown', 'message_id' => 'iam_1', 'category' => 'source', 'rows' => [['value' => 'ig', 'paths' => [['key' => 'a', 'people' => null, 'people_text' => 'Fewer than 10']]]]]],
        ]);
        $c = self::client($http);
        $messages = iterator_to_array($c->websiteMessages->list(['status' => 'live']), false);
        self::assertSame(['shop.example.ng'], $messages[0]->domains);
        $results = $c->websiteMessages->results('iam_1', ['to' => '2026-12-16']);
        self::assertNull($results->totals?->answers);
        self::assertSame('a', $results->variants[0]->key);
        self::assertNull($results->verdict);
        $breakdown = $c->websiteMessages->abBreakdown('iam_1', 'source');
        self::assertNull($breakdown->rows[0]->paths[0]->people);
        self::assertSame('status=live', $http->requests[0]->getUri()->getQuery());
        self::assertSame('to=2026-12-16', $http->requests[1]->getUri()->getQuery());
        self::assertSame('/v1/website-messages/iam_1/results/breakdown', $http->requests[2]->getUri()->getPath());
        self::assertSame('category=source', $http->requests[2]->getUri()->getQuery());
    }

    public function testFlowWebhookEventsAreTyped(): void
    {
        $verify = static function (string $type, mixed $object): WebhookEvent {
            $body = json_encode(['id' => 'evt_1', 'object' => 'event', 'type' => $type, 'api_version' => '2026-10-01', 'created_at' => '2026-10-26T12:00:00Z', 'organization_id' => 'org_1', 'livemode' => false, 'data' => ['object' => $object]], \JSON_THROW_ON_ERROR);
            $t = 1_793_016_000;

            return Webhooks::verify($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", self::SECRET), self::SECRET, 300, $t);
        };
        $entered = $verify(EventType::FlowEntered, ['object' => 'flow_entry', 'flow_id' => 'flw_1', 'version_id' => 'flv_1', 'entry_id' => 'fle_1', 'customer_id' => 'CUS-1', 'entered_at' => '2026-10-26T11:58:00Z', 'how' => 'api', 'control' => true, 'livemode' => false]);
        $entry = $entered->asFlowEntry();
        self::assertNotNull($entry);
        self::assertSame('fle_1', $entry->entryId);
        self::assertTrue($entry->control);
        self::assertNull($entry->exitReason);
        self::assertNull($entered->asFlowConversion());
        self::assertNull($entered->asFlowStepFailure());
        $exited = $verify(EventType::FlowExited, ['object' => 'flow_entry', 'flow_id' => 'flw_1', 'entry_id' => 'fle_1', 'customer_id' => null, 'exit_reason' => 'reached_goal', 'ended_at' => '2026-10-28T08:00:00Z']);
        $exit = $exited->asFlowEntry();
        self::assertNotNull($exit);
        self::assertSame('reached_goal', $exit->exitReason);
        self::assertNull($exit->customerId);
        self::assertNull($exit->control);
        $converted = $verify(EventType::FlowConverted, ['object' => 'flow_conversion', 'flow_id' => 'flw_1', 'entry_id' => 'fle_1', 'conversion_id' => 'gev_1', 'measure' => 'order_paid', 'amount_minor' => 750000, 'currency' => 'NGN']);
        self::assertSame(750000, $converted->asFlowConversion()?->amountMinor);
        self::assertNull($converted->asFlowEntry());
        $failed = $verify(EventType::FlowStepFailed, ['object' => 'flow_step_result', 'flow_id' => 'flw_1', 'entry_id' => 'fle_1', 'step_id' => 'stp_1', 'step_type' => 'webhook', 'reason' => 'endpoint_error', 'attempts' => 3]);
        self::assertSame(3, $failed->asFlowStepFailure()?->attempts);
        self::assertNull($verify('flow.published', ['object' => 'flow', 'id' => 'flw_1'])->asFlowEntry());
        self::assertNull($failed->asFlowAction());
        foreach (['flow.action', 'flow.converted', 'flow.entered', 'flow.exited', 'flow.step_failed'] as $type) {
            self::assertTrue(EventType::isKnown($type));
        }
        $unsent = $verify(EventType::SendRequestFailed, ['object' => 'send_request', 'id' => 'srq_1', 'channel' => 'sms', 'code' => 'no_contact'])->asSendRequestFailure();
        self::assertNotNull($unsent);
        self::assertSame('no_contact', $unsent->code);
        self::assertNull($unsent->customerId);
        self::assertNull($verify(EventType::SendRequestCreated, ['object' => 'send_request', 'id' => 'srq_1'])->asSendRequestFailure());
        self::assertCount(112, EventType::all());
    }

    public function testFlowActionEventIsTyped(): void
    {
        $body = json_encode(['id' => 'evt_2', 'object' => 'event', 'type' => EventType::FlowAction, 'api_version' => '2026-10-01', 'created_at' => '2026-10-26T12:00:00Z', 'organization_id' => 'org_1', 'livemode' => true, 'data' => ['object' => [
            'object' => 'flow_action', 'event_name' => 'loan_due', 'flow_id' => 'flw_1', 'step_id' => 'stp_tell_1', 'entry_id' => 'fle_1',
            'details' => ['amount' => '5000', 'code' => 'SAVE10'], 'in_quiet_hours' => false, 'test' => false, 'customer_id' => self::CUSTOMER_ID, 'livemode' => true, 'extra' => 'kept',
        ]]], \JSON_THROW_ON_ERROR);
        $t = 1_793_016_000;
        $event = Webhooks::verify($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", self::SECRET), self::SECRET, 300, $t);
        $action = $event->asFlowAction();
        self::assertNotNull($action);
        self::assertSame('loan_due', $action->eventName);
        self::assertSame('stp_tell_1', $action->stepId);
        self::assertSame(['amount' => '5000', 'code' => 'SAVE10'], $action->details);
        self::assertFalse($action->inQuietHours);
        self::assertFalse($action->test);
        self::assertSame(self::CUSTOMER_ID, $action->customerId);
        self::assertSame('kept', $action['extra']);
        self::assertNull($event->asFlowEntry());
        self::assertNull($event->asFlowStepFailure());

        $body = json_encode(['id' => 'evt_3', 'object' => 'event', 'type' => 'flow.action', 'api_version' => '2026-10-01', 'created_at' => '2026-10-26T12:00:00Z', 'organization_id' => 'org_1', 'livemode' => false, 'data' => ['object' => [
            'object' => 'flow_action', 'event_name' => null, 'flow_id' => 'flw_1', 'step_id' => 'stp_tell_1', 'entry_id' => 'fle_1', 'details' => [], 'in_quiet_hours' => true, 'test' => true, 'livemode' => false,
        ]]], \JSON_THROW_ON_ERROR);
        $testMode = Webhooks::verify($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", self::SECRET), self::SECRET, 300, $t)->asFlowAction();
        self::assertNotNull($testMode);
        self::assertNull($testMode->eventName);
        self::assertNull($testMode->customerId);
        self::assertTrue($testMode->test);
        self::assertTrue($testMode->inQuietHours);
        self::assertStringContainsString('"details":{}', json_encode($testMode, \JSON_THROW_ON_ERROR));
    }

    public function testWebsiteMessageSearchVersionsAndChecksAreTyped(): void
    {
        $http = self::http([
            [200, ['object' => 'list', 'data' => [], 'has_more' => false, 'next_cursor' => null, 'live_messages' => 0, 'live_message_limit' => null]],
            [200, ['object' => 'list', 'data' => [['object' => 'website_message_version', 'id' => 'iav_1', 'message_id' => 'iam_1', 'version' => 3, 'snapshot' => ['format' => 'top_bar'], 'published_by' => 'usr_1', 'approved_by' => null, 'created_at' => '2026-12-05T10:00:00Z', 'livemode' => false]]]],
            [200, ['object' => 'website_message_checks', 'ready' => false, 'approval_required' => true, 'problems' => [['path' => 'content.en.headline', 'code' => 'placeholder_unfilled', 'severity' => 'error', 'message' => 'Fill in {{amount}}.']], 'language_summary' => 'English', 'livemode' => false]],
        ]);
        $c = self::client($http);
        $page = $c->websiteMessages->listPage(['q' => '50%_off', 'status' => 'live']);
        self::assertSame([], $page->data);
        parse_str($http->requests[0]->getUri()->getQuery(), $query);
        self::assertSame(['status' => 'live', 'q' => '50%_off'], $query);
        $versions = $c->websiteMessages->versions('iam_1');
        self::assertInstanceOf(\Clikgate\Model\WebsiteMessageVersionList::class, $versions);
        self::assertSame('iav_1', $versions->data[0]->id);
        self::assertSame(3, $versions->data[0]->version);
        self::assertSame(['format' => 'top_bar'], $versions->data[0]->snapshot);
        self::assertNull($versions->data[0]->approvedBy);
        self::assertSame('/v1/website-messages/iam_1/versions', $http->requests[1]->getUri()->getPath());
        $checks = $c->websiteMessages->checks('iam_1');
        self::assertInstanceOf(\Clikgate\Model\WebsiteMessageChecks::class, $checks);
        self::assertTrue($checks->approvalRequired);
        self::assertSame('content.en.headline', $checks->problems[0]->path);
        self::assertSame('error', $checks->problems[0]->severity);
        self::assertSame('placeholder_unfilled', $checks->problems[0]['code']);
        self::assertSame('/v1/website-messages/iam_1/checks', $http->requests[2]->getUri()->getPath());
    }
}
