<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Messages\SendOutcome;

/** @internal What the connectors share: the way to call a provider, and the clock. */
final class Seams
{
    /**
     * @param \Closure(Ask): Answer $exchange throws {@see NoAnswer}
     * @param \Closure(): int       $now      milliseconds since 1970
     */
    public function __construct(public readonly \Closure $exchange, public readonly \Closure $now) {}

    public function now(): int
    {
        return ($this->now)();
    }

    /**
     * One call that can send: made once, never again.
     *
     * @param \Closure(Answer): Result $read
     */
    public function call(#[\SensitiveParameter] Ask $ask, \Closure $read): Result
    {
        try {
            $answer = ($this->exchange)($ask);
        } catch (NoAnswer $e) {
            return Result::of('not_connected' === $e->kind ? SendOutcome::retry('provider_unavailable') : SendOutcome::failed('internal'), $e->kind);
        }

        return $read($answer);
    }

    /** The table for an answer no rule of the provider's own applies to. */
    public static function byStatus(Answer $answer, #[\SensitiveParameter] mixed $code = null): Result
    {
        $status = $answer->status;
        $outcome = match (true) {
            $answer->isTaken() => SendOutcome::accepted(),
            429 === $status => SendOutcome::retry('rate_limited', $answer->retryAfter()),
            ($status >= 300 && $status < 400) || \in_array($status, [401, 402, 403, 404], true) => SendOutcome::failed('not_configured'),
            $status >= 400 && $status < 500 && 408 !== $status => SendOutcome::failed('provider_rejected'),
            default => SendOutcome::failed('internal'),
        };

        return Result::of($outcome, $status, $answer->isTaken() ? null : $code);
    }

    /** @param array<string, mixed> $value */
    public static function json(#[\SensitiveParameter] array $value): string
    {
        return json_encode($value, \JSON_THROW_ON_ERROR | \JSON_UNESCAPED_SLASHES | \JSON_UNESCAPED_UNICODE);
    }
}
