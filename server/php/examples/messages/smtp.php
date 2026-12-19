<?php

declare(strict_types=1);

// Emails your own server sends over SMTP, with an unsubscribe link to stop.php.
//   composer require clikgate/clikgate-php symfony/mailer
//   CLIKGATE_API_KEY=cg_test_… SMTP_HOST=mail.example SMTP_USER=… SMTP_PASSWORD=… LINK_SECRET=$(openssl rand -hex 32) vendor/bin/clikgate-messages smtp.php
// Keep one LINK_SECRET, and give stop.php the same: with a new one, the links in the emails you already sent stop working.

use Clikgate\Clikgate;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\EmailMessage;
use Clikgate\Messages\SendOutcome;
use Clikgate\Messages\ValuesRequest;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Symfony\Component\Mailer\Transport\Smtp\EsmtpTransport;
use Symfony\Component\Mailer\Transport\Smtp\Stream\SocketStream;
use Symfony\Component\Mime\Address;
use Symfony\Component\Mime\Email;

require_once __DIR__ . '/vendor/autoload.php';
require_once __DIR__ . '/customers.php';
require_once __DIR__ . '/stop-link.php';

linkSecret(); // a wrong one stops the worker here, and not with the first email
$clikgate = new Clikgate();
$clikgate->messages
    ->setVariables([['name' => 'first_name', 'description' => "The customer's first name"]])
    ->onValues(static fn(ValuesRequest $request): array => ['first_name' => customer($request->customerId)['firstName'] ?? null, 'unsubscribe_url' => stopLink($request->customerId)])
    ->onContact(static fn(ContactRequest $request): ?string => customer($request->customerId)['email'] ?? null)
    ->onSend('email', static function (EmailMessage $message): ?SendOutcome {
        if (!is_string($message->contact)) {
            return SendOutcome::failed('not_configured');
        }
        $email = (new Email())
            ->from(new Address('hello@shop.example', $message->email->fromName ?? 'Shop'))
            ->to($message->contact)
            ->subject($message->email->subject)
            ->html($message->email->html)
            ->text($message->email->text);
        $email->getHeaders()->addIdHeader('Message-ID', "{$message->id}@shop.example");
        foreach ($message->email->headers as $name => $value) {
            $email->getHeaders()->addTextHeader($name, $value); // List-Unsubscribe
        }

        // A connection for each email: one that was left open may be gone by the time the next email comes
        $smtp = new EsmtpTransport((string) getenv('SMTP_HOST'), 465, true);
        $smtp->setUsername((string) getenv('SMTP_USER'))->setPassword((string) getenv('SMTP_PASSWORD'));
        $stream = $smtp->getStream();
        if ($stream instanceof SocketStream) {
            $stream->setTimeout(15);
        }
        try {
            $smtp->start();
        } catch (TransportExceptionInterface $error) {
            // Nothing was sent: there is no connection, or the server didn't let us in
            return $error->getCode() >= 500 ? SendOutcome::failed('not_configured') : SendOutcome::retry('provider_unavailable');
        }
        try {
            $smtp->send($email);
        } catch (TransportExceptionInterface $error) {
            // With a code, it is the server's own answer that it didn't take the email
            if ($error->getCode() >= 400) {
                return $error->getCode() >= 500 ? SendOutcome::failed('provider_rejected') : SendOutcome::retry('provider_unavailable');
            }
            throw $error; // a connection lost on the way: it may have been taken, so it is "failed" and never sent twice
        } finally {
            $smtp->stop();
        }

        return null;
    });

return $clikgate;
