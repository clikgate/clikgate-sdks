<?php

declare(strict_types=1);

namespace App\Clikgate;

use Clikgate\Messages\SendOutcome;
use Clikgate\Messages\SmsMessage;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Http;

/** config/clikgate.php: messages.send.sms. Your own send function: here an SMS gateway with a small JSON API. */
final class SendSms
{
    /** Returning nothing means the provider took it. */
    public function __invoke(SmsMessage $message): ?SendOutcome
    {
        try {
            // The ID never changes for one message: a provider that takes such a key sends it once
            $answer = Http::withToken((string) config('services.sms.key'))
                ->withHeaders(['Idempotency-Key' => $message->id])
                ->withoutRedirecting() // the key and the phone number go to this address only
                ->connectTimeout(5)
                ->timeout(15)
                ->post((string) config('services.sms.url'), ['to' => $message->contact, 'text' => $message->sms->text]);
        } catch (ConnectionException $error) {
            if (1 === preg_match('/\AcURL error [67]:/', $error->getMessage())) { // no such host, or no connection
                return SendOutcome::retry('provider_unavailable'); // certain that nothing was sent
            }
            throw $error; // a timeout, for example: it may have been taken, so it is "failed" and never sent twice
        }
        if (429 === $answer->status()) {
            return SendOutcome::retry('rate_limited', 120);
        }

        return $answer->successful() ? null : SendOutcome::failed($answer->serverError() ? 'internal' : 'provider_rejected');
    }
}
