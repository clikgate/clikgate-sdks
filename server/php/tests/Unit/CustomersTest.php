<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Enum\EventType;
use Clikgate\Enum\ExportColumn;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\NotFoundException;
use Clikgate\Webhooks;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;
use Psr\Log\AbstractLogger;

final class CustomersTest extends TestCase
{
    private const KEY = 'cg_test_unit000000000000';
    private const SECRET = 'whsec_unit_customers';
    private const CUSTOMER_ID = 'CUS-77-secret';

    /** @param list<array{int, mixed}> $answers */
    private static function http(array $answers): RecordingClient
    {
        return new RecordingClient(static function () use (&$answers): ResponseInterface {
            [$status, $body] = array_shift($answers) ?? [200, []];

            return new Response($status, ['Content-Type' => 'application/json'], null === $body ? '' : json_encode($body, \JSON_THROW_ON_ERROR));
        });
    }

    /** @param array<string, mixed> $extra */
    private static function client(RecordingClient $http, array $extra = []): Clikgate
    {
        return new Clikgate(['apiKey' => self::KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false, 'maxRetries' => 0] + $extra);
    }

    /** @return array<string, mixed> */
    private static function body(RecordingClient $http, int $i): array
    {
        /** @var array<string, mixed> */
        return json_decode((string) $http->requests[$i]->getBody(), true, 512, \JSON_THROW_ON_ERROR);
    }

    public function testTheCustomerIdGoesInTheBodyNeverInTheUrl(): void
    {
        $customer = ['object' => 'customer', 'id' => 'ctm_1', 'customer_id' => self::CUSTOMER_ID, 'status' => ['key' => 'repeat', 'name' => 'Repeat', 'changed_at' => null], 'paid_so_far' => ['amount_minor' => 4500000, 'currency' => 'NGN']];
        $http = self::http([
            [200, $customer],
            [200, ['object' => 'customer_timeline', 'customer' => 'ctm_1', 'data' => [], 'has_more' => false, 'next_cursor' => null]],
            [200, $customer],
            [201, ['object' => 'customer_deletion', 'id' => 'ctd_1', 'status' => 'done', 'removed' => ['trail_events' => 3]]],
        ]);
        $c = self::client($http);
        $got = $c->customers->get(self::CUSTOMER_ID);
        self::assertSame('repeat', $got->statusKey());
        self::assertSame(self::CUSTOMER_ID, $got->customerId);
        self::assertSame(4500000, $got->paidSoFar['amount_minor']);
        $c->customers->timeline(self::CUSTOMER_ID, ['before' => new \DateTimeImmutable('2026-10-26T11:00:00Z'), 'limit' => 20]);
        $c->customers->setAttributes(self::CUSTOMER_ID, ['plan' => 'gold', 'trial_source' => null]);
        $deletion = $c->customers->delete(self::CUSTOMER_ID);
        self::assertSame(['trail_events' => 3], $deletion->removed);
        $paths = [];
        foreach ($http->requests as $i => $r) {
            self::assertSame('POST', $r->getMethod());
            self::assertStringNotContainsString(self::CUSTOMER_ID, (string) $r->getUri());
            self::assertSame('', $r->getUri()->getQuery());
            self::assertSame(self::CUSTOMER_ID, self::body($http, $i)['customer_id']);
            self::assertNotSame('', $r->getHeaderLine('Idempotency-Key'));
            $paths[] = $r->getUri()->getPath();
        }
        self::assertSame(['/v1/customers/lookup', '/v1/customers/timeline', '/v1/customers/attributes', '/v1/customer-deletions'], $paths);
        self::assertSame(['customer_id' => self::CUSTOMER_ID, 'before' => '2026-10-26T11:00:00Z', 'limit' => 20], self::body($http, 1));
        self::assertSame('{"customer_id":"CUS-77-secret","attributes":{"plan":"gold","trial_source":null}}', (string) $http->requests[2]->getBody());
    }

    public function testEmptyAttributesAreAnObject(): void
    {
        $http = self::http([[200, ['object' => 'customer', 'id' => 'ctm_1']]]);
        self::client($http)->customers->setAttributes(self::CUSTOMER_ID, []);
        self::assertSame('{"customer_id":"CUS-77-secret","attributes":{}}', (string) $http->requests[0]->getBody());
    }

    public function testLocalChecksNameTheArgumentNeverTheValue(): void
    {
        $http = self::http([]);
        $c = self::client($http);
        $cases = [
            'customer_id' => static fn() => $c->customers->get(''),
            'attributes' => static fn() => $c->customers->setAttributes(self::CUSTOMER_ID, null),
            'deletion_id' => static fn() => $c->customers->getDeletion(''),
            'segment_id' => static fn() => $c->segments->get(''),
            'name' => static fn() => $c->segments->create(['name' => '', 'rules' => []]),
            'rules' => static fn() => $c->segments->create(['name' => 'A', 'rules' => ['x']]),
            'segment_id ' => static fn() => $c->segments->members(''),
        ];
        foreach ($cases as $param => $call) {
            try {
                $call();
                self::fail("{$param}: no exception");
            } catch (InvalidRequestException $e) {
                self::assertSame('invalid_argument', $e->getErrorCode());
                self::assertSame(trim($param), $e->getParam());
                self::assertStringNotContainsString(self::CUSTOMER_ID, $e->getMessage());
            }
        }
        $listAttributes = static fn() => $c->customers->setAttributes(self::CUSTOMER_ID, ['a', 'b']);
        $this->expectException(InvalidRequestException::class);
        try {
            $listAttributes();
        } finally {
            self::assertCount(0, $http->requests);
        }
    }

    public function testNotFoundNeverCarriesTheIdInTheErrorOrTheLogs(): void
    {
        $logger = new class extends AbstractLogger {
            /** @var list<string> */
            public array $lines = [];

            public function log($level, \Stringable|string $message, array $context = []): void
            {
                $this->lines[] = $message . ' ' . json_encode($context);
            }
        };
        $http = self::http([[404, ['error' => ['type' => 'not_found', 'code' => 'customer_not_found', 'message' => 'No customer with this customer ID.', 'param' => 'customer_id', 'request_id' => 'req_1']]]]);
        try {
            self::client($http, ['logger' => $logger])->customers->get(self::CUSTOMER_ID);
            self::fail('no exception');
        } catch (NotFoundException $e) {
            self::assertSame('customer_not_found', $e->getErrorCode());
            self::assertStringNotContainsString(self::CUSTOMER_ID, $e->getMessage());
        }
        self::assertStringNotContainsString(self::CUSTOMER_ID, implode("\n", $logger->lines));
    }

    public function testListPagesWithTheBodyCursorAndKeepsTheFilters(): void
    {
        $http = self::http([
            [200, ['object' => 'list', 'data' => [['id' => 'ctm_1']], 'has_more' => true, 'next_cursor' => 'c2', 'columns' => ['customer_id'], 'private_mode' => false]],
            [200, ['object' => 'list', 'data' => [['id' => 'ctm_2']], 'has_more' => false, 'next_cursor' => null, 'columns' => ['customer_id'], 'private_mode' => false]],
        ]);
        $ids = [];
        foreach (self::client($http)->customers->list(['filters' => ['status' => ['repeat'], 'app_installed' => false], 'sort' => '-paid_minor']) as $customer) {
            $ids[] = $customer->id;
        }
        self::assertSame(['ctm_1', 'ctm_2'], $ids);
        self::assertSame(['filters' => ['status' => ['repeat'], 'app_installed' => false], 'sort' => '-paid_minor', 'cursor' => 'c2'], self::body($http, 1));
        self::assertNotSame($http->requests[0]->getHeaderLine('Idempotency-Key'), $http->requests[1]->getHeaderLine('Idempotency-Key'));
    }

    public function testSegments(): void
    {
        $seg = ['object' => 'segment', 'id' => 'seg_1', 'name' => 'A', 'rules' => ['match' => 'all', 'conditions' => []], 'size' => 3, 'size_text' => '3 customers now'];
        $http = self::http([
            [201, $seg],
            [200, ['description' => null] + $seg],
            [204, null],
            [200, ['object' => 'list', 'data' => [['customer' => 'ctm_1']], 'has_more' => true, 'next_cursor' => 'ctm_1', 'total' => 2]],
            [200, ['object' => 'list', 'data' => [['customer' => 'ctm_2']], 'has_more' => false, 'next_cursor' => null, 'total' => 2]],
            [200, ['object' => 'segment_page', 'segment' => $seg, 'sample' => [], 'last_7_days' => ['joined' => 3, 'left' => 1]]],
            [200, ['object' => 'list', 'data' => [$seg], 'limit' => 20, 'used' => 1]],
        ]);
        $c = self::client($http);
        $created = $c->segments->create(['name' => 'A', 'rules' => ['match' => 'all', 'conditions' => []]]);
        self::assertSame(3, $created->size);
        self::assertSame('3 customers now', $created->sizeText);
        $c->segments->update('seg_1', ['description' => null]);
        $c->segments->delete('seg_1');
        $members = [];
        foreach ($c->segments->members('seg_1', ['limit' => 1]) as $m) {
            $members[] = $m->customer;
        }
        self::assertSame(['ctm_1', 'ctm_2'], $members);
        self::assertSame(3, $c->segments->summary('seg_1')->last7Days['joined']);
        $list = $c->segments->list();
        self::assertSame(1, $list->used);
        self::assertSame('seg_1', $list->data[0]->id);
        self::assertSame('{"name":"A","rules":{"match":"all","conditions":[]}}', (string) $http->requests[0]->getBody());
        self::assertSame('{"description":null}', (string) $http->requests[1]->getBody());
        self::assertSame('DELETE', $http->requests[2]->getMethod());
        self::assertSame('', (string) $http->requests[2]->getBody());
        self::assertSame('limit=1&starting_after=ctm_1', $http->requests[4]->getUri()->getQuery());
    }

    public function testWebhookEventsAreTyped(): void
    {
        $verify = static function (string $type, mixed $object): \Clikgate\Model\WebhookEvent {
            $body = json_encode(['id' => 'evt_1', 'object' => 'event', 'type' => $type, 'api_version' => '2026-10-01', 'created_at' => '2026-10-26T12:00:00Z', 'organization_id' => 'org_1', 'livemode' => false, 'data' => ['object' => $object]], \JSON_THROW_ON_ERROR);
            $t = 1_793_016_000;

            return Webhooks::verify($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", self::SECRET), self::SECRET, 300, $t);
        };
        $change = $verify(EventType::CustomerStatusChanged, ['object' => 'customer_status_change', 'customer_id' => null, 'status' => 'inactive', 'previous_status' => 'repeat', 'occurred_at' => '2026-10-26T11:00:00Z', 'livemode' => false]);
        $status = $change->asCustomerStatusChange();
        self::assertNotNull($status);
        self::assertSame('inactive', $status->status);
        self::assertSame('repeat', $status->previousStatus);
        self::assertNull($status->customerId);
        self::assertNull($change->asSegmentMembership());
        foreach ([EventType::SegmentEntered, EventType::SegmentLeft] as $type) {
            $event = $verify($type, ['object' => 'segment_membership', 'customer_id' => 'CUS-1', 'segment_id' => 'seg_1', 'occurred_at' => '2026-10-26T11:00:00Z', 'livemode' => false]);
            $membership = $event->asSegmentMembership();
            self::assertNotNull($membership);
            self::assertSame('seg_1', $membership->segmentId);
            self::assertSame('CUS-1', $membership->customerId);
            self::assertNull($event->asCustomerStatusChange());
        }
        self::assertNull($verify('segment.recounted', ['object' => 'segment', 'id' => 'seg_1'])->asSegmentMembership());
        self::assertNull($verify('customer.status_changed', 'nope')->asCustomerStatusChange());
    }

    public function testTagsGroupsAndAnswersKeepCustomerIdsInBodiesAndReturnCsvText(): void
    {
        $csv = "customer_id,status\r\nCUS-1,repeat\r\n\"Ọjà, ₦\",new\r\n";
        $answers = [
            [200, ['object' => 'customer', 'id' => 'ctm_1', 'customer_id' => self::CUSTOMER_ID, 'tags' => ['vip']]],
            [200, $csv],
            [201, ['object' => 'segment', 'id' => 'seg_1', 'name' => 'Beta testers', 'kind' => 'manual', 'rules' => new \stdClass()]],
            [200, ['object' => 'group_members_change', 'changed' => 1, 'unchanged' => 0, 'not_found' => 0, 'size' => 3, 'size_text' => '3 customers now']],
            [200, ['object' => 'list', 'data' => [], 'has_more' => false, 'next_cursor' => null]],
            [200, $csv],
        ];
        $http = new RecordingClient(static function () use (&$answers): ResponseInterface {
            [$status, $body] = array_shift($answers) ?? [200, []];

            return \is_string($body)
                ? new Response($status, ['Content-Type' => 'text/csv; charset=utf-8'], $body)
                : new Response($status, ['Content-Type' => 'application/json'], json_encode($body, \JSON_THROW_ON_ERROR));
        });
        $c = self::client($http);
        self::assertSame(['vip'], $c->customers->setTags(self::CUSTOMER_ID, ['add' => ['vip']])->tags);
        self::assertSame($csv, $c->customers->export(['columns' => ['customer_id', 'status']]));
        $group = $c->segments->create(['name' => 'Beta testers', 'kind' => 'manual']);
        self::assertSame('manual', $group->kind);
        self::assertSame('{}', json_encode($group->toArray()['rules']));
        $change = $c->segments->addMembers('seg_1', [self::CUSTOMER_ID]);
        self::assertSame(1, $change->changed);
        self::assertSame(3, $change->size);
        $c->questionAnswers->lookupPage(self::CUSTOMER_ID);
        self::assertSame($csv, $c->questionAnswers->export('iam_1'));
        foreach ($http->requests as $r) {
            self::assertStringNotContainsString(self::CUSTOMER_ID, (string) $r->getUri());
        }
        self::assertSame(['customer_id' => self::CUSTOMER_ID, 'add' => ['vip']], self::body($http, 0));
        self::assertSame(['name' => 'Beta testers', 'kind' => 'manual'], self::body($http, 2));
        self::assertSame(['customer_ids' => [self::CUSTOMER_ID]], self::body($http, 3));
        self::assertSame('message_id=iam_1', $http->requests[5]->getUri()->getQuery());
    }

    public function testTagsGroupsAndAnswersLocalChecks(): void
    {
        $http = self::http([]);
        $c = self::client($http);
        $checks = [
            'customer_id' => [
                static fn() => $c->customers->setTags('', ['add' => ['vip']]),
                static fn() => $c->questionAnswers->lookupPage(''),
                static fn() => $c->questionAnswers->lookup(''),
            ],
            'rules' => [static fn() => $c->segments->create(['name' => 'Rules without rules'])],
            'customer_ids' => [
                static fn() => $c->segments->addMembers('seg_1', []),
                static fn() => $c->segments->removeMembers('seg_1', null),
                static fn() => $c->segments->addMembers('seg_1', ['a' => 'CUS-1']),
                static fn() => $c->segments->addMembers('seg_1', [1]),
            ],
            'segment_id' => [static fn() => $c->segments->addMembers('', ['CUS-1'])],
            'message_id' => [
                static fn() => $c->questionAnswers->listPage(''),
                static fn() => $c->questionAnswers->list(''),
                static fn() => $c->questionAnswers->summary(''),
                static fn() => $c->questionAnswers->export(''),
            ],
        ];
        foreach ($checks as $param => $fns) {
            foreach ($fns as $fn) {
                try {
                    $fn();
                    self::fail("expected invalid_argument for {$param}");
                } catch (InvalidRequestException $e) {
                    self::assertSame('invalid_argument', $e->getErrorCode());
                    self::assertSame($param, $e->getParam());
                }
            }
        }
        self::assertCount(0, $http->requests);
    }

    public function testTagsInUseTagFilterExportColumnsAndPagedAnswerLookups(): void
    {
        $answers = [
            [200, ['object' => 'list', 'data' => [['tag' => 'vip', 'customers' => null, 'customers_text' => 'Fewer than 10']]]],
            [200, "customer_id\r\n"],
            [200, ['object' => 'list', 'data' => [['object' => 'question_answer', 'id' => 'qan_1']], 'has_more' => true, 'next_cursor' => 'cur_1']],
            [200, ['object' => 'list', 'data' => [['object' => 'question_answer', 'id' => 'qan_2']], 'has_more' => false, 'next_cursor' => null]],
        ];
        $http = new RecordingClient(static function () use (&$answers): ResponseInterface {
            [$status, $body] = array_shift($answers) ?? [200, []];

            return \is_string($body)
                ? new Response($status, ['Content-Type' => 'text/csv'], $body)
                : new Response($status, ['Content-Type' => 'application/json'], json_encode($body, \JSON_THROW_ON_ERROR));
        });
        $c = self::client($http);
        $tags = $c->customers->listTags();
        self::assertNull($tags->data[0]->customers);
        self::assertSame('Fewer than 10', $tags->data[0]->customersText);
        $c->customers->export(['filters' => ['tag' => ['vip']], 'columns' => [ExportColumn::CustomerId, 'last_activity_at']]);
        $ids = [];
        foreach ($c->questionAnswers->lookup(self::CUSTOMER_ID, ['limit' => 1]) as $a) {
            $ids[] = $a->id;
        }
        self::assertSame(['qan_1', 'qan_2'], $ids);
        self::assertSame('GET', $http->requests[0]->getMethod());
        self::assertSame('/v1/customers/tags', $http->requests[0]->getUri()->getPath());
        self::assertSame(['filters' => ['tag' => ['vip']], 'columns' => ['customer_id', 'last_activity_at']], self::body($http, 1));
        self::assertSame(['customer_id' => self::CUSTOMER_ID, 'limit' => 1, 'starting_after' => 'cur_1'], self::body($http, 3));
        self::assertNotSame($http->requests[2]->getHeaderLine('Idempotency-Key'), $http->requests[3]->getHeaderLine('Idempotency-Key'));
        foreach ($http->requests as $r) {
            self::assertStringNotContainsString(self::CUSTOMER_ID, (string) $r->getUri());
        }
    }
}
