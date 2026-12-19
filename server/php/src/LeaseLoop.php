<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Http\Clock;

/**
 * The loop under every outgoing connection: ask for work, hand it out, pace the next turn. It knows nothing of what is
 * asked for: message signing and the messages your server sends each run a loop of their own, in a worker process of
 * their own, so that neither waits for the other.
 *
 * @internal
 */
final class LeaseLoop
{
    /** The shortest time between two polls that brought nothing, in milliseconds. */
    public const MIN_POLL_INTERVAL_MS = 1000;
    /** The longest wait after a failed poll, in milliseconds. */
    public const MAX_BACKOFF_MS = 30_000;
    /** The wait after Clikgate refused the API key, in milliseconds. */
    public const AUTH_BACKOFF_MS = 60_000;

    private bool $running = false;
    /** @var \Closure(): float */
    private readonly \Closure $random;

    /** @param (callable(): float)|null $random */
    public function __construct(private readonly Clock $clock, ?callable $random = null)
    {
        $this->random = null === $random ? static fn(): float => mt_rand() / (mt_getrandmax() + 1) : \Closure::fromCallable($random);
    }

    /** Full jitter: a random wait up to 500 ms doubled for each failure in a row, capped at 30 s. */
    public static function backoffMs(int $failures, float $random): int
    {
        return (int) floor($random * min(self::MAX_BACKOFF_MS, 500 * 2 ** min($failures, 16)));
    }

    /**
     * Takes turns until {@see stop()} is called or `$shouldStop` says so, or `$maxPolls` turns were taken. Never throws.
     *
     * @param callable(): int                  $turn        one turn: returns how many requests it was given, and throws when Clikgate can't be reached or refuses the call
     * @param callable(): bool                 $idle        true when there is nothing to ask for now: the loop looks again after a minute
     * @param callable(\Throwable): ?int       $statusOf    the HTTP status Clikgate refused a turn with; null when it never answered
     * @param callable(\Throwable): void       $refused     a turn was refused with 401 or 403
     * @param callable(): void                 $unreachable the third turn in a row failed
     * @param (callable(): bool)|null          $shouldStop  asked before every turn
     */
    public function run(callable $turn, callable $idle, callable $statusOf, callable $refused, callable $unreachable, ?callable $shouldStop = null, ?int $maxPolls = null): void
    {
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
                $given = $turn();
                $failures = 0;
                if ($idle()) {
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
                $status = $statusOf($e);
                if (401 === $status || 403 === $status) {
                    $refused($e);
                    $this->clock->sleepMs(self::AUTH_BACKOFF_MS);
                } else {
                    ++$failures;
                    if (3 === $failures) {
                        $unreachable();
                    }
                    $this->clock->sleepMs(self::backoffMs($failures, ($this->random)()));
                }
            }
        }
        $this->running = false;
    }

    /** Stops {@see run()} after the turn in progress. */
    public function stop(): void
    {
        $this->running = false;
    }

    public function isRunning(): bool
    {
        return $this->running;
    }
}
