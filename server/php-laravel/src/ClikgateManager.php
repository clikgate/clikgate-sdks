<?php

declare(strict_types=1);

namespace Clikgate\Laravel;

use Clikgate\Carts;
use Clikgate\ClickIds;
use Clikgate\Clicks;
use Clikgate\Clikgate as Client;
use Clikgate\Codes;
use Clikgate\Conversions;
use Clikgate\CreatorProgramme;
use Clikgate\CustomerImports;
use Clikgate\Customers;
use Clikgate\DiscountCodeLists;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Flows;
use Clikgate\Generated\ApiClient;
use Clikgate\Goals;
use Clikgate\Installations;
use Clikgate\Installs;
use Clikgate\KnownCustomers;
use Clikgate\Laravel\Jobs\SendGoal;
use Clikgate\Links;
use Clikgate\Messages;
use Clikgate\MessageSigning;
use Clikgate\Model\WebhookEvent;
use Clikgate\Payments;
use Clikgate\People;
use Clikgate\Privacy;
use Clikgate\Push;
use Clikgate\QuestionAnswers;
use Clikgate\ReferralCodes;
use Clikgate\Referrals;
use Clikgate\Segments;
use Clikgate\Webhooks;
use Clikgate\WebsiteMessages;
use Illuminate\Contracts\Foundation\Application;

/**
 * What the `Clikgate` facade calls. `goal()` dispatches a queued job when `clikgate.queue` (`CLIKGATE_QUEUE`)
 * is set, and otherwise sends with the client's send mode. Everything else goes to the client.
 */
final class ClikgateManager
{
    public function __construct(private readonly Application $app) {}

    public function client(): Client
    {
        return $this->app->make(Client::class);
    }

    /**
     * Record a goal. Never throws. With `CLIKGATE_QUEUE` set, a {@see SendGoal} job sends it (retried by the queue;
     * the API ignores a second event with the same goal and reference, so a retry never double counts).
     *
     * ```php
     * Clikgate::goal('account_opened', ['clickId' => $application->click_id, 'reference' => $application->reference, 'value' => '2000000']);
     * ```
     *
     * @param array<string, mixed> $options
     */
    public function goal(string $key, array $options): void
    {
        $connection = $this->setting('clikgate.queue');
        if (\is_string($connection) && '' !== $connection) {
            try {
                $job = (new SendGoal($key, $options))->onConnection($connection);
                $queue = $this->setting('clikgate.queue_name');
                if (\is_string($queue) && '' !== $queue) {
                    $job->onQueue($queue);
                }
                dispatch($job);

                return;
            } catch (\Throwable $e) {
                report($e); // fall back to sending now: goal() never throws
            }
        }
        $this->client()->goal($key, $options);
    }

    private function setting(string $key): mixed
    {
        $repository = $this->app->make('config');

        return $repository instanceof \Illuminate\Contracts\Config\Repository ? $repository->get($key) : null;
    }

    public function goals(): Goals
    {
        return $this->client()->goals;
    }

    public function links(): Links
    {
        return $this->client()->links;
    }

    public function conversions(): Conversions
    {
        return $this->client()->conversions;
    }

    /**
     * Payments confirmed by your server, right after your own verification with the gateway.
     *
     * ```php
     * Clikgate::payments()->fromPaystack($verifyResponse, ['goal' => 'order_paid']);
     * ```
     */
    public function payments(): Payments
    {
        return $this->client()->payments;
    }

    public function clicks(): Clicks
    {
        return $this->client()->clicks;
    }

    /** Existing customers from before you added Clikgate: `import()` and `remove()`. */
    public function knownCustomers(): KnownCustomers
    {
        return $this->client()->knownCustomers;
    }

    /**
     * Referrals: referrers, referrals, overrides, steps and imports.
     *
     * ```php
     * $referrer = Clikgate::referrals()->getOrCreateReferrer('rpg_…', ['customerId' => (string) $user->id]);
     * // Your own exact code for a new referrer (409 code_taken when it is used in your organisation):
     * $referrer = Clikgate::referrals()->getOrCreateReferrer('rpg_…', ['customerId' => (string) $user->id, 'code' => 'ADA2026']);
     * // Your organisation's default programme, without its ID:
     * $referrer = Clikgate::referrals()->getOrCreateDefaultReferrer(['customerId' => (string) $user->id]);
     * ```
     */
    public function referrals(): Referrals
    {
        return $this->client()->referrals;
    }

    /**
     * Custom referral codes: `create()`, `list()`, `listPage()`, `get()`, `update()`, `disable()`, `enable()`, `check()`, `suggest()`.
     *
     * ```php
     * $code = Clikgate::referralCodes()->create(['programId' => 'rpg_…', 'owner' => ['type' => 'person', 'customerId' => (string) $user->id], 'code' => 'LAGOSFAIR']);
     * ```
     */
    public function referralCodes(): ReferralCodes
    {
        return $this->client()->referralCodes;
    }

    /**
     * Creator programme: earnings and creators, `approve()`, `reject()`, `hold()`, `reverse()`, reward delivery, user
     * links and statement adjustments.
     *
     * ```php
     * Clikgate::creatorProgramme()->reject($programId, $earningId, ['reasonCode' => 'not_eligible', 'note' => 'KYC not passed']);
     * ```
     */
    public function creatorProgramme(): CreatorProgramme
    {
        return $this->client()->creatorProgramme;
    }

    /** Privacy requests: `createRequest()`, `getRequest()`. */
    public function privacy(): Privacy
    {
        return $this->client()->privacy;
    }

    /** People: `get()`, `search()`, `setLabel()`. */
    public function people(): People
    {
        return $this->client()->people;
    }

    /** Installs: `getByCustomer()`, `getByInstallation()`. */
    public function installs(): Installs
    {
        return $this->client()->installs;
    }

    /** Offline and referral codes: `redeem()`. */
    public function codes(): Codes
    {
        return $this->client()->codes;
    }

    /** The Customer Trail, by your customer ID: `get()`, `list()`, `timeline()`, `setAttributes()`, `setTags()`, `listTags()`, `export()`, `delete()`, `getDeletion()`. */
    public function customers(): Customers
    {
        return $this->client()->customers;
    }

    /** Segments and manual groups: `list()`, `get()`, `create()`, `update()`, `delete()`, `members()`, `addMembers()`, `removeMembers()`, `summary()`. */
    public function segments(): Segments
    {
        return $this->client()->segments;
    }

    /** Answers to the question blocks of in-app messages: `list()`, `listPage()`, `lookup()`, `lookupPage()`, `summary()`, `export()`. */
    public function questionAnswers(): QuestionAnswers
    {
        return $this->client()->questionAnswers;
    }

    /** Flows: `list()`, `get()`, `create()`, `update()`, `publish()`, `pause()`, `resume()`, `addPeople()`, `removePeople()`, `results()`, `performance()`, `abTests()`, `breakdown()`, `export()`, … */
    public function flows(): Flows
    {
        return $this->client()->flows;
    }

    /** Website messages: `list()`, `get()`, `create()`, `update()`, `publish()`, `pause()`, `end()`, `results()`, `abBreakdown()`, … */
    public function websiteMessages(): WebsiteMessages
    {
        return $this->client()->websiteMessages;
    }

    /** Discount code lists for flow steps: `list()`, `get()`, `create()`, `update()`, `delete()`, `addCodes()`. */
    public function discountCodeLists(): DiscountCodeLists
    {
        return $this->client()->discountCodeLists;
    }

    /** Imports of your existing customers and their past payments: `importRows()`, `list()`, `get()`. */
    public function customerImports(): CustomerImports
    {
        return $this->client()->customerImports;
    }

    /** Uninstalls reported by your server: `reportUninstalled()`, `reportStillInstalled()`, `reportNoPushToken()`, `reportPushResults()`, `getCheckRequest()`. The helpers `Installations::pushResultFromApns()` and `pushResultFromFcm()` are static. */
    public function installations(): Installations
    {
        return $this->client()->installations;
    }

    /** Cart events from your server: `reportEvents()`. */
    public function carts(): Carts
    {
        return $this->client()->carts;
    }

    /** Push sent by Clikgate: `getSendingStatus()`, `updateSending()`, `setApnsCredentials()`, `setFcmCredentials()`, `listCredentials()`, `deleteCredentials()`, `testCredentials()`. */
    public function push(): Push
    {
        return $this->client()->push;
    }

    public function clickIds(): ClickIds
    {
        return $this->client()->clickIds;
    }

    /**
     * Tell the `clikgate` middleware whether the visitor allowed attribution (SPEC 13.2), e.g. from your consent
     * banner's cookie. Without it, `cookie.consent` in the config, else the edge rule. Null removes the callback.
     *
     * ```php
     * Clikgate::consentUsing(fn (Request $request): bool => $request->cookie('consent') === 'all');   // in a service provider
     * ```
     *
     * @param (callable(\Illuminate\Http\Request): bool)|null $callback
     */
    public function consentUsing(?callable $callback): void
    {
        \Clikgate\Laravel\Http\Middleware\CaptureClickId::consentUsing($callback);
    }

    /**
     * Message signing: on when the signing keys are set. The signing route is `Route::clikgateSigning()`, the
     * worker `php artisan clikgate:signer`.
     *
     * ```php
     * $notice = Clikgate::signing()->revoke('live');   // the main key is lost or exposed; can't be undone
     * ```
     */
    public function signing(): MessageSigning
    {
        return $this->client()->signing;
    }

    /**
     * Messages your own server sends for your flows: `fill()`, `optOut()`, `optIn()`, `reportOptOuts()`, `getOptOuts()`,
     * `reportDelivery()`, … Your functions are in `clikgate.messages`; the worker is `php artisan clikgate:messages`, the
     * webhook route `Route::clikgateMessages()`.
     *
     * ```php
     * Clikgate::messages()->optOut((string) $user->id, 'email');   // your unsubscribe page
     * ```
     */
    public function messages(): Messages
    {
        return $this->client()->messages;
    }

    public function api(): ApiClient
    {
        return $this->client()->api;
    }

    /**
     * @return array<string, mixed>|null
     */
    public function config(): ?array
    {
        return $this->client()->config();
    }

    public function flush(float $timeout = 10.0): bool
    {
        return $this->client()->flush($timeout);
    }

    /**
     * Create an identity token for the signed-in user (path A of
     * https://clikgate.com/docs/identify-users): return it in your sign-in and "current user" responses, and the app
     * passes it to the mobile SDK's `identifyUser()`. Uses `clikgate.identity_secret` (`CLIKGATE_IDENTITY_SECRET`), or
     * with `appId` that app's secret from `clikgate.identity_secrets` (`CLIKGATE_IDENTITY_SECRETS`). No network call.
     *
     * ```php
     * return response()->json(['user' => $user, 'clikgateIdentityToken' => Clikgate::createIdentityToken((string) $user->id)]);
     * // With the account date (version 2), so existing customers are never counted as referrals or new customers:
     * Clikgate::createIdentityToken((string) $user->id, ['customerSince' => $user->created_at]);
     * ```
     *
     * @param array{appId?: ?string, issuedAt?: ?int, customerSince?: \DateTimeInterface|int|null} $options
     */
    public function createIdentityToken(string $customerId, array $options = []): string
    {
        $raw = $this->setting('clikgate.identity_secrets');
        if (null !== $raw && '' !== $raw && null === ClikgateServiceProvider::identitySecrets($raw)) {
            // Never echo the value: it holds secrets.
            throw new ConfigurationException('clikgate.identity_secrets (CLIKGATE_IDENTITY_SECRETS) must be a JSON object of app IDs to identity secrets, e.g. {"app_…": "cgis_…"}.', 'invalid_identity_secrets', param: 'identity_secrets');
        }

        return $this->client()->createIdentityToken($customerId, $options);
    }

    /**
     * Tell Clikgate who a person is (see {@see Client::identifyUser()}). Path B of
     * https://clikgate.com/docs/identify-users needs no identity secret or token: the app sends the mobile SDK's
     * `Clikgate-Installation` header with its sign-in request and signed-in requests. After your own sign-in check
     * succeeds, and at every signed-in app open, pass `$request->clikgateInstallation()` (the parsed header, or
     * the raw header string) as `installation` with your signed-in user's ID (never a customer ID read from the
     * request). It is `null` when the header is missing or invalid (tracking is off): skip the call.
     *
     * ```php
     * if (null !== $installation = $request->clikgateInstallation()) {
     *     Clikgate::identifyUser(['installation' => $installation, 'customerId' => (string) $user->id]);
     * }
     * ```
     *
     * `customerSince` is when they became your customer; Clikgate keeps the earliest date unless
     * `customerSinceReplace` is true.
     *
     * @param array{clickId?: ?string, installation?: string|\Clikgate\Installation|null, appId?: ?string, installationId?: ?string, customerId?: ?string, label?: ?string, customerSince?: string|\DateTimeInterface|int|null, customerSinceReplace?: ?bool} $params
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed>
     */
    public function identifyUser(array $params, array $requestOptions = []): array
    {
        return $this->client()->identifyUser($params, $requestOptions);
    }

    /**
     * Verify a webhook (see {@see Webhooks::verify()}).
     *
     * ```php
     * $event = Clikgate::verifyWebhook($request->getContent(), $request->header('Clikgate-Signature'), config('services.clikgate.webhook_secret'));
     * $referral = $event->asReferral();   // null for other event types; $event['type'] keeps working
     * ```
     */
    public function verifyWebhook(string $rawBody, ?string $signatureHeader, string $secret, int $tolerance = 300): WebhookEvent
    {
        return Webhooks::verify($rawBody, $signatureHeader, $secret, $tolerance);
    }
}
