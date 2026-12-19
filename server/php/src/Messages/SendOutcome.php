<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/**
 * What became of one message: a fixed word and a fixed code. Nothing else ever goes to Clikgate. A send function (or
 * `onContact`) returns one; a send function that returns nothing says `accepted`.
 *
 * ```php
 * if (429 === $answer->getStatusCode()) {
 *     return SendOutcome::retry('rate_limited', 120);
 * }
 * ```
 */
final class SendOutcome
{
    /** @internal the codes of each status */
    public const CODES = [
        'accepted' => [],
        'skipped' => ['customer_not_found', 'no_contact', 'opted_out', 'missing_variable'],
        'failed' => ['content_refused', 'link_not_allowed', 'provider_rejected', 'not_configured', 'internal'],
        'retry' => ['rate_limited', 'provider_unavailable', 'values_unavailable', 'internal'],
    ];
    private const MIN_RETRY_AFTER = 30;
    private const MAX_RETRY_AFTER = 21_600;

    /**
     * @param string         $status            `accepted`, `skipped`, `failed` or `retry`
     * @param string|null    $code              one of the status's codes; null for `accepted`
     * @param int|float|null $retryAfterSeconds with `retry` only
     */
    public function __construct(public readonly string $status, public readonly ?string $code = null, public readonly int|float|null $retryAfterSeconds = null) {}

    /** The provider took the message. */
    public static function accepted(): self
    {
        return new self('accepted');
    }

    /**
     * This customer doesn't get the message. `opted_out` also records the opt-out.
     *
     * @param string $code `customer_not_found`, `no_contact`, `opted_out` or `missing_variable`
     */
    public static function skipped(string $code): self
    {
        return new self('skipped', $code);
    }

    /**
     * It can't be sent, and another try won't help.
     *
     * @param string $code `content_refused`, `link_not_allowed`, `provider_rejected`, `not_configured` or `internal`
     */
    public static function failed(string $code): self
    {
        return new self('failed', $code);
    }

    /**
     * **Nothing was sent, for certain**: Clikgate offers it again, after `$retryAfterSeconds` (30 to 21,600) when given.
     *
     * @param string $code `rate_limited`, `provider_unavailable`, `values_unavailable` or `internal`
     */
    public static function retry(string $code, int|float|null $retryAfterSeconds = null): self
    {
        return new self('retry', $code, $retryAfterSeconds);
    }

    /**
     * @internal Reads what an application's function returned: an outcome, or an array or object whose `status` is one
     * of the four words. Null for anything else.
     */
    public static function from(#[\SensitiveParameter] mixed $value): ?self
    {
        if ($value instanceof self) {
            return isset(self::CODES[$value->status]) ? $value : null;
        }
        // The public properties as they are: no method of somebody's object is called
        $given = \is_array($value) ? $value : (\is_object($value) && !$value instanceof \Closure ? get_object_vars($value) : []);
        $status = $given['status'] ?? null;
        if (!\is_string($status) || !isset(self::CODES[$status])) {
            return null;
        }
        $code = $given['code'] ?? null;
        $after = $given['retryAfterSeconds'] ?? null;

        return new self($status, \is_string($code) ? $code : null, \is_int($after) || \is_float($after) ? $after : null);
    }

    /**
     * @internal The wire form: only a known word and a code of its row pass. Null when the code isn't one.
     *
     * @return array{status: string, code?: string, retry_after_seconds?: int}|null
     */
    public function wire(): ?array
    {
        if ('accepted' === $this->status) {
            return ['status' => 'accepted'];
        }
        if (null === $this->code || !\in_array($this->code, self::CODES[$this->status] ?? [], true)) {
            return null;
        }
        $out = ['status' => $this->status, 'code' => $this->code];
        $after = $this->retryAfterSeconds;
        if ('retry' === $this->status && null !== $after && !is_nan((float) $after)) {
            $out['retry_after_seconds'] = (int) min(self::MAX_RETRY_AFTER, max(self::MIN_RETRY_AFTER, ceil($after)));
        }

        return $out;
    }
}
