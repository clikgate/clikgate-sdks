<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Exception\ConflictException;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\PermissionException;
use Clikgate\Model\ReferralCode;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;

final class ReferralCodesTest extends TestCase
{
    private const KEY = 'cg_test_unit000000000000';
    private const CUSTOMER_ID = 'CUS-77-secret';
    private const DISPLAY_NAME = 'Ada Secret-Name';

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
        return new Clikgate(['apiKey' => self::KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false, 'maxRetries' => 0] + $extra);
    }

    /**
     * @param array<string, mixed> $extra
     *
     * @return array<string, mixed>
     */
    private static function code(array $extra = []): array
    {
        return $extra + [
            'object' => 'referral_code', 'id' => 'cod_1', 'code' => 'LAGOSFAIR', 'origin' => 'custom', 'status' => 'active',
            'program_id' => 'rpg_1', 'owner' => ['type' => 'person', 'referrer_id' => 'rfr_1', 'partner_id' => null, 'display_name' => 'Ada'],
            'label' => 'Lagos trade fair', 'valid_from' => null, 'valid_until' => '2027-02-01T00:00:00Z', 'max_uses' => 500,
            'platforms' => ['ios', 'android'], 'countries' => ['NG'], 'uses' => 12, 'first_used_at' => '2026-12-20T10:00:00Z',
            'locked' => true, 'link_id' => 'lnk_1', 'url' => 'https://ciz.to/abc123', 'code_url' => null, 'qr_path' => '/v1/links/lnk_1/qr',
            'created_by' => ['type' => 'user', 'id' => 'usr_1'], 'created_at' => '2026-12-18T09:00:00Z', 'updated_at' => '2026-12-20T10:00:00Z',
            'stats' => ['uses' => 12, 'sign_ups' => 7, 'goals' => 15, 'new_paying_customers' => 3, 'confirmed_revenue' => [['currency' => 'NGN', 'amount_minor' => 1250000]]],
            'livemode' => false,
        ];
    }

    private static function bodyText(RecordingClient $http, int $i): string
    {
        return (string) $http->requests[$i]->getBody();
    }

    public function testCreateSendsTheCustomerIdAsCustomerUserIdAndNeverLogsIt(): void
    {
        $logger = new RecordingLogger();
        $http = self::http([[201, self::code(['stats' => null])]]);
        $code = self::client($http, ['logger' => $logger])->referralCodes->create([
            'programId' => 'rpg_1',
            'owner' => ['type' => 'person', 'customerId' => self::CUSTOMER_ID, 'displayName' => self::DISPLAY_NAME],
            'code' => 'lagosfair',
            'validUntil' => new \DateTimeImmutable('2027-02-01T01:00:00+01:00'),
            'maxUses' => 500,
            'platforms' => ['ios', 'android'],
            'countries' => ['NG'],
        ]);
        $r = $http->requests[0];
        self::assertSame('POST', $r->getMethod());
        self::assertSame('/v1/referral-codes', $r->getUri()->getPath());
        self::assertNotSame('', $r->getHeaderLine('Idempotency-Key'));
        self::assertSame('{"program_id":"rpg_1","owner":{"type":"person","customer_user_id":"CUS-77-secret","display_name":"Ada Secret-Name"},"code":"lagosfair","valid_until":"2027-02-01T00:00:00Z","max_uses":500,"platforms":["ios","android"],"countries":["NG"]}', self::bodyText($http, 0));
        self::assertSame('cod_1', $code->id);
        self::assertSame('person', $code->owner->type);
        self::assertSame('rfr_1', $code->owner->referrerId);
        self::assertNull($code->stats);
        self::assertSame('usr_1', $code->createdBy?->id);
        $logged = json_encode($logger->lines, \JSON_THROW_ON_ERROR);
        self::assertStringNotContainsString(self::CUSTOMER_ID, $logged);
        self::assertStringNotContainsString(self::DISPLAY_NAME, $logged);
    }

    public function testOtherOwnerShapesAndGenerate(): void
    {
        $http = self::http([[201, self::code()], [201, self::code()], [201, self::code()]]);
        $codes = self::client($http)->referralCodes;
        $codes->create(['programId' => 'rpg_1', 'owner' => ['type' => 'partner', 'partnerId' => 'prt_1'], 'generate' => true]);
        $codes->create(['programId' => 'rpg_1', 'owner' => ['type' => 'campaign', 'name' => 'Radio Lagos'], 'code' => 'RADIOLAGOS', 'label' => 'Radio']);
        $codes->create(['programId' => 'rpg_1', 'owner' => ['type' => 'campaign', 'referrerId' => 'rfr_9'], 'code' => 'RADIO2', 'validFrom' => '2026-12-24T00:00:00Z']);
        self::assertSame('{"program_id":"rpg_1","owner":{"type":"partner","partner_id":"prt_1"},"generate":true}', self::bodyText($http, 0));
        self::assertSame('{"program_id":"rpg_1","owner":{"type":"campaign","name":"Radio Lagos"},"code":"RADIOLAGOS","label":"Radio"}', self::bodyText($http, 1));
        self::assertSame('{"program_id":"rpg_1","owner":{"type":"campaign","referrer_id":"rfr_9"},"code":"RADIO2","valid_from":"2026-12-24T00:00:00Z"}', self::bodyText($http, 2));
    }

    public function testLocalChecksSendNothing(): void
    {
        $http = self::http([]);
        $codes = self::client($http)->referralCodes;
        $cases = [
            'program_id' => static fn() => $codes->create(['programId' => '', 'owner' => ['type' => 'partner', 'partnerId' => 'prt_1'], 'generate' => true]),
            'owner' => static fn() => $codes->create(['programId' => 'rpg_1', 'generate' => true]), // @phpstan-ignore argument.type
            'customer_id' => static fn() => $codes->create(['programId' => 'rpg_1', 'owner' => ['type' => 'person', 'customerId' => ''], 'generate' => true]),
            'code_id' => static fn() => $codes->get(''),
            'code' => static fn() => $codes->check(''),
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
        foreach ([
            static fn() => $codes->update('', ['label' => 'x']),
            static fn() => $codes->disable(''),
            static fn() => $codes->enable(''),
            static fn() => $codes->update('cod_1', ['owner' => ['type' => 'person', 'customerId' => '']]),
        ] as $i => $call) {
            try {
                $call();
                self::fail("{$i}: no exception");
            } catch (InvalidRequestException $e) {
                self::assertSame(3 === $i ? 'customer_id' : 'code_id', $e->getParam());
            }
        }
        self::assertCount(0, $http->requests);
    }

    public function testUpdateSendsOnlyTheGivenKeysAndNullClears(): void
    {
        $http = self::http([[200, self::code(['label' => null, 'valid_until' => null])], [200, self::code()]]);
        $codes = self::client($http)->referralCodes;
        $code = $codes->update('cod_1', ['maxUses' => 1000, 'validUntil' => null, 'label' => null, 'validFrom' => null]);
        self::assertSame('PATCH', $http->requests[0]->getMethod());
        self::assertSame('/v1/referral-codes/cod_1', $http->requests[0]->getUri()->getPath());
        self::assertSame('{"valid_from":null,"valid_until":null,"max_uses":1000,"label":null}', self::bodyText($http, 0));
        self::assertNull($code->label);
        self::assertNull($code->validUntil);
        $codes->update('cod_1', ['owner' => ['type' => 'person', 'customerId' => self::CUSTOMER_ID], 'code' => 'LAGOS2027', 'programId' => 'rpg_2', 'platforms' => ['web'], 'countries' => []]);
        self::assertSame('{"owner":{"type":"person","customer_user_id":"CUS-77-secret"},"platforms":["web"],"countries":[],"code":"LAGOS2027","program_id":"rpg_2"}', self::bodyText($http, 1));
    }

    public function testListPagesLazilyWithTheCursorAndKeepsTheFilters(): void
    {
        $http = self::http([
            [200, ['object' => 'list', 'data' => [self::code(), self::code(['id' => 'cod_2', 'origin' => 'program', 'created_by' => null])], 'has_more' => true, 'next_cursor' => 'cod_2']],
            [200, ['object' => 'list', 'data' => [self::code(['id' => 'cod_3'])], 'has_more' => false, 'next_cursor' => null]],
        ]);
        $codes = self::client($http)->referralCodes;
        $ids = [];
        foreach ($codes->list(['programId' => 'rpg_1', 'status' => 'active', 'ownerType' => 'person', 'q' => 'lagos', 'limit' => 2]) as $code) {
            self::assertInstanceOf(ReferralCode::class, $code);
            $ids[] = $code->id;
        }
        self::assertSame(['cod_1', 'cod_2', 'cod_3'], $ids);
        self::assertSame('program_id=rpg_1&status=active&owner_type=person&q=lagos&limit=2', $http->requests[0]->getUri()->getQuery());
        self::assertSame('program_id=rpg_1&status=active&owner_type=person&q=lagos&limit=2&starting_after=cod_2', $http->requests[1]->getUri()->getQuery());
        self::assertSame('', self::bodyText($http, 0));

        $lazy = self::http([[200, ['object' => 'list', 'data' => [self::code(), self::code()], 'has_more' => true, 'next_cursor' => 'cod_1']]]);
        foreach (self::client($lazy)->referralCodes->list(['origin' => 'custom', 'referrerId' => 'rfr_1', 'partnerId' => 'prt_1']) as $code) {
            break;
        }
        self::assertCount(1, $lazy->requests);
        self::assertSame('origin=custom&referrer_id=rfr_1&partner_id=prt_1', $lazy->requests[0]->getUri()->getQuery());
    }

    public function testListPageAndTheTypedCode(): void
    {
        $http = self::http([[200, ['object' => 'list', 'data' => [self::code(['future_field' => ['a' => 1]])], 'has_more' => true, 'next_cursor' => 'cod_1']]]);
        $page = self::client($http)->referralCodes->listPage(['status' => 'disabled', 'limit' => 1, 'startingAfter' => 'cod_0', 'endingBefore' => 'cod_9']);
        self::assertSame('status=disabled&limit=1&starting_after=cod_0&ending_before=cod_9', $http->requests[0]->getUri()->getQuery());
        self::assertSame('list', $page->object);
        self::assertTrue($page->hasMore);
        self::assertSame('cod_1', $page->nextCursor);
        $code = $page->data[0];
        self::assertSame('LAGOSFAIR', $code->code);
        self::assertSame('custom', $code->origin);
        self::assertSame(['ios', 'android'], $code->platforms);
        self::assertSame(['NG'], $code->countries);
        self::assertSame(500, $code->maxUses);
        self::assertTrue($code->locked);
        self::assertNull($code->codeUrl);
        self::assertSame(7, $code->stats?->signUps);
        self::assertSame(3, $code->stats->newPayingCustomers);
        self::assertSame('NGN', $code->stats->confirmedRevenue[0]->currency);
        self::assertSame(1250000, $code->stats->confirmedRevenue[0]->amountMinor);
        self::assertSame(['a' => 1], $code['future_field']);
        self::assertStringContainsString('"future_field":{"a":1}', json_encode($page, \JSON_THROW_ON_ERROR));
        self::assertSame('https://ciz.to/abc123', $code['url']);
    }

    public function testDisableEnableCheckAndSuggest(): void
    {
        $http = self::http([
            [200, self::code(['status' => 'disabled'])],
            [200, self::code()],
            [200, ['object' => 'referral_code_check', 'code' => 'LAGOSFAIR', 'available' => false, 'reason' => 'taken', 'message' => 'This code is already in use', 'suggestions' => ['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C'], 'livemode' => false]],
            [200, ['object' => 'referral_code_suggestion', 'code' => 'K7M2QX9A', 'livemode' => false]],
        ]);
        $codes = self::client($http)->referralCodes;
        self::assertSame('disabled', $codes->disable('cod_1')->status);
        self::assertSame('active', $codes->enable('cod_1')->status);
        $check = $codes->check('lagosfair');
        self::assertFalse($check->available);
        self::assertSame('taken', $check->reason);
        self::assertSame(['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C'], $check->suggestions);
        self::assertSame('K7M2QX9A', $codes->suggest()->code);
        self::assertSame(['/v1/referral-codes/cod_1/disable', '/v1/referral-codes/cod_1/enable', '/v1/referral-codes/check', '/v1/referral-codes/generate'], \array_map(static fn($r): string => $r->getUri()->getPath(), $http->requests));
        foreach ($http->requests as $r) {
            self::assertSame('POST', $r->getMethod());
        }
        self::assertSame('', self::bodyText($http, 0));
        self::assertSame('', self::bodyText($http, 1));
        self::assertSame('{"code":"lagosfair"}', self::bodyText($http, 2));
        self::assertSame('', self::bodyText($http, 3));
    }

    public function testRefusalsAreTypedErrors(): void
    {
        $http = self::http([
            [409, ['error' => ['type' => 'conflict', 'code' => 'code_taken', 'message' => 'This code is already in use', 'param' => 'code', 'request_id' => 'req_1', 'suggestions' => ['K7M2QX9A']]]],
            [403, ['error' => ['type' => 'permission', 'code' => 'custom_referral_codes_unavailable', 'message' => 'Not turned on.', 'param' => null, 'request_id' => 'req_2']]],
        ]);
        $codes = self::client($http)->referralCodes;
        try {
            $codes->create(['programId' => 'rpg_1', 'owner' => ['type' => 'campaign', 'name' => 'Radio Lagos'], 'code' => 'LAGOSFAIR']);
            self::fail('no exception');
        } catch (ConflictException $e) {
            self::assertSame('code_taken', $e->getErrorCode());
            self::assertSame('code', $e->getParam());
            self::assertSame(409, $e->getHttpStatus());
        }
        $this->expectException(PermissionException::class);
        $codes->get('cod_1');
    }
}
