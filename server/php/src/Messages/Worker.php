<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\ClikgateNetworkException;
use Clikgate\Http\Clock;
use Clikgate\LeaseLoop;
use Clikgate\Signing\HttpApi;
use Psr\Log\LoggerInterface;

/**
 * The outgoing connection for the messages your server sends: it asks Clikgate for messages, hands each to your
 * functions and sends back what became of it. Nothing is opened for Clikgate to call in. Run as many as you like, on
 * as many servers as you like: each message goes to one of them.
 *
 * PHP has no long-lived process under PHP-FPM, so this runs in a worker process (`vendor/bin/clikgate-messages`,
 * `php artisan clikgate:messages`, or a script of your own that calls {@see run()}). One worker handles its messages one
 * after another: for more at the same time, run more workers. Made by `$clikgate->messages->worker()`.
 */
final class Worker
{
    /** How often the server says again which variables it fills, in milliseconds. */
    private const DECLARE_EVERY_MS = 12 * 3_600_000;

    /** A random name for this worker, so Clikgate can tell servers apart. Not a secret. */
    public readonly string $workerId;
    private readonly LeaseLoop $loop;
    private bool $stopped = false;
    private bool $opened = false;
    private ?string $refusal = null;
    private ?int $declaredRevision = null;
    private int $declaredAt = 0;

    /**
     * @internal made by `$clikgate->messages->worker()`
     *
     * @param \Closure(): int                         $revision grows when the variables or the channels change
     * @param \Closure(): list<string>                $channels the channels with a send function
     * @param \Closure(string): void                  $declare  says what this server (its worker ID) fills and sends
     * @param \Closure(array<string, mixed>, float): string $lease    one long poll (its body, its deadline in seconds): the text of the answer
     * @param \Closure(string, mixed): void           $handle   handles a request of this lease. Never throws
     * @param (callable(): float)|null                $random
     */
    public function __construct(
        private readonly int $waitSeconds,
        private readonly int $maxRequests,
        private readonly Clock $clock,
        private readonly LoggerInterface $logger,
        private readonly \Closure $revision,
        private readonly \Closure $channels,
        private readonly \Closure $declare,
        private readonly \Closure $lease,
        private readonly \Closure $handle,
        ?callable $random = null,
    ) {
        $this->workerId = bin2hex(random_bytes(16));
        $this->loop = new LeaseLoop($clock, $random);
    }

    /**
     * One poll: says which variables this server fills when that is due, asks for messages, and sends them one after
     * another. Returns how many it was given. Throws when Clikgate can't be reached or refuses the call.
     */
    public function pollOnce(): int
    {
        $this->declareWhenDue();
        $text = ($this->lease)([
            'protocol' => 1,
            'worker_id' => $this->workerId,
            'wait_seconds' => $this->waitSeconds,
            'max_requests' => $this->maxRequests,
            'channels' => ($this->channels)(),
        ], $this->waitSeconds + 10.0);
        $answer = HttpApi::readLeaseAnswer($text, $this->maxRequests) ?? throw new ClikgateNetworkException('The answer could not be read.', 'invalid_response');
        $this->refusal = null;
        if (!$this->opened) {
            $this->opened = true;
            $this->logger->info('Clikgate messages: connected; send requests come in over the outgoing connection', ['clikgate_code' => 'messages_on']);
        }
        foreach ($answer['requests'] as $leased) {
            // Told to stop: the message in hand was finished, and the others are offered again
            if ($this->stopped) {
                break;
            }
            ($this->handle)($leased['lease_id'], $leased['request'] ?? null);
        }

        return \count($answer['requests']);
    }

    private function declareWhenDue(): void
    {
        $revision = ($this->revision)();
        $now = $this->clock->nowMs();
        if ($revision === $this->declaredRevision && $now - $this->declaredAt < self::DECLARE_EVERY_MS) {
            return;
        }
        try {
            ($this->declare)($this->workerId);
        } catch (ClikgateException $e) {
            $status = $e->getHttpStatus();
            if (null === $status || \in_array($status, [401, 403, 429], true) || $status >= 500) {
                throw $e;
            }
            $this->logger->warning("Clikgate messages: Clikgate didn't take this server's variables ({$e->getErrorCode()}). Messages are still sent; it is tried again in 12 hours", ['clikgate_code' => 'messages_declare_failed']);
        }
        $this->declaredRevision = $revision;
        $this->declaredAt = $now;
    }

    /**
     * Polls until {@see stop()} is called (from a signal handler or `$shouldStop`), or `$maxPolls` polls were made.
     * Never throws: failures wait with back-off and polling goes on; a refused API key is logged once and tried again
     * once a minute.
     *
     * @param (callable(): bool)|null $shouldStop asked before every poll
     */
    public function run(?callable $shouldStop = null, ?int $maxPolls = null): void
    {
        $this->stopped = false;
        $this->loop->run(
            $this->pollOnce(...),
            static fn(): bool => false,
            static fn(\Throwable $e): ?int => $e instanceof ClikgateException ? $e->getHttpStatus() : null,
            $this->refused(...),
            fn() => $this->logger->warning("Clikgate messages: Clikgate can't be reached. No messages come in; trying again", ['clikgate_code' => 'messages_connection_failed']),
            $shouldStop,
            $maxPolls,
        );
    }

    private function refused(\Throwable $error): void
    {
        $off = $error instanceof ClikgateException && 'flows_sending_off' === $error->getErrorCode();
        $refusal = $off ? 'messages_sending_off' : 'messages_connection_refused';
        if ($this->refusal === $refusal) {
            return;
        }
        $this->refusal = $refusal;
        if ($off) {
            $this->logger->warning('Clikgate messages: sending by flows is switched off for this organisation. The connection waits and asks again once a minute', ['clikgate_code' => $refusal]);
        } else {
            $this->logger->error('Clikgate messages: Clikgate refused the API key for the messages connection. It needs the scope messages:send. The connection waits until the key works', ['clikgate_code' => $refusal]);
        }
    }

    /** Stops {@see run()} after the poll or the message in progress. */
    public function stop(): void
    {
        $this->stopped = true;
        $this->loop->stop();
    }

    public function isRunning(): bool
    {
        return $this->loop->isRunning();
    }

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['workerId' => $this->workerId, 'running' => $this->isRunning()];
    }
}
