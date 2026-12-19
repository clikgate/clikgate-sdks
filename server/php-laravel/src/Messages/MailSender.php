<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Messages;

use Clikgate\Messages\EmailMessage;
use Clikgate\Messages\SendOutcome;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Contracts\Mail\Factory;
use Illuminate\Contracts\Mail\Mailer as MailerContract;
use Illuminate\Mail\Mailer;
use Illuminate\Mail\Message;
use Illuminate\Support\HtmlString;
use Psr\Log\LoggerInterface;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Symfony\Component\Mailer\Exception\UnexpectedResponseException;
use Symfony\Component\Mailer\Transport\Smtp\SmtpTransport;

/**
 * Sends a flow's emails with Laravel's own Mail, through the mailer you have already: a send function to name in
 * `config/clikgate.php`.
 *
 * ```php
 * 'messages' => [
 *     'contact' => App\Clikgate\CustomerContact::class,          // returns the customer's email address
 *     'send' => ['email' => Clikgate\Laravel\Messages\MailSender::class],
 * ],
 * ```
 *
 * The address it is sent from is your `mail.from.address`; the name is the one your team wrote in the message, else
 * your `mail.from.name`. `clikgate.messages.mailer` names another mailer than your default one.
 *
 * An email is tried again only when it is certain that it wasn't taken: there was no connection to the SMTP server, or
 * the server itself refused it for now. A connection lost on the way, and any other error, is `failed`.
 */
final class MailSender
{
    public function __construct(private readonly Factory $mail, private readonly Repository $config, private readonly ?LoggerInterface $logger = null) {}

    public function __invoke(#[\SensitiveParameter] EmailMessage $message): ?SendOutcome
    {
        $to = $message->contact;
        $email = $message->email;
        // Without `contact` there is no address, and a template at a provider isn't Laravel's to fill
        if (!\is_string($to) || (null === $email->html && null === $email->text)) {
            return SendOutcome::failed('not_configured');
        }
        $name = $this->config->get('clikgate.messages.mailer');
        $mailer = $this->mail->mailer(\is_string($name) && '' !== $name ? $name : null);
        if (!$mailer instanceof Mailer) {
            self::send($mailer, $message, $to); // Mail::fake() in your tests, or a mailer of your own

            return null;
        }

        $transport = $mailer->getSymfonyTransport();
        $smtp = $transport instanceof SmtpTransport ? $transport : null;
        if (null !== $smtp) {
            try {
                // A connection of its own: one that was left open may have been closed by the server since, and that only
                // shows when the email is on its way
                $smtp->stop();
                $smtp->start();
            } catch (TransportExceptionInterface $e) {
                // Not signed in is ours to repair; anything else is the server's. Nothing was sent
                return $e->getCode() >= 500 ? SendOutcome::failed('not_configured') : SendOutcome::retry('provider_unavailable');
            }
        }
        $observed = new ObservedTransport($transport);
        $own = clone $mailer;
        $own->setSymfonyTransport($observed);
        try {
            self::send($own, $message, $to);
        } catch (\Throwable $e) {
            if ($observed->accepted) {
                // A listener of MessageSent: the email is on its way
                $this->logger?->warning('Clikgate messages: ' . $e::class . " was thrown after the email {$message->id} was sent", ['clikgate_code' => 'messages_after_send_failed', 'request_id' => $message->id]);

                return null;
            }

            return (null !== $smtp && $observed->error === $e ? self::refusal($e) : null) ?? throw $e;
        } finally {
            $smtp?->stop();
        }

        // A listener of MessageSending can hold an email back
        return $observed->accepted ? null : SendOutcome::failed('internal');
    }

    /** The SMTP server's own answer that it didn't take the email, or null when that isn't certain. */
    private static function refusal(\Throwable $error): ?SendOutcome
    {
        $code = (int) $error->getCode();
        if (!$error instanceof UnexpectedResponseException || $code < 400 || $code > 599) {
            return null;
        }
        // The transport may also connect again after an email was taken, and what is answered then isn't about the email
        if (!\in_array('doSend', array_column($error->getTrace(), 'function'), true)) {
            return null;
        }

        return $code >= 500 ? SendOutcome::failed('provider_rejected') : SendOutcome::retry('provider_unavailable');
    }

    private static function send(MailerContract $mailer, #[\SensitiveParameter] EmailMessage $message, #[\SensitiveParameter] string $to): void
    {
        $email = $message->email;
        // As they are, never read as a Blade view
        $content = array_filter(['html' => $email->html, 'text' => $email->text], static fn(?string $part): bool => null !== $part);
        $mailer->send(array_map(static fn(string $part): HtmlString => new HtmlString($part), $content), [], static function (Message $mail) use ($message, $email, $to): void {
            $mail->to($to)->subject($email->subject);
            $symfony = $mail->getSymfonyMessage();
            $from = $symfony->getFrom()[0] ?? null;
            if (null !== $from && null !== $email->fromName) {
                $mail->from($from->getAddress(), $email->fromName);
            }
            $headers = $symfony->getHeaders();
            if (null !== $from) {
                // The same for every try of one message
                $headers->addIdHeader('Message-ID', $message->id . substr($from->getAddress(), (int) strrpos($from->getAddress(), '@')));
            }
            foreach ($email->headers as $name => $value) {
                $headers->addTextHeader($name, $value);
            }
        });
    }
}
