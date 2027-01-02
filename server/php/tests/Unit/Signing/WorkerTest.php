<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\HttpApi;
use Clikgate\Signing\HttpResponse;
use Clikgate\Signing\Keys;
use Clikgate\Signing\Signatures;
use Clikgate\Signing\Signer;
use Clikgate\Signing\Worker;
use PHPUnit\Framework\TestCase;

/** The outgoing connection against a stand-in for Clikgate's signing queue. */
final class WorkerTest extends TestCase
{
    /** @param array<string, mixed> $extra */
    private static function signer(TestClock $clock, array $extra = [], ?MemoryLogger $logger = null): Signer
    {
        $signer = Signer::create($extra + [
            'key' => Fixtures::secret('ed25519 live key 1'),
            'backupKey' => Fixtures::secret('ed25519 backup key 1'),
            'testKey' => Fixtures::secret('p256 test key 1'),
            'env' => [],
            'logger' => $logger ?? Fixtures::logger(),
            'now' => static fn(): int => $clock->nowMs(),
        ]);
        self::assertNotNull($signer);

        return $signer;
    }

    private static function worker(Signer $signer, FakeClikgate $fake, TestClock $clock, string $apiKey = 'cg_live_worker', ?MemoryLogger $logger = null, int $wait = 0): Worker
    {
        return new Worker($signer, new HttpApi($apiKey, 'https://api.clikgate.com', $fake, 'tests'), $wait, 4, $logger, 'tests', $clock, static fn(): float => 0.5);
    }

    /** @return list<string> */
    private static function registered(): array
    {
        return \array_map(Fixtures::publicText(...), ['ed25519 live key 1', 'ed25519 backup key 1', 'p256 test key 1']);
    }

    public function testThreeServersSignEachRequestExactlyOnce(): void
    {
        $clock = Fixtures::clock();
        $requests = [];
        for ($i = 0; $i < 30; ++$i) {
            $mode = 0 === $i % 3 ? 'test' : 'live';
            $requests[] = Fixtures::request(\sprintf('sgr_%026d', $i), $mode, [Fixtures::document($mode, 1, \sprintf('iam_%026d', $i))]);
        }
        $fake = new FakeClikgate(self::registered(), $requests, static fn(): int => intdiv($clock->nowMs(), 1000));
        $workers = [];
        for ($i = 0; $i < 3; ++$i) {
            $workers[] = self::worker(self::signer($clock), $fake, $clock);
        }
        for ($round = 0; $round < 20; ++$round) {
            foreach ($workers as $worker) {
                $worker->pollOnce();
            }
        }
        self::assertSame(30, $fake->state['leases'], 'each request is leased once');
        foreach ($fake->state['requests'] as $id => $item) {
            self::assertSame('signed', $item['status'], $id);
            self::assertCount(1, $item['leased_to'], $id);
            $kids = array_column($item['result']['signatures'][0], 'kid');
            self::assertSame('test' === $item['request']['mode'] ? ['vsdzfifgvomztp5m'] : ['njqwrd5z7c3fhqdz', 'j4ifijqjvixs2b3h'], $kids, $id);
        }
        $servers = array_unique(array_merge(...\array_map(static fn(array $item): array => $item['leased_to'], array_values($fake->state['requests']))));
        self::assertCount(3, $servers, 'the work is shared');
        self::assertCount(3, $fake->state['presence']);
    }

    public function testALeaseThatRanOutGoesToAnotherServerAndTheLateAnswerIsNotTaken(): void
    {
        $clock = Fixtures::clock();
        $fake = new FakeClikgate(self::registered(), [Fixtures::request('sgr_01JE0000000000000000000030')], static fn(): int => intdiv($clock->nowMs(), 1000));
        $slow = new HttpApi('cg_live_slow', 'https://api.clikgate.com', $fake, 'tests');
        // This server has no backup key, so its answer differs from the other's
        $slowSigner = self::signer($clock, ['backupKey' => []]);
        $lease = $slow->lease((new Worker($slowSigner, $slow, sdk: 'tests'))->leaseBody());
        self::assertCount(1, $lease['requests']);
        // The first server stalls past its 30-second lease
        $clock->ms += 31_000;
        $other = self::worker(self::signer($clock), $fake, $clock);
        self::assertSame(1, $other->pollOnce());
        self::assertSame('signed', $fake->state['requests']['sgr_01JE0000000000000000000030']['status']);
        $late = $slowSigner->handle($lease['requests'][0]['request']);
        self::assertSame('already_completed', $slow->result('sgr_01JE0000000000000000000030', $lease['requests'][0]['lease_id'], $late));
        self::assertSame(2, $fake->state['leases']);
    }

    public function testAnswerWithAnExpiredLeaseIsRefused(): void
    {
        $clock = Fixtures::clock();
        $fake = new FakeClikgate(self::registered(), [Fixtures::request('sgr_01JE0000000000000000000031')], static fn(): int => intdiv($clock->nowMs(), 1000));
        $api = new HttpApi('cg_live_slow', 'https://api.clikgate.com', $fake, 'tests');
        $signer = self::signer($clock);
        $lease = $api->lease((new Worker($signer, $api, sdk: 'tests'))->leaseBody());
        $clock->ms += 31_000;
        self::assertSame('lease_expired', $api->result('sgr_01JE0000000000000000000031', $lease['requests'][0]['lease_id'], $signer->handle($lease['requests'][0]['request'])));
        // Offered again, it is signed
        self::assertSame(1, self::worker($signer, $fake, $clock)->pollOnce());
        self::assertSame('signed', $fake->state['requests']['sgr_01JE0000000000000000000031']['status']);
    }

    public function testARevokedMainKeyIsDroppedAndTheBackupKeySigns(): void
    {
        $clock = Fixtures::clock();
        $fake = new FakeClikgate(self::registered(), [Fixtures::request('sgr_01JE0000000000000000000032')], static fn(): int => intdiv($clock->nowMs(), 1000));
        $fake->state['revoked']['njqwrd5z7c3fhqdz'] = true;
        $logger = Fixtures::logger();
        $worker = self::worker(self::signer($clock, [], $logger), $fake, $clock, 'cg_live_worker', $logger);
        self::assertSame(1, $worker->pollOnce());
        $item = $fake->state['requests']['sgr_01JE0000000000000000000032'];
        self::assertSame('signed', $item['status']);
        self::assertSame(['j4ifijqjvixs2b3h'], array_column($item['result']['signatures'][0], 'kid'));
        self::assertContains('signing_key_revoked', $logger->codes('warning'));
        // The next lease no longer lists the revoked key
        $body = $worker->leaseBody();
        self::assertSame(['j4ifijqjvixs2b3h', 'vsdzfifgvomztp5m'], array_column($body['keys'], 'kid'));
    }

    public function testWithoutABackupKeyARevokedMainKeyRefusesWithItsReason(): void
    {
        $clock = Fixtures::clock();
        $fake = new FakeClikgate(self::registered(), [Fixtures::request('sgr_01JE0000000000000000000033')], static fn(): int => intdiv($clock->nowMs(), 1000));
        $fake->state['revoked']['njqwrd5z7c3fhqdz'] = true;
        $worker = self::worker(self::signer($clock, ['backupKey' => []]), $fake, $clock);
        $worker->pollOnce();
        $item = $fake->state['requests']['sgr_01JE0000000000000000000033'];
        self::assertSame('refused', $item['status']);
        self::assertSame('signing_key_revoked', $item['result']['reasons'][0]['code']);
    }

    public function testATestApiKeyIsOfferedTestRequestsOnly(): void
    {
        $clock = Fixtures::clock();
        $fake = new FakeClikgate(self::registered(), [Fixtures::request('sgr_01JE0000000000000000000034'), Fixtures::request('sgr_01JE0000000000000000000035', 'test')], static fn(): int => intdiv($clock->nowMs(), 1000));
        $worker = self::worker(self::signer($clock), $fake, $clock, 'cg_test_worker');
        self::assertSame(['test'], $worker->modes());
        self::assertSame(1, $worker->pollOnce());
        self::assertSame('pending', $fake->state['requests']['sgr_01JE0000000000000000000034']['status']);
        self::assertSame('signed', $fake->state['requests']['sgr_01JE0000000000000000000035']['status']);
        $signature = $fake->state['requests']['sgr_01JE0000000000000000000035']['result']['signatures'][0][0];
        self::assertTrue(Signatures::verifyDocument(Keys::parsePublicKey(Fixtures::publicText('p256 test key 1')), 'inapp-message', Fixtures::document('test'), $signature));
    }

    public function testFailuresBackOffWithJitterAndARefusedKeyWaitsAMinute(): void
    {
        $clock = Fixtures::clock();
        $logger = Fixtures::logger();
        $down = new FakeHttp(static fn(): HttpResponse => throw new \RuntimeException('connection refused'));
        $worker = new Worker(self::signer($clock), new HttpApi('cg_live_x', 'https://api.clikgate.com', $down, 'tests'), 0, 4, $logger, 'tests', $clock, static fn(): float => 0.5);
        $worker->run(null, 5);
        self::assertSame([500, 1000, 2000, 4000, 8000], $clock->sleeps);
        self::assertSame(['signing_connection_failed'], $logger->codes('warning'));

        $clock = Fixtures::clock();
        $logger = Fixtures::logger();
        $refused = new FakeHttp(static fn(): HttpResponse => new HttpResponse(401, '{"error":{"code":"invalid_api_key","message":"no"}}'));
        $worker = new Worker(self::signer($clock), new HttpApi('cg_live_x', 'https://api.clikgate.com', $refused, 'tests'), 0, 4, $logger, 'tests', $clock);
        $worker->run(null, 3);
        self::assertSame([60_000, 60_000, 60_000], $clock->sleeps);
        self::assertSame(['signing_connection_refused'], $logger->codes('error'), 'logged once');
    }

    public function testAnEmptyAnswerThatCameBackAtOnceWaitsASecond(): void
    {
        $clock = Fixtures::clock();
        $fake = new FakeClikgate(self::registered(), [], static fn(): int => intdiv($clock->nowMs(), 1000));
        $worker = self::worker(self::signer($clock), $fake, $clock);
        $worker->run(null, 3);
        self::assertSame([1000, 1000, 1000], $clock->sleeps);
        $stopped = self::worker(self::signer($clock), $fake, $clock);
        $calls = 0;
        $stopped->run(static function () use (&$calls): bool {
            return ++$calls > 2;
        });
        self::assertFalse($stopped->isRunning());
    }

    public function testAKeyThatCannotSignLeavesTheRequestOpen(): void
    {
        $clock = Fixtures::clock();
        $fake = new FakeClikgate(self::registered(), [Fixtures::request('sgr_01JE0000000000000000000036')], static fn(): int => intdiv($clock->nowMs(), 1000));
        $broken = new class (Vectors::key('ed25519 live key 1')['publicKey']) implements \Clikgate\Signing\SigningKey {
            public function __construct(private readonly \Clikgate\Signing\PublicKey $key) {}

            public function publicKey(): \Clikgate\Signing\PublicKey
            {
                return $this->key;
            }

            public function source(): string
            {
                return 'gcp-kms';
            }

            public function sign(string $input): string
            {
                throw new \RuntimeException('Google Cloud KMS answered 503 (UNAVAILABLE)');
            }
        };
        $logger = Fixtures::logger();
        $worker = self::worker(self::signer($clock, ['key' => $broken, 'backupKey' => []], $logger), $fake, $clock, 'cg_live_worker', $logger);
        self::assertSame(1, $worker->pollOnce());
        self::assertSame('leased', $fake->state['requests']['sgr_01JE0000000000000000000036']['status'], 'no answer: the lease runs out');
        self::assertContains('signing_failed', $logger->codes('error'));
        self::assertContains('signing_result_failed', $logger->codes('warning'));
    }
}
