<?php

declare(strict_types=1);

namespace Clikgate\Signing;

use Clikgate\Http\Clock;
use Clikgate\Http\SystemClock;
use Psr\Log\LoggerInterface;

/**
 * The outgoing connection: the signer asks Clikgate for work, decides each request it is given, and sends the
 * answer back. Nothing is opened for Clikgate to call in. Several servers can run this at once: Clikgate gives
 * each request to one of them at a time and keeps the first valid answer, so each request is signed once.
 *
 * PHP has no long-lived process under PHP-FPM, so this runs from a worker command (`vendor/bin/clikgate-signer`,
 * `php artisan clikgate:signer`) that loops with {@see run()}. The commands ask with `wait_seconds` 0 by default
 * (each poll returns at once and the loop waits a second between empty polls); a worker built in code waits up to
 * 25 seconds per poll, like every other Clikgate SDK.
 */
final class Worker
{
    /** The shortest time between two polls that brought nothing, in milliseconds. */
    public const MIN_POLL_INTERVAL_MS = 1000;
    /** The longest wait after a failed poll, in milliseconds. */
    public const MAX_BACKOFF_MS = 30_000;
    /** The wait after Clikgate refused the API key, in milliseconds. */
    public const AUTH_BACKOFF_MS = 60_000;

    /** A random name for this process, so Clikgate can tell servers apart. Not a secret. */
    public readonly string $workerId;
    private bool $running = false;
    private bool $authWarned = false;
    private readonly int $waitSeconds;
    private readonly int $maxRequests;
    private readonly Clock $clock;
    /** @var \Closure(): float */
    private readonly \Closure $random;

    /**
     * @param int                  $waitSeconds how long one poll may wait for a request (0 to 25); 0 asks and returns at once
     * @param int                  $maxRequests how many requests one poll may bring back (1 to 10)
     * @param (callable(): float)|null $random
     */
    public function __construct(
        private readonly Signer $signer,
        private readonly ClikgateApi $api,
        int $waitSeconds = 25,
        int $maxRequests = 4,
        private readonly ?LoggerInterface $logger = null,
        private readonly ?string $sdk = null,
        ?Clock $clock = null,
        ?callable $random = null,
    ) {
        $this->workerId = bin2hex(random_bytes(16));
        $this->waitSeconds = max(0, min(25, $waitSeconds));
        $this->maxRequests = max(1, min(10, $maxRequests));
        $this->clock = $clock ?? new SystemClock();
        $this->random = null === $random ? static fn(): float => mt_rand() / (mt_getrandmax() + 1) : \Closure::fromCallable($random);
    }

    /** Full jitter: a random wait up to 500 ms doubled for each failure in a row, capped at 30 s. */
    public static function backoffMs(int $failures, float $random): int
    {
        return (int) floor($random * min(self::MAX_BACKOFF_MS, 500 * 2 ** min($failures, 16)));
    }

    /**
     * The modes this worker can sign for: those it has keys for, and with a test API key only Test.
     *
     * @return list<string>
     */
    public function modes(): array
    {
        $out = [];
        if ('live' === $this->api->mode() && [] !== $this->signer->signingKeys('live')) {
            $out[] = 'live';
        }
        if ([] !== $this->signer->signingKeys('test')) {
            $out[] = 'test';
        }

        return $out;
    }

    /**
     * The body of a lease call.
     *
     * @return array<string, mixed>
     */
    public function leaseBody(): array
    {
        $status = $this->signer->status();
        $keys = [];
        foreach ($status['keys'] as $key) {
            if (!$key['revoked']) {
                $keys[] = ['kid' => $key['key_id'], 'role' => $key['role']];
            }
        }
        $info = $this->signer->info();

        return [
            'protocol' => 1,
            'worker_id' => $this->workerId,
            'wait_seconds' => $this->waitSeconds,
            'max_requests' => $this->maxRequests,
            'modes' => $this->modes(),
            'keys' => $keys,
            'signer' => ['core' => Signer::VERSION, 'sdk' => $this->sdk ?? $info['sdk'], 'mode' => $status['mode'], 'rules' => $status['rules_digest'], 'tables' => $status['tables']],
        ];
    }

    /**
     * The modes this server's API key covers: a live API key both, a test API key only Test.
     *
     * @return list<string>
     */
    private function served(): array
    {
        return 'live' === $this->api->mode() ? ['live', 'test'] : ['test'];
    }

    /** @param array{lease_id: string, lease_seconds: int|float, request?: mixed} $leased */
    private function answer(array $leased): void
    {
        // Only the modes this server's API key covers: Clikgate is told which they are, and isn't taken at its word.
        // (Whether a key is loaded for the mode is the signer's own answer: no_key_for_mode, signing_key_revoked.)
        $response = $this->signer->handle($leased['request'] ?? null, ['modes' => $this->served()]);
        $id = \is_string($response['id'] ?? null) ? $response['id'] : '';
        $taken = $this->api->result($id, $leased['lease_id'], $response);
        if ('signature_rejected' === $taken) {
            $this->logger?->error("Clikgate signing: Clikgate didn't accept this server's signature. The public keys in Settings › Signing don't match the keys loaded here", ['clikgate_code' => 'signing_signature_rejected', 'request_id' => $id]);
        } elseif ('key_revoked' === $taken) {
            $this->logger?->error('Clikgate signing: this server signed with a revoked key. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) here', ['clikgate_code' => 'signing_key_revoked', 'request_id' => $id]);
        } elseif ('accepted' !== $taken) {
            // Another server answered first, or this one was too slow: nothing to do
            $this->logger?->debug("Clikgate signing: request {$id} was already answered ({$taken})", ['clikgate_code' => 'signing_result_not_needed']);
        }
    }

    /**
     * One poll: asks for requests, decides each and sends the answers. Returns how many requests it was given.
     * Throws when Clikgate can't be reached or refuses the call.
     */
    public function pollOnce(): int
    {
        if ([] === $this->modes()) {
            return 0;
        }
        $lease = $this->api->lease($this->leaseBody());
        $this->signer->noteRevoked($lease['revoked_key_ids']);
        // At most what was asked for, one after another: a poll never costs more than its requests
        $requests = \array_slice($lease['requests'], 0, $this->maxRequests);
        foreach ($requests as $leased) {
            try {
                $this->answer($leased);
            } catch (\Throwable) {
                // A key that couldn't sign, or an answer that couldn't be sent: the lease runs out and Clikgate offers the request again
                $this->logger?->warning("Clikgate signing: an answer couldn't be sent; Clikgate will offer the request again", ['clikgate_code' => 'signing_result_failed']);
            }
        }

        return \count($requests);
    }

    /**
     * Polls until {@see stop()} is called (from a signal handler or `$shouldStop`), or `$maxPolls` polls were made.
     * Never throws: failures wait with back-off and polling goes on; a refused API key is logged once and tried
     * again once a minute.
     *
     * @param (callable(): bool)|null $shouldStop asked before every poll
     */
    public function run(?callable $shouldStop = null, ?int $maxPolls = null): void
    {
        if ('test' === $this->api->mode() && [] !== $this->signer->signingKeys('live')) {
            $this->logger?->warning('Clikgate signing: this server holds a live signing key but is connected with a test API key. It takes Test requests only; a Live request is refused here', ['clikgate_code' => 'signing_test_api_key']);
        }
        $this->running = true;
        $failures = 0;
        $polls = 0;
        while ($this->running && (null === $maxPolls || $polls < $maxPolls)) {
            if (null !== $shouldStop && $shouldStop()) {
                break;
            }
            ++$polls;
            try {
                $started = $this->clock->nowMs();
                $given = $this->pollOnce();
                $failures = 0;
                $this->authWarned = false;
                if ([] === $this->modes()) {
                    $this->clock->sleepMs(self::AUTH_BACKOFF_MS);
                } elseif (0 === $given && $this->clock->nowMs() - $started < self::MIN_POLL_INTERVAL_MS) {
                    // An empty answer that came back at once must not turn into a busy loop
                    $this->clock->sleepMs(self::MIN_POLL_INTERVAL_MS);
                }
            } catch (\Throwable $e) {
                // stop() may have been called while the poll was waiting
                if (!$this->isRunning()) {
                    break;
                }
                if ($e instanceof ApiException && (401 === $e->status || 403 === $e->status)) {
                    if (!$this->authWarned) {
                        $this->logger?->error('Clikgate signing: Clikgate refused the API key for the signing connection. Signing waits until the key works', ['clikgate_code' => 'signing_connection_refused']);
                        $this->authWarned = true;
                    }
                    $this->clock->sleepMs(self::AUTH_BACKOFF_MS);
                } else {
                    ++$failures;
                    if (3 === $failures) {
                        $this->logger?->warning("Clikgate signing: Clikgate can't be reached. Publishing waits; trying again", ['clikgate_code' => 'signing_connection_failed']);
                    }
                    $this->clock->sleepMs(self::backoffMs($failures, ($this->random)()));
                }
            }
        }
        $this->running = false;
    }

    /** Stops {@see run()} after the poll in progress. */
    public function stop(): void
    {
        $this->running = false;
    }

    public function isRunning(): bool
    {
        return $this->running;
    }
}
