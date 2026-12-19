<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Exception\ClikgateException;
use Clikgate\Http\Clock;
use Clikgate\Signing\Rules;
use Psr\Log\LoggerInterface;

/**
 * What happens to one send request, whichever way it came in. Nothing here writes a customer ID, a contact, a value,
 * content or an application's error message anywhere: a line has the request's ID, its channel and a code.
 *
 * @internal
 */
final class RequestHandler
{
    /** How long `onContact` may take, in seconds. */
    private const CONTACT_TIMEOUT = 10.0;
    /** How many started requests a process remembers. */
    private const MAX_STARTED = 10_000;
    private const INTERNAL = ['status' => 'failed', 'code' => 'internal'];
    private const AGAIN = ['status' => 'retry', 'code' => 'internal'];

    /** @var (\Closure(ValuesRequest): mixed)|null */
    public ?\Closure $values = null;
    /** @var (\Closure(ContactRequest): mixed)|null */
    public ?\Closure $contact = null;
    /** @var array<string, \Closure> each takes the {@see Message} of its channel */
    public array $senders = [];

    /** @var array<array-key, true> */
    private array $inHand = [];
    /** @var array<array-key, true> the newest requests this process started, oldest first */
    private array $started = [];

    /**
     * @param \Closure(): ?Rules                     $rules the text rules in use; null when signing is off or automatic
     * @param \Closure(string, string, string): void $start says that a request (its ID, the lease, the attempt) is about to be sent
     * @param \Closure(): float                      $timer seconds that only go forward
     */
    public function __construct(
        private readonly bool $livemode,
        private readonly Clock $clock,
        private readonly LoggerInterface $logger,
        private readonly float $valuesTimeout,
        private readonly float $sendTimeout,
        private readonly \Closure $rules,
        private readonly \Closure $start,
        private readonly \Closure $timer,
    ) {}

    private function log(string $level, string $code, string $text, string $id, string $channel): void
    {
        try {
            $this->logger->log($level, "Clikgate messages: {$text}", ['clikgate_code' => $code, 'request_id' => SendRequest::shownId($id), 'channel' => $channel]);
        } catch (\Throwable) {
            // a broken logger must not break a send
        }
    }

    /** The class of what an application threw: its message can hold an address. */
    private static function className(\Throwable $error): string
    {
        return 1 === preg_match('/\A[A-Za-z0-9_\\\\]{1,120}\z/', $error::class) ? $error::class : 'an exception';
    }

    /**
     * Calls a function of the application. Never throws. PHP can't stop a function from outside, so one that takes too
     * long is known when it returns, and what it returned isn't used.
     *
     * @param \Closure(): mixed $fn
     *
     * @return array{0: mixed, 1: string|null} what it returned, and what went wrong
     */
    private function call(\Closure $fn, float $limit): array
    {
        $from = ($this->timer)();
        try {
            $value = $fn();
        } catch (\Throwable $e) {
            return [null, 'threw ' . self::className($e)];
        }

        return ($this->timer)() - $from > $limit ? [null, "took longer than {$limit} s"] : [$value, null];
    }

    /** The wire form of what a function returned; a code that isn't one is `failed`, `internal`. */
    private function outcome(SendOutcome $outcome, SendRequest $request): Handled
    {
        $wire = $outcome->wire();
        if (null === $wire) {
            $this->log('warning', 'messages_invalid_outcome', 'an outcome of ' . SendRequest::shownId($request->id) . " has a code that isn't one of its status; it is sent as failed, internal", $request->id, $request->channel);
        }

        return Handled::outcome($wire ?? self::INTERNAL);
    }

    /**
     * Handles one request. Never throws.
     *
     * @param string $attemptId made fresh for each handling: the retries of this one `start` send it again, and nothing else does
     */
    public function handle(#[\SensitiveParameter] string $leaseId, #[\SensitiveParameter] mixed $value, string $attemptId): Handled
    {
        $id = SendRequest::idOf($value);
        if (null === $id) {
            return Handled::nothing();
        }
        $request = SendRequest::read($value);
        if (null === $request) {
            return Handled::outcome(self::INTERNAL);
        }
        if ($request->livemode !== $this->livemode) {
            return Handled::outcome(['status' => 'failed', 'code' => 'not_configured']);
        }
        if ($this->expired($request) || isset($this->inHand[$id]) || isset($this->started[$id])) {
            return Handled::nothing();
        }
        $this->inHand[$id] = true;
        try {
            return $this->send($leaseId, $request, $attemptId);
        } catch (\Throwable) {
            // The functions of the application are guarded by themselves: what comes here was before the send function
            $this->log('error', 'messages_send_failed', SendRequest::shownId($id) . ' could not be handled', $id, $request->channel);

            return Handled::outcome(self::INTERNAL);
        } finally {
            unset($this->inHand[$id]);
        }
    }

    private function expired(SendRequest $request): bool
    {
        return $this->clock->nowMs() >= $request->expiresMs;
    }

    private function send(#[\SensitiveParameter] string $leaseId, SendRequest $request, string $attemptId): Handled
    {
        $channel = $request->channel;
        $shown = SendRequest::shownId($request->id);
        $send = $this->senders[$channel] ?? null;
        if (null === $send) {
            return Handled::outcome(['status' => 'failed', 'code' => 'not_configured']);
        }

        try {
            $rules = ($this->rules)();
        } catch (\Throwable) {
            return Handled::outcome(self::AGAIN);
        }
        $refused = null === $rules ? null : ContentRules::refused($rules, $request);
        if (null !== $refused) {
            return Handled::outcome(['status' => 'failed', 'code' => $refused]);
        }

        $needed = $request->needed();
        $values = [];
        $failed = false;
        $onValues = $this->values;
        if ([] !== $needed && null !== $onValues) {
            [$given, $why] = $this->call(static function () use ($onValues, $request, $needed): array {
                $given = $onValues(new ValuesRequest($request->customerId, $needed, $request->channel));
                if ($given instanceof \Traversable) {
                    return iterator_to_array($given);
                }

                return \is_array($given) ? $given : ($given instanceof \stdClass ? get_object_vars($given) : []);
            }, $this->valuesTimeout);
            if (null === $why) {
                $values = \is_array($given) ? $given : [];
            } else {
                $failed = true;
                $this->log('warning', 'messages_values_failed', "onValues {$why} for {$shown}; fallbacks are used", $request->id, $channel);
            }
        }
        $filler = new Filler($request->variables, $values, $request->style);
        $content = $request->filled($filler);
        $missing = $filler->missing();
        if ([] !== $missing) {
            return Handled::outcome($failed && [] !== array_intersect($missing, $needed) ? ['status' => 'retry', 'code' => 'values_unavailable'] : ['status' => 'skipped', 'code' => 'missing_variable']);
        }

        $contact = null;
        $onContact = $this->contact;
        if (null !== $onContact) {
            [$contact, $why] = $this->call(static fn(): mixed => $onContact(new ContactRequest($request->customerId, $request->channel)), self::CONTACT_TIMEOUT);
            if (null !== $why) {
                $this->log('warning', 'messages_contact_failed', "onContact {$why} for {$shown}", $request->id, $channel);

                return Handled::outcome(self::AGAIN);
            }
            if (null === $contact || '' === $contact || [] === $contact) {
                return Handled::outcome(['status' => 'skipped', 'code' => 'no_contact']);
            }
            $outcome = SendOutcome::from($contact);
            if (null !== $outcome) {
                return $this->outcome($outcome, $request);
            }
        }

        if ($this->expired($request)) {
            return Handled::nothing();
        }
        $message = $request->message($contact, $content);
        try {
            ($this->start)($request->id, $leaseId, $attemptId);
        } catch (\Throwable $e) {
            $status = $e instanceof ClikgateException ? $e->getHttpStatus() : null;
            if (409 === $status) {
                return Handled::nothing();
            }
            // Whether Clikgate took it isn't known: nothing is sent, and it is offered again
            if (null === $status || 429 === $status || $status >= 500) {
                return Handled::outcome(self::AGAIN);
            }
            $this->log('error', 'messages_start_failed', "Clikgate refused the start of {$shown} ({$e->getErrorCode()}); it was not sent", $request->id, $channel);

            return Handled::startRefused();
        }
        $this->remember($request->id);

        [$returned, $why] = $this->call(static fn(): mixed => $send($message), $this->sendTimeout);
        // How many of PHP's own functions say that it didn't work
        $why ??= false === $returned ? 'returned false' : null;
        if (null !== $why) {
            // The provider may have taken it: never a second try
            $this->log('error', 'messages_send_failed', "the {$channel} send function {$why} for {$shown}", $request->id, $channel);

            return Handled::outcome(self::INTERNAL);
        }
        $handled = $this->outcome(SendOutcome::from($returned) ?? SendOutcome::accepted(), $request);
        $status = $handled->outcome['status'] ?? null;
        // A connector's note: the provider's status and code, never its text
        $note = Note::of($returned);
        if (null !== $note && null !== $status && 'accepted' !== $status) {
            $this->log('warning', 'messages_provider_answer', "{$shown} is {$status}" . (isset($handled->outcome['code']) ? ", {$handled->outcome['code']}" : '') . " ({$note})", $request->id, $channel);
        }
        if ('retry' === $status) {
            unset($this->started[$request->id]);
        }

        return $handled;
    }

    private function remember(string $id): void
    {
        $this->started[$id] = true;
        if (\count($this->started) > self::MAX_STARTED) {
            unset($this->started[array_key_first($this->started)]);
        }
    }
}
