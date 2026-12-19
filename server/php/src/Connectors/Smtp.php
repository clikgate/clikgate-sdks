<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Messages\Message;
use Clikgate\Messages\SendOutcome;

/**
 * Email over SMTP: one connection for one email. Until the first byte of the email is written, nothing can have been sent.
 *
 * @internal
 */
final class Smtp
{
    private const PORTS = ['tls' => 465, 'starttls' => 587, 'none' => 25];
    private const LOCAL = ['localhost', '127.0.0.1', '::1'];

    /**
     * @param array<array-key, mixed> $given
     * @param \Closure(): int         $now   milliseconds since 1970
     */
    public static function smtp(#[\SensitiveParameter] array $given, \Closure $now): Connector
    {
        $options = new Options('smtp', $given);
        $host = $options->text('host', '/\A[A-Za-z0-9._:-]{1,253}\z/');
        $security = $options->oneOf('security', ['starttls', 'tls', 'none']);
        $port = $options->raw('port') ?? self::PORTS[$security] ?? 587;
        if (!\is_int($port) || $port < 1 || $port > 65_535) {
            $options->refuse('port', 'port must be a whole number from 1 to 65535.');
        }
        $username = $options->optional('username');
        $password = $options->optional('password');
        $sender = Sender::read($options);
        $timeout = $options->timeout();
        $options->done();
        if (null !== $username && null === $password) {
            $options->refuse('password', 'password is missing.');
        }
        if (null === $username && null !== $password) {
            $options->refuse('username', 'username is missing.');
        }
        if (null !== $username && 'none' === $security && !\in_array($host, self::LOCAL, true)) {
            $options->refuse('security', "a password never goes over the network unprotected: use security 'starttls' or 'tls'.");
        }
        if ('none' !== $security && !\function_exists('openssl_sign')) {
            $options->refuse('security', "security '{$security}' needs the PHP extension openssl (ext-openssl): enable it in php.ini.");
        }
        $domain = substr((string) strrchr($sender->email, '@'), 1);
        $login = null === $username ? null : [$username, $password];

        return new Connector('smtp', 'email', static function (#[\SensitiveParameter] Message $message) use ($host, $port, $security, $login, $sender, $timeout, $domain, $now): Result {
            $letter = Letter::of($message, $sender);
            if ($letter instanceof Result) {
                return $letter;
            }
            if (null !== $letter->template) {
                return Result::of(SendOutcome::failed('not_configured'), 'template');
            }
            $mail = Mime::write($letter, $sender, "{$letter->id}@{$domain}", $now());

            return self::deliver($host, $port, $security, $login, $sender->email, $letter->to, $mail, $timeout);
        });
    }

    /** @param array{0: string, 1: string}|null $login */
    private static function deliver(string $host, int $port, string $security, #[\SensitiveParameter] ?array $login, string $from, #[\SensitiveParameter] string $to, #[\SensitiveParameter] string $mail, float $timeout): Result
    {
        $talk = null;
        // From then on the server may have the email, whatever happens
        $written = false;
        $usable = true;
        try {
            $talk = Conversation::open($host, $port, 'tls' === $security, $timeout);
            self::expect($talk->reply(), 'greeting');
            $name = (string) gethostname();
            $hello = 'EHLO ' . (1 === preg_match('/\A[A-Za-z0-9.-]+\z/', $name) ? $name : 'localhost');
            $ehlo = self::expect($talk->say($hello), 'ehlo');
            if ('starttls' === $security) {
                if ([] === array_filter($ehlo, static fn(string $line): bool => 'STARTTLS' === strtoupper(trim($line)))) {
                    return Result::of(SendOutcome::failed('not_configured'), 'starttls_missing');
                }
                self::expect($talk->say('STARTTLS'), 'starttls');
                $usable = false;
                $talk->secure();
                $usable = true;
                $ehlo = self::expect($talk->say($hello), 'ehlo');
            }
            if (null !== $login && !self::signIn($talk, $ehlo, $login[0], $login[1])) {
                return Result::of(SendOutcome::failed('not_configured'), 'auth_missing');
            }
            self::expect($talk->say("MAIL FROM:<{$from}>"), 'mail');
            self::expect($talk->say("RCPT TO:<{$to}>"), 'rcpt');
            self::expect($talk->say('DATA'), 'data', 354);
            $written = true;
            try {
                $talk->write((string) preg_replace('/^\./m', '..', $mail) . ".\r\n");
            } catch (NoAnswer $e) {
                // The server may have said why before it closed
                if ('lost' !== $e->kind) {
                    throw $e;
                }
            }
            $reply = $talk->reply();
            self::expect($reply, 'body');

            return Result::of(SendOutcome::accepted(), $reply['code']);
        } catch (SmtpRefused $e) {
            return self::refusal($e);
        } catch (NoAnswer $e) {
            $usable = false;

            return Result::of($written ? SendOutcome::failed('internal') : SendOutcome::retry('provider_unavailable'), $e->kind);
        } finally {
            $talk?->close($usable);
        }
    }

    /**
     * @param array{code: int, lines: list<string>} $reply
     *
     * @return list<string>
     */
    private static function expect(array $reply, string $step, ?int $code = null): array
    {
        if (null === $code ? intdiv($reply['code'], 100) !== 2 : $reply['code'] !== $code) {
            throw new SmtpRefused($reply['code'], $step);
        }

        return $reply['lines'];
    }

    private static function refusal(SmtpRefused $refused): Result
    {
        $code = $refused->reply;
        $outcome = match (true) {
            530 === $code, 535 === $code, 'auth' === $refused->step && $code >= 500 => SendOutcome::failed('not_configured'),
            $code >= 400 && $code < 500 => SendOutcome::retry('provider_unavailable'),
            // An answer out of turn (a 250 where 354 was due) is no better than a refusal
            default => SendOutcome::failed('provider_rejected'),
        };

        return Result::of($outcome, $code, $refused->step);
    }

    /**
     * Signs in. False when there is no way that both sides know.
     *
     * @param list<string> $ehlo
     */
    private static function signIn(Conversation $talk, array $ehlo, #[\SensitiveParameter] string $username, #[\SensitiveParameter] string $password): bool
    {
        $ways = [];
        foreach ($ehlo as $line) {
            if (1 === preg_match('/\AAUTH[ =]/i', $line)) {
                $ways = [...$ways, ...(preg_split('/[ =]+/', strtoupper(substr($line, 5))) ?: [])];
            }
        }
        if (\in_array('PLAIN', $ways, true)) {
            self::expect($talk->say('AUTH PLAIN ' . base64_encode("\0{$username}\0{$password}")), 'auth');
        } elseif (\in_array('LOGIN', $ways, true)) {
            self::expect($talk->say('AUTH LOGIN'), 'auth', 334);
            self::expect($talk->say(base64_encode($username)), 'auth', 334);
            self::expect($talk->say(base64_encode($password)), 'auth');
        } else {
            return false;
        }

        return true;
    }
}
