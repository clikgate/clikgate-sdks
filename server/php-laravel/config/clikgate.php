<?php

declare(strict_types=1);

// Clikgate (php artisan vendor:publish --tag=clikgate-config). Every key can stay as is: the API key comes
// from CLIKGATE_API_KEY. See https://clikgate.com/docs/sdks/php/laravel.

return [
    // cg_live_… or cg_test_… (Developers › API keys & clients)
    'api_key' => env('CLIKGATE_API_KEY'),
    'base_url' => env('CLIKGATE_BASE_URL'),

    // sync (default), after_response (sent after the response has gone to the visitor) or background
    'send_mode' => env('CLIKGATE_SEND_MODE', 'sync'),

    // A queue connection (e.g. "redis") makes Clikgate::goal() dispatch a queued job instead (recommended).
    'queue' => env('CLIKGATE_QUEUE'),
    'queue_name' => env('CLIKGATE_QUEUE_NAME'),

    // "auto" (follow the organisation's setting), true or false
    'private_mode' => env('CLIKGATE_PRIVATE_MODE', 'auto'),

    // seconds, per attempt
    'timeout' => is_numeric(env('CLIKGATE_TIMEOUT')) ? (float) env('CLIKGATE_TIMEOUT') : 3.0,
    'max_retries' => is_numeric(env('CLIKGATE_MAX_RETRIES')) ? (int) env('CLIKGATE_MAX_RETRIES') : 3,
    'proxy' => env('CLIKGATE_PROXY'),
    'click_id_param' => env('CLIKGATE_CLICK_ID_PARAM'),

    // Identity tokens (Clikgate::createIdentityToken(), https://clikgate.com/docs/identify-users): the app's identity
    // secret (Developers › SDKs › your app › Set up identity › Identity secret), on the server only. For several apps, CLIKGATE_IDENTITY_SECRETS is a
    // JSON object of app IDs to secrets, e.g. {"app_…": "cgis_…"}.
    'identity_secret' => env('CLIKGATE_IDENTITY_SECRET'),
    'identity_secrets' => env('CLIKGATE_IDENTITY_SECRETS'),

    // Message signing (https://clikgate.com/docs/sdks/php/laravel#message-signing): your own server signs every
    // in-app message before it can be published. On when the keys are set, off without them. Keys go in .env (or
    // your secrets manager), never in this file. Each key may be a list during a key change, or a key vault
    // reference (gcp-kms://…, aws-kms://…, azure-kv://…). Several keys may stand in one value, separated by commas.
    'signing' => [
        'enabled' => env('CLIKGATE_SIGNING_ENABLED', true),
        'key' => env('CLIKGATE_SIGNING_KEY'),
        'backup_key' => env('CLIKGATE_SIGNING_BACKUP_KEY'),
        'test_key' => env('CLIKGATE_SIGNING_TEST_KEY'),
        // The path of your settings file (clikgate-signing.yaml), or the settings as an array of the same shape (web,
        // app, text, limits with max_days and max_start_days, approval, …; a null value is a setting you didn't
        // give); none: the built-in rules
        'rules' => env('CLIKGATE_SIGNING_RULES'),
        // For Route::clikgateSigning() (serverless): the request key from Settings › Signing, and optionally the only
        // addresses Clikgate may call from and how many proxies of your own stand in front (one digit, 0 to 9)
        'request_key' => env('CLIKGATE_SIGNING_REQUEST_KEY'),
        'allowed_ips' => env('CLIKGATE_SIGNING_ALLOWED_IPS'),
        'trusted_proxies' => env('CLIKGATE_SIGNING_TRUSTED_PROXIES'),
        // For mode: approval: an invokable class of yours, given a Clikgate\Signing\ApprovalRequest, returning
        // $request->approve($storedHash, $who), $request->refuse($storedHash, $who) or 'pending'. Keep each decision with
        // the $request->documentsSha256 the person saw, and answer with that stored hash
        'approve' => null,
    ],

    // Messages your own server sends for your flows (https://clikgate.com/docs/sdks/php/laravel#messages-your-server-sends):
    // run `php artisan clikgate:messages`, or add Route::clikgateMessages() on a serverless host. The API key needs the
    // scope messages:send. Each class is invokable, one of yours, and made by the container.
    'messages' => [
        // The variables this server fills: names and what they are, never a value, e.g.
        // ['first_name' => "The customer's first name"]
        'variables' => [],
        // Given a Clikgate\Messages\ValuesRequest (customerId, needed, channel); returns the values by name
        'values' => null,
        // Given a Clikgate\Messages\ContactRequest (customerId, channel); returns the address, number or token, or null
        'contact' => null,
        // The send function of each channel: 'email', 'sms', 'push'. Clikgate\Laravel\Messages\MailSender::class sends
        // emails with Laravel's own Mail. A provider connector is an array with its name and options, e.g.
        // 'sms' => ['connector' => 'termii', 'api_key' => env('TERMII_API_KEY'), 'sender' => 'Shop', 'base_url' => env('TERMII_BASE_URL')]
        'send' => [],
        // The mailer MailSender uses; null: your default one
        'mailer' => null,
        // For Route::clikgateMessages(): the webhook endpoint's secret (several during a change, separated by commas)
        'webhook_secret' => env('CLIKGATE_WEBHOOK_SECRET'),
        // How variables are written in what this server gets: '{{ }}', '{ }', '*| |*' or '% %'
        'variable_style' => '{{ }}',
        // Seconds your functions may take, and how many messages one poll may bring (1 to 20)
        'values_timeout' => 2,
        'send_timeout' => 60,
        'concurrency' => 5,
    ],

    // The click-ID cookie written by the "clikgate" middleware and by Route::clikgateKeep('/cg/keep') (days: 1-400)
    'cookie' => [
        'persist' => true,
        'days' => 30,
        'domain' => env('CLIKGATE_COOKIE_DOMAIN'),
        // /cg/keep always adds Secure unless this is false (e.g. plain http://localhost while developing)
        'keep_secure' => true,
        // Did the visitor allow attribution? null: the cookie is used when the web script marked it (_cg_ok=1) or when
        // the visitor's country is unknown or outside the EEA, the UK and Switzerland. true, false, or an invokable
        // class given the request and returning a bool (e.g. reading your consent banner's cookie). Clikgate::consentUsing()
        // does the same from a service provider.
        'consent' => null,
    ],
];
