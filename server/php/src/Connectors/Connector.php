<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Messages\Message;
use Clikgate\Messages\SendOutcome;
use Clikgate\Signing\Hidden;

/**
 * A send function for `$clikgate->messages->onSend()`, made by {@see \Clikgate\Connectors}. It is called with the
 * message, so you can wrap it in a function of your own. Printed, it shows its name and its channel, never a credential.
 *
 * ```php
 * $clikgate->messages->onSend('sms', fn(SmsMessage $message) => str_starts_with($message->contact, '+234') ? $nigeria($message) : $others($message));
 * ```
 */
final class Connector
{
    /**
     * @internal made by {@see \Clikgate\Connectors}
     *
     * @param \Closure(Message): Result $send
     */
    public function __construct(public readonly string $name, public readonly string $channel, #[\SensitiveParameter] \Closure $send)
    {
        // It holds the credentials: kept outside the object's properties
        Hidden::set($this, 'send', $send);
    }

    /** Sends one message and says what became of it. */
    public function __invoke(#[\SensitiveParameter] Message $message): SendOutcome
    {
        if ($message->channel !== $this->channel) {
            throw new \LogicException("The connector {$this->name} sends {$this->channel} messages only.");
        }
        $result = Hidden::closure($this, 'send')($message);
        if (!$result instanceof Result) {
            throw new \LogicException("The connector {$this->name} gave no result.");
        }

        return $result->told($this->name);
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
