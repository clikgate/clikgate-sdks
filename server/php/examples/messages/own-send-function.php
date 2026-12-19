<?php

declare(strict_types=1);

// Messages your own server sends, through any provider: here an SMS gateway with a small JSON API.
//   composer require clikgate/clikgate-php
//   CLIKGATE_API_KEY=cg_test_… SMS_URL=https://sms.example/send SMS_KEY=… vendor/bin/clikgate-messages own-send-function.php
// The API key needs the scope messages:send. With a test key only Test messages come in.

use Clikgate\Clikgate;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\SendOutcome;
use Clikgate\Messages\SmsMessage;
use Clikgate\Messages\ValuesRequest;

require_once __DIR__ . '/vendor/autoload.php';
require_once __DIR__ . '/customers.php';

$clikgate = new Clikgate();
$clikgate->messages
    // 1. The variables your team can use in messages: names only, never a value
    ->setVariables([['name' => 'first_name', 'description' => "The customer's first name"]])
    // 2. Their values, read here and filled in here (at most 2 seconds)
    ->onValues(static fn(ValuesRequest $request): array => ['first_name' => customer($request->customerId)['firstName'] ?? null])
    // 3. Where the message goes. Null: the customer has no phone number, and the message is skipped
    ->onContact(static fn(ContactRequest $request): ?string => customer($request->customerId)['phone'] ?? null)
    // 4. Your own send function: returning nothing means the provider took it
    ->onSend('sms', static function (SmsMessage $message): ?SendOutcome {
        $request = curl_init((string) getenv('SMS_URL'));
        if (false === $request) {
            return SendOutcome::failed('not_configured');
        }
        curl_setopt_array($request, [
            \CURLOPT_POSTFIELDS => json_encode(['to' => $message->contact, 'text' => $message->sms->text], \JSON_THROW_ON_ERROR),
            // The ID never changes for one message: a provider that takes such a key sends it once
            \CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer ' . getenv('SMS_KEY'), "Idempotency-Key: {$message->id}"],
            \CURLOPT_RETURNTRANSFER => true,
            \CURLOPT_FOLLOWLOCATION => false, // the key and the phone number go to this address only
            \CURLOPT_CONNECTTIMEOUT => 5,
            \CURLOPT_TIMEOUT => 15,
        ]);
        curl_exec($request);
        $error = curl_errno($request);
        if (\CURLE_COULDNT_RESOLVE_HOST === $error || \CURLE_COULDNT_CONNECT === $error) {
            // Certain that nothing was sent: the connection was never made
            return SendOutcome::retry('provider_unavailable');
        }
        $status = curl_getinfo($request, \CURLINFO_RESPONSE_CODE);
        if (0 !== $error || $status >= 500) {
            return SendOutcome::failed('internal'); // it may have been taken: never sent twice
        }
        if (429 === $status) {
            return SendOutcome::retry('rate_limited', 120);
        }

        return $status >= 200 && $status < 300 ? null : SendOutcome::failed('provider_rejected');
    });

// 5. vendor/bin/clikgate-messages asks Clikgate for messages with the client this file returns. Serverless instead: the
//    webhook route (an endpoint for send_request.created, its secret in CLIKGATE_WEBHOOK_SECRET)
//      $answer = $clikgate->messages->route()->handle($_SERVER['REQUEST_METHOD'], getallheaders(), file_get_contents('php://input'));
return $clikgate;
