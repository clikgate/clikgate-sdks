<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Enum\DeliveryFailReason;
use Clikgate\Enum\EventType;
use Clikgate\Enum\RejectReason;
use Clikgate\Exception\ConflictException;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\PermissionException;
use Clikgate\Model\CreatorEarning;
use Clikgate\Webhooks;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;

final class CreatorProgrammeTest extends TestCase
{
    private const KEY = 'cg_live_unit000000000000';
    private const EXTERNAL_USER_ID = 'app-user-secret-7781';
    private const NOTE = 'KYC secret note';
    private const EMAIL = 'tola-secret@example.com';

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
    private static function earning(array $extra = []): array
    {
        return $extra + [
            'object' => 'partner_earning', 'id' => 'pen_1', 'program_id' => 'ppg_1', 'partner_id' => 'prt_1', 'kind' => 'rule',
            'status' => 'earned', 'reward_type' => 'in_app', 'amount_minor' => 0, 'currency' => 'NGN', 'reward_label' => '1 month Premium',
            'reward_key' => 'premium_1m', 'quantity' => 1, 'value_minor' => 250000, 'hold_until' => '2027-01-10T00:00:00Z',
            'hold_extended_days' => 0, 'delivery' => 'server', 'delivery_status' => null, 'livemode' => true, 'future_field' => 'kept',
        ];
    }

    /**
     * @param array<string, mixed> $error
     *
     * @return array<string, mixed>
     */
    private static function error(array $error): array
    {
        return ['error' => $error + ['type' => 'invalid_request', 'message' => 'No.', 'param' => null, 'request_id' => 'req_1']];
    }

    private static function body(RecordingClient $http, int $i = 0): string
    {
        return (string) $http->requests[$i]->getBody();
    }

    public function testApproveRejectHoldAndReverseCallTheEarningRoutes(): void
    {
        $logger = new RecordingLogger();
        $http = self::http([[200, self::earning(['status' => 'approved'])], [200, self::earning(['status' => 'removed'])], [200, self::earning(['status' => 'on_hold', 'hold_extended_days' => 30])], [200, self::earning(['status' => 'reversed'])]]);
        $cp = self::client($http, ['logger' => $logger])->creatorProgramme;

        $approved = $cp->approve('ppg_1', 'pen_1');
        self::assertInstanceOf(CreatorEarning::class, $approved);
        self::assertSame('approved', $approved->status);
        self::assertSame('1 month Premium', $approved->rewardLabel);
        self::assertSame(250000, $approved->valueMinor);
        self::assertTrue($approved->livemode);
        self::assertSame('kept', $approved['future_field']);
        self::assertSame('POST', $http->requests[0]->getMethod());
        self::assertSame('/v1/partner-programs/ppg_1/earnings/pen_1/approve', $http->requests[0]->getUri()->getPath());
        self::assertSame('', self::body($http, 0));
        self::assertNotSame('', $http->requests[0]->getHeaderLine('Idempotency-Key'));

        $cp->reject('ppg_1', 'pen_1', ['reasonCode' => RejectReason::NotEligible, 'note' => self::NOTE]);
        self::assertSame('/v1/partner-programs/ppg_1/earnings/pen_1/reject', $http->requests[1]->getUri()->getPath());
        self::assertSame('{"reason_code":"not_eligible","note":"KYC secret note"}', self::body($http, 1));

        $held = $cp->hold('ppg_1', 'pen_1', ['days' => 30, 'reasonCode' => RejectReason::Other]);
        self::assertSame('{"days":30,"reason_code":"other"}', self::body($http, 2));
        self::assertSame(30, $held->holdExtendedDays);

        $cp->reverse('ppg_1', 'pen_1', ['reasonCode' => RejectReason::Refunded]);
        self::assertSame('/v1/partner-programs/ppg_1/earnings/pen_1/reverse', $http->requests[3]->getUri()->getPath());
        self::assertSame('{"reason_code":"refunded"}', self::body($http, 3));

        self::assertStringNotContainsString(self::NOTE, json_encode($logger->lines, \JSON_THROW_ON_ERROR));
    }

    public function testDeliveryCalls(): void
    {
        $http = self::http([[200, self::earning(['status' => 'applied', 'delivery_status' => 'delivered'])], [200, self::earning()], [200, self::earning()], [200, self::earning()], [200, self::earning()]]);
        $cp = self::client($http)->creatorProgramme;

        $delivered = $cp->markDelivered('ppg_1', 'pen_1', ['reference' => 'GRANT-1']);
        self::assertSame('delivered', $delivered->deliveryStatus);
        self::assertSame('/v1/partner-programs/ppg_1/earnings/pen_1/delivered', $http->requests[0]->getUri()->getPath());
        self::assertSame('{"reference":"GRANT-1"}', self::body($http, 0));

        $cp->markDelivered('ppg_1', 'pen_1');
        self::assertSame('{}', self::body($http, 1));

        $cp->markDeliveryFailed('ppg_1', 'pen_1', ['reason' => DeliveryFailReason::UserNotFound, 'note' => self::NOTE]);
        self::assertSame('/v1/partner-programs/ppg_1/earnings/pen_1/delivery-failed', $http->requests[2]->getUri()->getPath());
        self::assertSame('{"reason":"user_not_found","note":"KYC secret note"}', self::body($http, 2));

        $cp->retryDelivery('ppg_1', 'pen_1');
        self::assertSame('/v1/partner-programs/ppg_1/earnings/pen_1/retry-delivery', $http->requests[3]->getUri()->getPath());
        self::assertSame('', self::body($http, 3));

        $cp->markGiven('ppg_1', 'pen_1');
        self::assertSame('/v1/partner-programs/ppg_1/earnings/pen_1/mark-given', $http->requests[4]->getUri()->getPath());
        self::assertSame('{}', self::body($http, 4));
    }

    public function testLinkUnlinkAndAdjustmentNeverLogTheValues(): void
    {
        $logger = new RecordingLogger();
        $http = self::http([
            [200, ['object' => 'partner_user_link', 'partner_id' => 'prt_1', 'program_id' => 'ppg_1', 'linked' => true, 'external_user_id' => self::EXTERNAL_USER_ID, 'person_id' => 'per_1', 'linked_at' => '2027-01-02T09:00:00Z', 'livemode' => true]],
            [200, ['object' => 'partner_user_link', 'partner_id' => 'prt_1', 'program_id' => 'ppg_1', 'linked' => false, 'external_user_id' => null, 'person_id' => null, 'linked_at' => null, 'livemode' => true]],
            [201, ['object' => 'partner_statement_adjustment', 'id' => 'psa_1', 'program_id' => 'ppg_1', 'partner_id' => 'prt_1', 'month' => '2026-12', 'text' => self::NOTE, 'amount_minor' => -500000, 'currency' => 'NGN', 'livemode' => true]],
        ]);
        $cp = self::client($http, ['logger' => $logger])->creatorProgramme;

        $link = $cp->linkUser('ppg_1', 'prt_1', ['externalUserId' => self::EXTERNAL_USER_ID, 'personId' => 'per_1']);
        self::assertSame('PUT', $http->requests[0]->getMethod());
        self::assertSame('/v1/partner-programs/ppg_1/partners/prt_1/external-user', $http->requests[0]->getUri()->getPath());
        self::assertSame('{"external_user_id":"app-user-secret-7781","person_id":"per_1"}', self::body($http, 0));
        self::assertTrue($link->linked);
        self::assertSame(self::EXTERNAL_USER_ID, $link->externalUserId);

        $unlinked = $cp->unlinkUser('ppg_1', 'prt_1');
        self::assertSame('DELETE', $http->requests[1]->getMethod());
        self::assertSame('', self::body($http, 1));
        self::assertFalse($unlinked->linked);
        self::assertNull($unlinked->externalUserId);

        $adjustment = $cp->addStatementAdjustment('ppg_1', 'prt_1', ['month' => '2026-12', 'text' => self::NOTE, 'amountMinor' => -500000]);
        self::assertSame('/v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments', $http->requests[2]->getUri()->getPath());
        self::assertSame('{"text":"KYC secret note","amount_minor":-500000}', self::body($http, 2));
        self::assertSame(-500000, $adjustment->amountMinor);
        self::assertSame('psa_1', $adjustment->id);

        $logs = json_encode($logger->lines, \JSON_THROW_ON_ERROR);
        self::assertStringNotContainsString(self::EXTERNAL_USER_ID, $logs);
        self::assertStringNotContainsString(self::NOTE, $logs);
    }

    public function testListsPageLazilyAndCreatorsAreTyped(): void
    {
        $creator = ['object' => 'partner', 'id' => 'prt_1', 'program_id' => 'ppg_1', 'status' => 'active', 'display_name' => 'Tola', 'email' => self::EMAIL, 'code' => 'TOLA', 'external_user_id' => null, 'livemode' => true];
        $http = self::http([
            [200, ['object' => 'list', 'data' => [self::earning()], 'has_more' => true, 'next_cursor' => 'pen_1']],
            [200, ['object' => 'list', 'data' => [self::earning(['id' => 'pen_2'])], 'has_more' => false, 'next_cursor' => null]],
            [200, ['object' => 'list', 'data' => [$creator], 'has_more' => false, 'next_cursor' => null]],
            [200, $creator],
            [201, array_replace($creator, ['external_user_id' => self::EXTERNAL_USER_ID])],
        ]);
        $cp = self::client($http)->creatorProgramme;

        $ids = [];
        foreach ($cp->listEarnings('ppg_1', ['status' => 'awaiting_decision', 'rewardType' => 'in_app']) as $e) {
            $ids[] = $e->id;
        }
        self::assertSame(['pen_1', 'pen_2'], $ids);
        self::assertSame('status=awaiting_decision&reward_type=in_app', $http->requests[0]->getUri()->getQuery());
        self::assertSame('status=awaiting_decision&reward_type=in_app&starting_after=pen_1', $http->requests[1]->getUri()->getQuery());

        $page = $cp->listCreatorsPage('ppg_1', ['search' => 'tola', 'groupId' => 'pgr_1']);
        self::assertSame('/v1/partner-programs/ppg_1/partners', $http->requests[2]->getUri()->getPath());
        self::assertSame('search=tola&group_id=pgr_1', $http->requests[2]->getUri()->getQuery());
        self::assertSame('TOLA', $page->data[0]->code);
        self::assertFalse($page->hasMore);

        self::assertSame('prt_1', $cp->getCreator('ppg_1', 'prt_1')->id);
        self::assertSame('/v1/partner-programs/ppg_1/partners/prt_1', $http->requests[3]->getUri()->getPath());

        $added = $cp->addCreator('ppg_1', ['displayName' => 'Tola', 'email' => self::EMAIL, 'handles' => ['@tola'], 'sendInvitation' => false, 'externalUserId' => self::EXTERNAL_USER_ID]);
        self::assertSame('{"display_name":"Tola","email":"tola-secret@example.com","handles":["@tola"],"send_invitation":false,"external_user_id":"app-user-secret-7781"}', self::body($http, 4));
        self::assertSame(self::EXTERNAL_USER_ID, $added->externalUserId);
    }

    public function testLocalChecksSendNothing(): void
    {
        $http = self::http([]);
        $cp = self::client($http)->creatorProgramme;
        $cases = [
            'program_id' => static fn() => $cp->approve('', 'pen_1'),
            'earning_id' => static fn() => $cp->approve('ppg_1', ''),
            'partner_id' => static fn() => $cp->getCreator('ppg_1', ''),
            'reason_code' => static fn() => $cp->reject('ppg_1', 'pen_1', ['reasonCode' => '']),
            'days' => static fn() => $cp->hold('ppg_1', 'pen_1', ['reasonCode' => 'other']), // @phpstan-ignore argument.type
            'reason' => static fn() => $cp->markDeliveryFailed('ppg_1', 'pen_1', []), // @phpstan-ignore argument.type
            'external_user_id' => static fn() => $cp->linkUser('ppg_1', 'prt_1', ['externalUserId' => '']),
            'month' => static fn() => $cp->addStatementAdjustment('ppg_1', 'prt_1', ['month' => '', 'text' => 'x']),
            'text' => static fn() => $cp->addStatementAdjustment('ppg_1', 'prt_1', ['month' => '2026-12', 'text' => '']),
        ];
        foreach ($cases as $param => $call) {
            try {
                $call();
                self::fail("expected a local error for {$param}");
            } catch (InvalidRequestException $e) {
                self::assertSame('invalid_argument', $e->getErrorCode(), $param);
                self::assertSame($param, $e->getParam());
                self::assertNull($e->getHttpStatus());
            }
        }
        self::assertSame([], $http->requests);
    }

    public function testSettingsLinkedUserAndAdjustmentList(): void
    {
        $logger = new RecordingLogger();
        $milestone = ['object' => 'partner_milestone', 'id' => 'pml_1', 'program_id' => 'ppg_1', 'trigger' => 'install', 'goal_key' => null, 'count' => 100, 'amount_minor' => null,
            'reward' => ['type' => 'in_app', 'label' => '1 month Premium', 'reward_key' => 'premium_1m', 'quantity' => 1, 'value_minor' => 250000, 'delivery' => 'server'], 'created_at' => '2027-01-02T09:00:00Z', 'livemode' => true];
        $settings = ['object' => 'partner_decision_settings', 'program_id' => 'ppg_1', 'decision_mode' => 'business', 'decision_timeout_days' => 14, 'decision_timeout_action' => 'reject', 'delivery_overdue_hours' => 72, 'livemode' => true];
        $http = self::http([
            [200, ['object' => 'partner_user_link', 'partner_id' => 'prt_1', 'program_id' => 'ppg_1', 'linked' => true, 'external_user_id' => self::EXTERNAL_USER_ID, 'person_id' => null, 'linked_at' => '2027-01-02T09:00:00Z', 'linked_by' => 'usr_1', 'livemode' => true]],
            [200, ['object' => 'list', 'data' => [['object' => 'partner_statement_adjustment', 'id' => 'psa_1', 'month' => '2026-12', 'text' => self::NOTE, 'amount_minor' => -500000, 'created_by' => 'usr_1']]]],
            [200, $settings],
            [200, $settings],
            [200, ['object' => 'list', 'data' => [$milestone]]],
            [200, ['object' => 'list', 'data' => [$milestone]]],
            [200, ['object' => 'list', 'data' => []]],
        ]);
        $cp = self::client($http, ['logger' => $logger])->creatorProgramme;

        $link = $cp->getLinkedUser('ppg_1', 'prt_1');
        self::assertSame('GET', $http->requests[0]->getMethod());
        self::assertSame('/v1/partner-programs/ppg_1/partners/prt_1/external-user', $http->requests[0]->getUri()->getPath());
        self::assertSame('usr_1', $link->linkedBy);

        $notes = $cp->listStatementAdjustments('ppg_1', 'prt_1', '2026-12');
        self::assertSame('/v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments', $http->requests[1]->getUri()->getPath());
        self::assertSame('GET', $http->requests[1]->getMethod());
        self::assertSame('usr_1', $notes->data[0]->createdBy);

        self::assertSame('business', $cp->getDecisionSettings('ppg_1')->decisionMode);
        self::assertSame('/v1/partner-programs/ppg_1/decision-settings', $http->requests[2]->getUri()->getPath());

        $updated = $cp->updateDecisionSettings('ppg_1', ['decisionMode' => 'business', 'deliveryOverdueHours' => 24]);
        self::assertSame('PUT', $http->requests[3]->getMethod());
        self::assertSame('{"decision_mode":"business","delivery_overdue_hours":24}', self::body($http, 3));
        self::assertSame(14, $updated->decisionTimeoutDays);

        $list = $cp->getMilestones('ppg_1');
        self::assertSame('/v1/partner-programs/ppg_1/milestones', $http->requests[4]->getUri()->getPath());
        self::assertSame('premium_1m', $list->data[0]->reward?->rewardKey);
        self::assertSame(100, $list->data[0]->count);
        self::assertNull($list->data[0]->amountMinor);

        $cp->updateMilestones('ppg_1', [['id' => 'pml_1', 'trigger' => 'paid_order', 'count' => 10, 'amount_minor' => 1000000]]);
        self::assertSame('PUT', $http->requests[5]->getMethod());
        self::assertSame('{"milestones":[{"id":"pml_1","trigger":"paid_order","count":10,"amount_minor":1000000}]}', self::body($http, 5));
        self::assertSame([], $cp->updateMilestones('ppg_1', [])->data);
        self::assertSame('{"milestones":[]}', self::body($http, 6));

        try {
            $cp->updateMilestones('ppg_1', null);
            self::fail('expected an InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('milestones', $e->getParam());
        }
        try {
            $cp->listStatementAdjustments('ppg_1', 'prt_1', '');
            self::fail('expected an InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('month', $e->getParam());
        }
        self::assertCount(7, $http->requests);
        self::assertStringNotContainsString(self::EXTERNAL_USER_ID, json_encode($logger->lines, \JSON_THROW_ON_ERROR));
    }

    public function testRefusalsAreTypedErrors(): void
    {
        $http = self::http([
            [403, self::error(['type' => 'permission', 'code' => 'creator_rewards_automation_unavailable'])],
            [409, self::error(['type' => 'conflict', 'code' => 'clikgate_checks_flagged'])],
            [409, self::error(['type' => 'conflict', 'code' => 'settled_use_adjustment'])],
            [422, self::error(['type' => 'invalid_request', 'code' => 'hold_extension_limit', 'param' => 'days'])],
            [422, self::error(['type' => 'invalid_request', 'code' => 'test_mode_required'])],
            [403, self::error(['type' => 'permission', 'code' => 'live_mode_required'])],
        ]);
        $cp = self::client($http)->creatorProgramme;
        try {
            $cp->approve('ppg_1', 'pen_1');
            self::fail('expected a PermissionException');
        } catch (PermissionException $e) {
            self::assertSame('creator_rewards_automation_unavailable', $e->getErrorCode());
        }
        try {
            $cp->approve('ppg_1', 'pen_1');
            self::fail('expected a ConflictException');
        } catch (ConflictException $e) {
            self::assertSame('clikgate_checks_flagged', $e->getErrorCode());
        }
        try {
            $cp->reverse('ppg_1', 'pen_1', ['reasonCode' => 'refunded']);
            self::fail('expected a ConflictException');
        } catch (ConflictException $e) {
            self::assertSame('settled_use_adjustment', $e->getErrorCode());
        }
        try {
            $cp->hold('ppg_1', 'pen_1', ['days' => 30, 'reasonCode' => 'other']);
            self::fail('expected an InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('hold_extension_limit', $e->getErrorCode());
            self::assertSame('days', $e->getParam());
            self::assertSame(422, $e->getHttpStatus());
        }
        try {
            $cp->createTestReward('ppg_1');
            self::fail('expected an InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('test_mode_required', $e->getErrorCode());
        }
        try {
            $cp->linkUser('ppg_1', 'prt_1', ['externalUserId' => self::EXTERNAL_USER_ID]);
            self::fail('expected a PermissionException');
        } catch (PermissionException $e) {
            self::assertSame('live_mode_required', $e->getErrorCode());
            self::assertStringNotContainsString(self::EXTERNAL_USER_ID, $e->getMessage());
        }
        self::assertSame('/v1/partner-programs/ppg_1/test-reward', $http->requests[4]->getUri()->getPath());
    }

    public function testReasonCodeConstants(): void
    {
        self::assertSame(['duplicate_customer', 'refunded', 'account_closed', 'terms_broken', 'not_eligible', 'other'], RejectReason::all());
        self::assertSame(['user_not_found', 'account_closed', 'not_eligible', 'other'], DeliveryFailReason::all());
    }

    /** @param array<string, mixed> $object */
    private static function event(string $type, array $object): \Clikgate\Model\WebhookEvent
    {
        $secret = 'whsec_unit';
        $now = 1_793_016_000;
        $body = json_encode(['id' => 'evt_1', 'type' => $type, 'api_version' => '2026-01-01', 'created_at' => '2027-01-02T09:00:00Z', 'livemode' => true, 'data' => ['object' => $object]], \JSON_THROW_ON_ERROR);
        $sig = hash_hmac('sha256', $now . '.' . $body, $secret);

        return Webhooks::verify($body, "t={$now},v1={$sig}", $secret, 300, $now);
    }

    public function testTypedWebhookAccessorsMatchByFamily(): void
    {
        $reward = ['object' => 'partner_reward', 'earning_id' => 'pen_1', 'idempotency_key' => 'pen_1', 'program_id' => 'ppg_1', 'reward_key' => 'premium_1m', 'quantity' => 1,
            'external_user_id' => null, 'partner' => ['id' => 'prt_1', 'code' => 'TOLA', 'display_name' => 'Tola', 'email' => self::EMAIL],
            'action' => ['kind' => 'goal', 'goal_key' => 'signed_up'], 'checks' => ['result' => 'passed', 'category' => null], 'livemode' => true];
        $ev = self::event(EventType::PartnerRewardDeliveryRequested, $reward);
        $r = $ev->asCreatorReward();
        self::assertNotNull($r);
        self::assertSame('pen_1', $r->idempotencyKey);
        self::assertSame('TOLA', $r->partner?->code);
        self::assertSame('goal', $r->action?->kind);
        self::assertSame('passed', $r->checks?->result);
        self::assertNull($ev->asCreator());
        self::assertNull($ev->asCreatorCommission());

        $commission = self::event(EventType::PartnerEarningDecisionNeeded, ['object' => 'partner_commission', 'earning_id' => 'pen_1', 'idempotency_key' => 'partner_earning.decision_needed:pen_1', 'status' => 'needs_decision',
            'action' => ['kind' => 'order', 'order_id' => '#1', 'amount_minor' => 4500000], 'delivery_fail_reason' => null]);
        $c = $commission->asCreatorCommission();
        self::assertNotNull($c);
        self::assertSame('pen_1', $c->earningId);
        self::assertSame('#1', $c->action?->orderId);
        self::assertNull($c->id);
        self::assertNull($commission->asCreatorReward());

        $approved = self::event(EventType::PartnerEarningApproved, ['object' => 'partner_earning', 'id' => 'pen_2', 'kind' => 'rule', 'post_tag_id' => 'ptg_1', 'approved_at' => '2027-01-02T09:00:00Z']);
        $a = $approved->asCreatorCommission();
        self::assertNotNull($a);
        self::assertSame('pen_2', $a->id);
        self::assertSame('ptg_1', $a->postTagId);

        $linked = self::event(EventType::PartnerUserLinked, ['object' => 'partner_user_link', 'partner_id' => 'prt_1', 'program_id' => 'ppg_1', 'external_user_id' => 'u1', 'linked_at' => '2027-01-02T09:00:00Z', 'livemode' => true]);
        self::assertSame('u1', $linked->asCreatorUserLink()?->externalUserId);
        self::assertNull($linked->asCreator());
        self::assertNull($linked->asCreatorMilestone());
        $unlinked = self::event(EventType::PartnerUserUnlinked, ['object' => 'partner_user_link', 'partner_id' => 'prt_1', 'program_id' => 'ppg_1', 'external_user_id' => null, 'linked_at' => null, 'livemode' => true]);
        $u = $unlinked->asCreatorUserLink();
        self::assertNotNull($u);
        self::assertSame('prt_1', $u->partnerId);
        self::assertNull($u->externalUserId);
        self::assertNull($unlinked->asCreator());
        $partner = self::event('partner.approved', ['object' => 'partner', 'id' => 'prt_1']);
        self::assertSame('prt_1', $partner->asCreator()?->id);
        self::assertNull($partner->asCreatorUserLink());

        $milestone = self::event(EventType::PartnerMilestoneReached, ['object' => 'partner_milestone_award', 'id' => 'pma_1', 'milestone_id' => 'pml_1', 'trigger' => 'goal', 'goal_key' => null, 'count' => 10, 'earning_id' => null, 'reached_at' => '2027-01-02T09:00:00Z']);
        $m = $milestone->asCreatorMilestone();
        self::assertNotNull($m);
        self::assertSame('pma_1', $m->id);
        self::assertSame('pml_1', $m->milestoneId);
        self::assertSame('2027-01-02T09:00:00Z', $m->reachedAt);
        self::assertSame(10, $m->count);
        self::assertSame('goal', $m->trigger);
        self::assertNull($m->goalKey);
        self::assertNull($milestone->asCreator());
    }
}
