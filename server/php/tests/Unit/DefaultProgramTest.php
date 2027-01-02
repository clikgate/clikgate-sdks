<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\Enum\EventType;
use Clikgate\Exception\ConflictException;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Webhooks;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;

final class DefaultProgramTest extends TestCase
{
    private const KEY = 'cg_test_unit000000000000';
    private const PROGRAM = ['object' => 'referral_program', 'id' => 'rpg_1', 'name' => 'Ada referrals', 'status' => 'active', 'is_default' => true, 'default_for_app_id' => null, 'locked' => false, 'archived_at' => null, 'qualification' => null, 'reward' => ['referrer' => ['amount_minor' => 50000, 'currency' => 'NGN']]];

    private function client(RecordingClient $http): Clikgate
    {
        return new Clikgate(['apiKey' => self::KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false, 'maxRetries' => 0]);
    }

    private static function json(int $status, mixed $body): \Closure
    {
        return static fn(): ResponseInterface => new Response($status, ['Content-Type' => 'application/json'], json_encode($body, \JSON_THROW_ON_ERROR));
    }

    public function testDefaultReferrerPostsToTheDefaultProgramme(): void
    {
        $http = new RecordingClient(self::json(201, ['object' => 'referrer', 'id' => 'rfr_1', 'program_id' => 'rpg_default', 'customer_user_id' => 'user-42', 'code' => 'ADA42']));
        $c = $this->client($http);
        $referrer = $c->referrals->getOrCreateDefaultReferrer(['customerId' => 'user-42', 'displayName' => 'Ada']);
        self::assertTrue($referrer->created);
        self::assertSame('rpg_default', $referrer->programId);
        $c->referrals->getOrCreateDefaultReferrer(['customerId' => 'user-42', 'appId' => 'app_1']);
        self::assertSame('/v1/referral-programs/default/referrers', $http->requests[0]->getUri()->getPath());
        self::assertSame([['customer_user_id' => 'user-42', 'display_name' => 'Ada'], ['customer_user_id' => 'user-42', 'app_id' => 'app_1']], $http->bodies());
    }

    public function testEmptyAppIdIsRefusedLocallyAndNoDestinationIsAConflict(): void
    {
        $http = new RecordingClient(self::json(409, ['error' => ['type' => 'conflict', 'code' => 'no_destination', 'message' => 'Add your website or app.', 'param' => 'program_id']]));
        $c = $this->client($http);
        try {
            $c->referrals->getOrCreateDefaultReferrer(['customerId' => 'user-42', 'appId' => '']);
            self::fail('expected an InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('app_id', $e->getParam());
            self::assertNull($e->getHttpStatus());
        }
        self::assertCount(0, $http->requests);
        $this->expectException(ConflictException::class);
        $c->referrals->getOrCreateDefaultReferrer(['customerId' => 'user-42']);
    }

    public function testProgrammeMethods(): void
    {
        $http = new RecordingClient(self::json(200, self::PROGRAM));
        $c = $this->client($http);
        $archived = $c->referrals->archiveProgram('rpg_1');
        self::assertSame('500.00', $archived->reward?->referrer?->amount);
        self::assertNull($archived->qualification);
        self::assertTrue($archived->isDefault);
        $c->referrals->restoreProgram('rpg_1');
        $c->referrals->pauseProgram('rpg_1');
        $c->referrals->resumeProgram('rpg_1');
        $c->referrals->makeDefaultProgram('rpg_1');
        $c->referrals->makeDefaultProgram('rpg_1', ['appId' => 'app_1']);
        $seen = \array_map(static fn($r): string => $r->getMethod() . ' ' . $r->getUri()->getPath() . ' ' . $r->getBody(), $http->requests);
        self::assertSame([
            'DELETE /v1/referral-programs/rpg_1 ',
            'POST /v1/referral-programs/rpg_1/restore ',
            'POST /v1/referral-programs/rpg_1/pause ',
            'POST /v1/referral-programs/rpg_1/resume ',
            'POST /v1/referral-programs/rpg_1/make-default {}',
            'POST /v1/referral-programs/rpg_1/make-default {"app_id":"app_1"}',
        ], $seen);
    }

    public function testAsAlreadyReferred(): void
    {
        $secret = 'whsec_unit_default';
        $object = ['id' => 'ref_2', 'object' => 'referral', 'program_id' => 'rpg_2', 'referrer_id' => 'rfr_1', 'status' => 'already_referred', 'reason' => 'already_referred', 'winning_referral_id' => 'ref_1', 'winning_program_id' => 'rpg_1', 'created_at' => '2026-11-24T09:00:00Z'];
        $verify = static function (string $type) use ($secret, $object): \Clikgate\Model\WebhookEvent {
            $body = json_encode(['id' => 'evt_1', 'object' => 'event', 'type' => $type, 'api_version' => '2026-10-01', 'created_at' => '2026-11-24T09:00:00Z', 'organization_id' => 'org_1', 'livemode' => false, 'data' => ['object' => $object]], \JSON_THROW_ON_ERROR);
            $t = 1_793_016_000;

            return Webhooks::verify($body, "t={$t},v1=" . hash_hmac('sha256', "{$t}.{$body}", $secret), $secret, 300, $t);
        };
        $event = $verify(EventType::ReferralAlreadyReferred);
        self::assertSame('rpg_1', $event->asAlreadyReferred()?->winningProgramId);
        self::assertSame('ref_1', $event->asReferral()?->winningReferralId);
        self::assertNull($verify(EventType::ReferralQualified)->asAlreadyReferred());
    }
}
