<?php

declare(strict_types=1);

// Messages through ready-made connectors: email with SendGrid, SMS with Termii. No send function of your own to write.
//   composer require clikgate/clikgate-php
//   CLIKGATE_API_KEY=cg_test_… SENDGRID_API_KEY=… TERMII_API_KEY=… TERMII_BASE_URL=… vendor/bin/clikgate-messages connectors.php
// Push can go through your server too, with FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)": for when you don't want
// Clikgate to hold your push keys. Otherwise upload them to Clikgate, and it sends your push messages itself.
// The API key needs the scope messages:send. The provider keys stay on this server: Clikgate never gets them.

use Clikgate\Clikgate;
use Clikgate\Connectors;
use Clikgate\Connectors\InvalidToken;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\ValuesRequest;

require_once __DIR__ . '/vendor/autoload.php';
require_once __DIR__ . '/customers.php';

$clikgate = new Clikgate();
$clikgate->messages
    ->setVariables([['name' => 'first_name', 'description' => "The customer's first name"]])
    ->onValues(static fn(ValuesRequest $request): array => ['first_name' => customer($request->customerId)['firstName'] ?? null])
    // An email address, a phone number with its country code, or the tokens of the customer's devices. Null: the message is skipped
    ->onContact(static function (ContactRequest $request): string|array|null {
        $customer = customer($request->customerId);

        return match ($request->channel) {
            'email' => $customer['email'] ?? null,
            'sms' => $customer['phone'] ?? null,
            default => $customer['deviceTokens'] ?? null,
        };
    })
    // Wrong options throw here, when the worker starts, and not with the first message
    ->onSend('email', Connectors::sendgrid(['apiKey' => getenv('SENDGRID_API_KEY'), 'fromEmail' => 'hello@shop.example', 'fromName' => 'Shop']))
    ->onSend('sms', Connectors::termii(['apiKey' => getenv('TERMII_API_KEY'), 'sender' => 'Shop', 'baseUrl' => getenv('TERMII_BASE_URL')]));

$firebase = (string) getenv('FIREBASE_SERVICE_ACCOUNT');
if ('' !== $firebase) {
    $clikgate->messages->onSend('push', Connectors::fcm([
        'serviceAccount' => $firebase,
        // The app was removed from that device: don't try it again
        'onInvalidToken' => static fn(InvalidToken $gone) => forgetDevice($gone->customerId, $gone->token),
    ]));
}

// A marketing email also needs an unsubscribe_url from onValues: smtp.php has one, with its page
return $clikgate;
