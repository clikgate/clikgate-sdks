<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Http\CurlTransport;
use Clikgate\Messages\Message;
use Clikgate\Messages\SendOutcome;
use Clikgate\Signing\TransportHttp;
use Clikgate\Signing\Vault;

/**
 * Email through SendGrid, Brevo and Amazon SES.
 *
 * @internal
 */
final class Email
{
    private const JSON_TYPE = ['content-type' => 'application/json', 'accept' => 'application/json'];
    private const SES_LIMITED = ['Throttling', 'TooManyRequests'];
    private const SES_ACCOUNT = ['AccountSuspended', 'SendingPaused', 'MailFromDomainNotVerified', 'LimitExceeded'];

    /**
     * @param \Closure(Letter): (Ask|Result) $ask
     * @param \Closure(Answer): Result       $read
     */
    private static function connector(string $name, Sender $sender, Seams $seams, \Closure $ask, \Closure $read): Connector
    {
        return new Connector($name, 'email', static function (#[\SensitiveParameter] Message $message) use ($sender, $seams, $ask, $read): Result {
            $letter = Letter::of($message, $sender);
            $request = $letter instanceof Letter ? $ask($letter) : $letter;

            return $request instanceof Ask ? $seams->call($request, $read) : $request;
        });
    }

    /** @param array<array-key, mixed> $given */
    public static function sendgrid(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('sendgrid', $given);
        $apiKey = $options->text('apiKey');
        $sender = Sender::read($options);
        $url = 'https://' . ('eu' === $options->oneOf('region', ['global', 'eu']) ? 'api.eu.sendgrid.com' : 'api.sendgrid.com') . '/v3/mail/send';
        $timeout = $options->timeout();
        $options->done();

        return self::connector('sendgrid', $sender, $seams, static function (Letter $letter) use ($apiKey, $sender, $url, $timeout): Ask {
            $person = ['to' => [['email' => $letter->to]], 'custom_args' => ['clikgate_message_id' => $letter->id]];
            $body = ['from' => ['email' => $sender->email] + self::given('name', $letter->fromName)];
            if (null !== $sender->replyTo) {
                $body['reply_to'] = ['email' => $sender->replyTo];
            }
            $body['subject'] = $letter->subject;
            if (null !== $letter->template) {
                $person['dynamic_template_data'] = (object) $letter->data;
                $body['template_id'] = $letter->template;
            } else {
                $body['content'] = [
                    ...(null === $letter->text ? [] : [['type' => 'text/plain', 'value' => $letter->text]]),
                    ...(null === $letter->html ? [] : [['type' => 'text/html', 'value' => $letter->html]]),
                ];
            }
            if ([] !== $letter->headers) {
                $body['headers'] = (object) $letter->headers;
            }

            return new Ask($url, self::JSON_TYPE + ['authorization' => "Bearer {$apiKey}"], Seams::json(['personalizations' => [$person]] + $body), $timeout);
        }, static fn(Answer $answer): Result => Seams::byStatus($answer));
    }

    /** @return array<string, string> */
    private static function given(string $name, ?string $value): array
    {
        return null === $value || '' === $value ? [] : [$name => $value];
    }

    /** Brevo reads its template language in every content, also without a template: "{{", "{%" and "{#" lose their meaning with a space. */
    private static function noTags(#[\SensitiveParameter] ?string $text): string
    {
        return preg_replace('/\{(?=[{%#])/', '{ ', $text ?? '') ?? throw new \RuntimeException('A text could not be read.');
    }

    /** @param array<array-key, mixed> $given */
    public static function brevo(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('brevo', $given);
        $apiKey = $options->text('apiKey');
        $sender = Sender::read($options);
        $timeout = $options->timeout();
        $options->done();

        return self::connector('brevo', $sender, $seams, static function (Letter $letter) use ($apiKey, $sender, $timeout): Ask|Result {
            // Brevo numbers its templates
            if (null !== $letter->template && 1 !== preg_match('/\A[1-9][0-9]{0,14}\z/', $letter->template)) {
                return Result::of(SendOutcome::failed('not_configured'), 'template');
            }
            $body = ['sender' => ['email' => $sender->email] + self::given('name', self::noTags($letter->fromName)), 'to' => [['email' => $letter->to]]];
            if (null !== $sender->replyTo) {
                $body['replyTo'] = ['email' => $sender->replyTo];
            }
            $body['subject'] = self::noTags($letter->subject);
            if (null === $letter->template) {
                $body += self::given('textContent', self::noTags($letter->text)) + self::given('htmlContent', self::noTags($letter->html));
            } else {
                $body['templateId'] = (int) $letter->template;
                if ([] !== $letter->data) {
                    $body['params'] = (object) $letter->data;
                }
            }
            $body['headers'] = ['idempotencyKey' => Jwt::uuidOf($letter->id), 'X-Mailin-custom' => $letter->id] + $letter->headers;

            return new Ask('https://api.brevo.com/v3/smtp/email', self::JSON_TYPE + ['api-key' => $apiKey], Seams::json($body), $timeout);
        }, static function (Answer $answer): Result {
            $code = $answer->at('code');

            // It has an email with this key already: this one
            return 400 === $answer->status && 'duplicate_parameter' === $code ? Result::of(SendOutcome::accepted(), 400) : Seams::byStatus($answer, $code);
        });
    }

    /** @return array{accessKeyId: string, secretAccessKey: string, sessionToken?: string}|null */
    private static function credentials(#[\SensitiveParameter] mixed $value): ?array
    {
        $id = \is_array($value) ? ($value['accessKeyId'] ?? null) : null;
        $secret = \is_array($value) ? ($value['secretAccessKey'] ?? null) : null;
        $token = \is_array($value) ? ($value['sessionToken'] ?? null) : null;
        if (!\is_string($id) || '' === $id || !\is_string($secret) || '' === $secret) {
            return null;
        }

        return ['accessKeyId' => $id, 'secretAccessKey' => $secret] + (\is_string($token) && '' !== $token ? ['sessionToken' => $token] : []);
    }

    /** @return \Closure(): mixed */
    private static function credentialsHere(Seams $seams, string $region): \Closure
    {
        $readFile = static function (string $path): string {
            $text = @file_get_contents($path);

            return false === $text ? throw new \RuntimeException("A credentials file can't be read.") : $text;
        };

        // As the key vaults of message signing find them: the environment, then what the platform gives
        return Vault\Aws::credentials(new Vault\Seams(new TransportHttp(new CurlTransport()), getenv(), $seams->now, $readFile), $region);
    }

    /** @param array<array-key, mixed> $given */
    public static function ses(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('ses', $given);
        $region = $options->text('region', '/\A[a-z]{2}(?:-[a-z]+)+-[0-9]{1,2}\z/');
        $sender = Sender::read($options);
        $configurationSet = $options->optional('configurationSet', '/\A[A-Za-z0-9_-]{1,64}\z/');
        $credentials = $options->raw('credentials');
        $timeout = $options->timeout();
        $options->done();
        if (null === $credentials) {
            $find = self::credentialsHere($seams, $region);
        } elseif (\is_callable($credentials)) {
            $find = \Closure::fromCallable($credentials);
        } else {
            $kept = self::credentials($credentials) ?? $options->refuse('credentials', 'credentials need accessKeyId and secretAccessKey.');
            $find = static fn(): array => $kept;
        }
        $url = "https://email.{$region}.amazonaws.com" . (str_starts_with($region, 'cn-') ? '.cn' : '') . '/v2/email/outbound-emails';
        $utf8 = static fn(string $text): array => ['Data' => $text, 'Charset' => 'UTF-8'];

        return self::connector('ses', $sender, $seams, static function (Letter $letter) use ($region, $sender, $configurationSet, $find, $url, $utf8, $timeout, $seams): Ask|Result {
            try {
                $found = self::credentials($find());
            } catch (\Throwable) {
                return Result::of(SendOutcome::retry('provider_unavailable'), 'credentials');
            }
            if (null === $found) {
                return Result::of(SendOutcome::failed('not_configured'), 'credentials');
            }
            $headers = [];
            foreach ($letter->headers as $name => $value) {
                $headers[] = ['Name' => (string) $name, 'Value' => $value];
            }
            $headers = [] === $headers ? [] : ['Headers' => $headers];
            $content = null === $letter->template
                ? ['Simple' => ['Subject' => $utf8($letter->subject), 'Body' => (null === $letter->text ? [] : ['Text' => $utf8($letter->text)]) + (null === $letter->html ? [] : ['Html' => $utf8($letter->html)])] + $headers]
                : ['Template' => ['TemplateName' => $letter->template, 'TemplateData' => json_encode((object) $letter->data, \JSON_THROW_ON_ERROR)] + $headers];
            $body = ['FromEmailAddress' => Mime::mailbox($letter->fromName, $sender->email), 'Destination' => ['ToAddresses' => [$letter->to]]];
            if (null !== $sender->replyTo) {
                $body['ReplyToAddresses'] = [$sender->replyTo];
            }
            $text = Seams::json($body + ['Content' => $content, 'EmailTags' => [['Name' => 'clikgate_message_id', 'Value' => $letter->id]]] + self::given('ConfigurationSetName', $configurationSet));

            return new Ask($url, Vault\Aws::sign('POST', $url, ['content-type' => 'application/json'], $text, $region, 'ses', $found, $seams->now()), $text, $timeout);
        }, static function (Answer $answer): Result {
            $type = $answer->headers['x-amzn-errortype'] ?? $answer->at('__type');
            $name = null;
            if (\is_string($type)) {
                $hash = strrpos($type, '#');
                $name = explode(':', false === $hash ? $type : substr($type, $hash + 1), 2)[0];
                $name = str_ends_with($name, 'Exception') ? substr($name, 0, -9) : $name;
            }
            if ($answer->status >= 400 && \in_array($name, self::SES_LIMITED, true)) {
                return Result::of(SendOutcome::retry('rate_limited', $answer->retryAfter()), $answer->status, $name);
            }
            if ($answer->status >= 400 && \in_array($name, self::SES_ACCOUNT, true)) {
                return Result::of(SendOutcome::failed('not_configured'), $answer->status, $name);
            }

            return Seams::byStatus($answer, $name);
        });
    }
}
