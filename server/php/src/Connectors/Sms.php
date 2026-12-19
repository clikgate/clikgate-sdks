<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Messages\Message;
use Clikgate\Messages\SendOutcome;
use Clikgate\Messages\SmsMessage;

/**
 * SMS through Termii, Infobip, Africa's Talking and Twilio.
 *
 * @internal
 */
final class Sms
{
    private const JSON_TYPE = ['content-type' => 'application/json', 'accept' => 'application/json'];
    private const FORM_TYPE = ['content-type' => 'application/x-www-form-urlencoded', 'accept' => 'application/json'];
    private const GSM = '/\A[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,\-.\/0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà\f^{}\\\\\[~\]|€]*+\z/u';
    private const INFOBIP_ACCOUNT = [6, 11, 12, 13, 17, 18, 19];
    private const TWILIO_ACCOUNT = [21212, 21408, 21603, 21606, 21608, 21659, 21703, 21705];

    /**
     * @param \Closure(string, string, string): Ask $ask  given the digits, the text and the request's ID
     * @param \Closure(Answer): Result              $read
     */
    private static function connector(string $name, Seams $seams, \Closure $ask, \Closure $read): Connector
    {
        return new Connector($name, 'sms', static function (#[\SensitiveParameter] Message $message) use ($seams, $ask, $read): Result {
            if (!$message instanceof SmsMessage || !\is_string($message->contact)) {
                return Result::of(SendOutcome::failed('not_configured'), 'contact_missing');
            }
            $digits = Contact::phoneDigits($message->contact);

            return null === $digits ? Result::of(SendOutcome::skipped('no_contact'), 'contact_unusable') : $seams->call($ask($digits, $message->sms->text, $message->id), $read);
        });
    }

    /** @param array<array-key, mixed> $given */
    public static function termii(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('termii', $given);
        $apiKey = $options->text('apiKey');
        $sender = $options->text('sender');
        $url = $options->baseUrl('baseUrl') . '/api/sms/send';
        $channel = $options->oneOf('channel', ['generic', 'dnd']);
        $timeout = $options->timeout();
        $options->done();

        return self::connector('termii', $seams, static function (string $to, string $text) use ($apiKey, $sender, $url, $channel, $timeout): Ask {
            $type = 1 === preg_match(self::GSM, $text) ? 'plain' : 'unicode';

            return new Ask($url, self::JSON_TYPE, Seams::json(['api_key' => $apiKey, 'to' => $to, 'from' => $sender, 'sms' => $text, 'type' => $type, 'channel' => $channel]), $timeout);
        }, static function (Answer $answer): Result {
            $code = $answer->at('code');
            if (!$answer->isTaken()) {
                return Seams::byStatus($answer, $code);
            }
            $id = $answer->at('message_id');

            return (\is_string($id) && '' !== $id) || 'ok' === $code ? Result::of(SendOutcome::accepted(), $answer->status) : Result::unreadable();
        });
    }

    /** @param array<array-key, mixed> $given */
    public static function infobip(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('infobip', $given);
        $apiKey = $options->text('apiKey');
        $sender = $options->text('sender');
        $url = $options->baseUrl('baseUrl') . '/sms/3/messages';
        $timeout = $options->timeout();
        $options->done();

        return self::connector('infobip', $seams, static function (string $to, string $text, string $id) use ($apiKey, $sender, $url, $timeout): Ask {
            $message = ['sender' => $sender, 'destinations' => [['to' => $to, 'messageId' => $id]], 'content' => ['text' => $text]];

            return new Ask($url, self::JSON_TYPE + ['authorization' => "App {$apiKey}"], Seams::json(['messages' => [$message]]), $timeout);
        }, static function (Answer $answer): Result {
            if (!$answer->isTaken()) {
                return Seams::byStatus($answer, $answer->at('errorCode') ?? $answer->at('requestError', 'serviceException', 'messageId'));
            }
            $group = $answer->at('messages', 0, 'status', 'groupId');
            $id = $answer->at('messages', 0, 'status', 'id');
            if (!\is_int($group) || !\is_int($id)) {
                return Result::unreadable();
            }
            $account = \in_array($id, self::INFOBIP_ACCOUNT, true);
            $outcome = match (true) {
                // It has this message already
                23 === $id => SendOutcome::accepted(),
                21 === $id => SendOutcome::retry('provider_unavailable'),
                $account => SendOutcome::failed('not_configured'),
                1 === $group || 3 === $group => SendOutcome::accepted(),
                default => SendOutcome::failed('provider_rejected'),
            };

            return Result::of($outcome, $answer->status, $id);
        });
    }

    /** @param array<array-key, mixed> $given */
    public static function africasTalking(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('africasTalking', $given);
        $apiKey = $options->text('apiKey');
        $username = $options->text('username');
        $sender = $options->optional('sender');
        $timeout = $options->timeout();
        $options->done();
        $url = 'https://api.' . ('sandbox' === $username ? 'sandbox.' : '') . 'africastalking.com/version1/messaging';

        return self::connector('africas_talking', $seams, static function (string $to, string $text) use ($apiKey, $username, $sender, $url, $timeout): Ask {
            $form = ['username' => $username, 'to' => "+{$to}", 'message' => $text, 'bulkSMSMode' => '1'] + (null === $sender ? [] : ['from' => $sender]);

            return new Ask($url, self::FORM_TYPE + ['apikey' => $apiKey], http_build_query($form, '', '&'), $timeout);
        }, static function (Answer $answer): Result {
            if (!$answer->isTaken()) {
                return Seams::byStatus($answer);
            }
            $code = $answer->at('SMSMessageData', 'Recipients', 0, 'statusCode');
            if (!\is_int($code)) {
                $said = $answer->at('SMSMessageData', 'Message');
                if (!\is_string($said) || [] !== $answer->at('SMSMessageData', 'Recipients')) {
                    return Result::unreadable();
                }

                return Result::of(SendOutcome::failed('InvalidSenderId' === $said ? 'not_configured' : 'provider_rejected'), $answer->status, 'no_recipient');
            }

            return Result::of(match ($code) {
                100, 101, 102 => SendOutcome::accepted(),
                402, 405 => SendOutcome::failed('not_configured'),
                500, 501 => SendOutcome::failed('internal'),
                default => SendOutcome::failed('provider_rejected'),
            }, $answer->status, $code);
        });
    }

    /** @param array<array-key, mixed> $given */
    public static function twilio(#[\SensitiveParameter] array $given, Seams $seams): Connector
    {
        $options = new Options('twilio', $given);
        $accountSid = $options->text('accountSid', '/\A[A-Za-z0-9]{1,64}\z/');
        $authToken = $options->optional('authToken');
        $apiKey = $options->optional('apiKey');
        $apiKeySecret = $options->optional('apiKeySecret');
        $sender = $options->optional('sender');
        $service = $options->optional('messagingServiceSid', '/\A[A-Za-z0-9]{1,64}\z/');
        $timeout = $options->timeout();
        $options->done();
        if (null !== $authToken && (null !== $apiKey || null !== $apiKeySecret)) {
            $options->refuse('authToken', 'give authToken, or apiKey and apiKeySecret, not both.');
        }
        if (null !== $apiKey && null === $apiKeySecret) {
            $options->refuse('apiKeySecret', 'apiKeySecret is missing.');
        }
        if (null === $apiKey && null !== $apiKeySecret) {
            $options->refuse('apiKey', 'apiKey is missing.');
        }
        if (null === $authToken && null === $apiKey) {
            $options->refuse('authToken', 'give authToken, or apiKey and apiKeySecret.');
        }
        if (null !== $sender && null !== $service) {
            $options->refuse('messagingServiceSid', 'give sender or messagingServiceSid, not both.');
        }
        if (null === $sender && null === $service) {
            $options->refuse('sender', 'give sender or messagingServiceSid.');
        }
        $authorization = 'Basic ' . base64_encode(null !== $authToken ? "{$accountSid}:{$authToken}" : "{$apiKey}:{$apiKeySecret}");
        $from = null !== $service ? ['MessagingServiceSid' => $service] : ['From' => $sender];
        $url = "https://api.twilio.com/2010-04-01/Accounts/{$accountSid}/Messages.json";

        return self::connector('twilio', $seams, static function (string $to, string $text) use ($authorization, $from, $url, $timeout): Ask {
            return new Ask($url, self::FORM_TYPE + ['authorization' => $authorization], http_build_query(['To' => "+{$to}"] + $from + ['Body' => $text], '', '&'), $timeout);
        }, static function (Answer $answer): Result {
            $code = $answer->isTaken() ? null : $answer->at('code');

            return match (true) {
                21610 === $code => Result::of(SendOutcome::skipped('opted_out'), $answer->status, $code),
                20429 === $code, 21611 === $code => Result::of(SendOutcome::retry('rate_limited', $answer->retryAfter()), $answer->status, $code),
                \in_array($code, self::TWILIO_ACCOUNT, true) => Result::of(SendOutcome::failed('not_configured'), $answer->status, $code),
                default => Seams::byStatus($answer, $code),
            };
        });
    }
}
