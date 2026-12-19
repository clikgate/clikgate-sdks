<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Messages;

use Symfony\Component\Mailer\Envelope;
use Symfony\Component\Mailer\SentMessage;
use Symfony\Component\Mailer\Transport\TransportInterface;
use Symfony\Component\Mime\RawMessage;

/**
 * @internal One email's way through the mailer's transport: it remembers whether the transport took it, whatever a
 * listener does afterwards.
 */
final class ObservedTransport implements TransportInterface
{
    public bool $accepted = false;
    public ?\Throwable $error = null;

    public function __construct(private readonly TransportInterface $transport) {}

    public function send(RawMessage $message, ?Envelope $envelope = null): ?SentMessage
    {
        try {
            $sent = $this->transport->send($message, $envelope);
        } catch (\Throwable $e) {
            $this->error = $e;

            throw $e;
        }
        $this->accepted = true;

        return $sent;
    }

    public function __toString(): string
    {
        return (string) $this->transport;
    }
}
