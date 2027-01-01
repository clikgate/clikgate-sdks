<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Exception\ErrorMapper;
use Clikgate\Generated\ApiClient;
use Clikgate\Http\ApiRequest;
use Clikgate\Http\Clock;
use Clikgate\Http\CurlTransport;
use Clikgate\Http\Psr18Transport;
use Clikgate\Http\Requester;
use Clikgate\Http\SystemClock;
use Clikgate\Http\Transport;
use Clikgate\Signing\Hidden;
use Clikgate\Signing\Rules;
use Http\Discovery\Psr17FactoryDiscovery;
use Http\Discovery\Psr18ClientDiscovery;
use Psr\Http\Client\ClientInterface;
use Psr\Log\LoggerInterface;

/**
 * The Clikgate client. Create one per process and reuse it.
 *
 * ```php
 * $clikgate = new \Clikgate\Clikgate();      // reads CLIKGATE_API_KEY
 * $clikgate->goal('account_opened', ['clickId' => $clickId, 'reference' => 'APP-55231', 'value' => '2000000']);
 * ```
 *
 * Options (all optional):
 * - `apiKey`: `cg_live_…` or `cg_test_…` (default: env `CLIKGATE_API_KEY`). The mode comes from the prefix.
 * - `baseUrl`: default env `CLIKGATE_BASE_URL`, else `https://api.clikgate.com`.
 * - `timeout`: per-attempt timeout in seconds (default 3).
 * - `maxRetries`: retries for network errors, timeouts and HTTP 429, 500, 502, 503 and 504 (default 3, at most 10).
 * - `sendMode`: `sync` (default: `goal()` sends at once and blocks), `after_response` (sent after
 *   `fastcgi_finish_request()`, else at shutdown) or `background` (queued; sent per `batchSize`, on `flush()` and at shutdown).
 * - `privateMode`: `'auto'` (default), `true` or `false`.
 * - `clickIdParam`: the click-ID query parameter (default: from config, else `cgid`).
 * - `logger`: a PSR-3 logger (default: `error_log()` for warnings and errors). Warnings carry `['clikgate_code' => …]`.
 * - `onError`: `function (ClikgateException $e, ErrorContext $context): void` for failures that can't throw.
 * - `httpClient`: a PSR-18 client (configure its timeout and proxy yourself). Default: ext-curl, else discovery.
 * - `proxy`: an `http(s)://user:pass@host:port` proxy, or `false` to ignore `https_proxy`/`HTTPS_PROXY`.
 * - `batchSize` (100), `flushInterval` (accepted for parity; PHP has no timers), `maxQueueSize` (10 000),
 *   `shutdownHooks` (true: flush queued events with `register_shutdown_function`).
 * - `signing`: message signing ({@see MessageSigning}): `key`, `backupKey`, `testKey` (a secret key, a key vault
 *   reference or a list), `rules` (the settings file's path, or the settings as an array), `requestKey`,
 *   `allowedIps`, `trustedProxies` (the signing route), `approve`, `onDecision`, `enabled`. Without it, the
 *   `CLIKGATE_SIGNING_*` environment variables are read; without keys anywhere, signing stays off.
 * - `messages`: the messages your server sends for flows ({@see Messages}): `variableStyle` (`'{{ }}'`, `'{ }'`, `'*| |*'` or
 *   `'% %'`), `valuesTimeout` (2 seconds), `sendTimeout` (60 seconds), `concurrency` (5: the most one poll brings back).
 * - Advanced (tests): `clock` (a {@see Clock}) and `random` (a callable returning a float in [0, 1)).
 */
final class Clikgate
{
    private const OPTIONS = ['apiKey', 'baseUrl', 'timeout', 'maxRetries', 'sendMode', 'privateMode', 'clickIdParam', 'logger', 'onError', 'httpClient', 'proxy', 'batchSize', 'flushInterval', 'maxQueueSize', 'shutdownHooks', 'identitySecret', 'identitySecrets', 'signing', 'messages', 'clock', 'random'];

    /** `live` or `test`, from the API key prefix. */
    public readonly string $mode;
    /** Goal events. */
    public readonly Goals $goals;
    /** Conversions (older API). */
    public readonly Conversions $conversions;
    /** Payments confirmed by your server after your own verification: `confirm()`, `fromPaystack()`, ... */
    public readonly Payments $payments;
    /** Links. */
    public readonly Links $links;
    /** Clicks. */
    public readonly Clicks $clicks;
    /** Existing customers from before you added Clikgate: `import()` and `remove()`. */
    public readonly KnownCustomers $knownCustomers;
    /** Referrals: referrers (`getOrCreateReferrer()`, `findReferrer()`), referrals, overrides, steps and imports. */
    public readonly Referrals $referrals;
    /** Custom referral codes: `create()`, `list()`, `listPage()`, `get()`, `update()`, `disable()`, `enable()`, `check()`, `suggest()`. */
    public readonly ReferralCodes $referralCodes;
    /** Creator programme: earnings and creators, `approve()`, `reject()`, `hold()`, `reverse()`, reward delivery, user links and statement adjustments. */
    public readonly CreatorProgramme $creatorProgramme;
    /** Privacy requests: `createRequest()`, `getRequest()`. */
    public readonly Privacy $privacy;
    /** People: `get()`, `search()`, `setLabel()`. */
    public readonly People $people;
    /** Installs: `getByCustomer()`, `getByInstallation()`. */
    public readonly Installs $installs;
    /** Offline and referral codes: `redeem()`. */
    public readonly Codes $codes;
    /** The Customer Trail, by your customer ID: `get()`, `list()`, `timeline()`, `setAttributes()`, `setTags()`, `listTags()`, `export()`, `delete()`, `getDeletion()`. */
    public readonly Customers $customers;
    /** Segments and manual groups: `list()`, `get()`, `create()`, `update()`, `delete()`, `members()`, `addMembers()`, `removeMembers()`, `summary()`. */
    public readonly Segments $segments;
    /** Answers to the question blocks of in-app messages: `list()`, `listPage()`, `lookup()`, `lookupPage()`, `summary()`, `export()`. */
    public readonly QuestionAnswers $questionAnswers;
    /** Flows: `list()`, `listPage()`, `get()`, `create()`, `update()`, `archive()`, `check()`, `publish()`, `approve()`, `reject()`, `pause()`, `resume()`, `duplicate()`, `versions()`, `getVersion()`, `restoreVersion()`, `addPeople()`, `addSegment()`, `removePeople()`, `removeEveryone()`, `results()`, `performance()`, `abTests()`, `abTestBreakdown()`, `pickAbTestWinner()`, `breakdown()`, `export()`. */
    public readonly Flows $flows;
    /** Website messages: `list()`, `listPage()`, `get()`, `create()`, `update()`, `archive()`, `versions()`, `checks()`, `publish()`, `approve()`, `pause()`, `end()`, `duplicate()`, `reject()`, `pickWinner()`, `results()`, `abBreakdown()`. */
    public readonly WebsiteMessages $websiteMessages;
    /** Discount code lists for flow steps: `list()`, `get()`, `create()`, `update()`, `delete()`, `addCodes()`. */
    public readonly DiscountCodeLists $discountCodeLists;
    /** Imports of your existing customers and their past payments: `importRows()`, `list()`, `get()`. */
    public readonly CustomerImports $customerImports;
    /** Uninstalls reported by your server: `reportUninstalled()`, `reportStillInstalled()`, `reportNoPushToken()`, `reportPushResults()`, `getCheckRequest()`; the static helpers `Installations::pushResultFromApns()` and `pushResultFromFcm()`. */
    public readonly Installations $installations;
    /** Cart events from your server: `reportEvents()`. */
    public readonly Carts $carts;
    /** Push sent by Clikgate: `getSendingStatus()`, `updateSending()`, `setApnsCredentials()`, `setFcmCredentials()`, `listCredentials()`, `deleteCredentials()`, `testCredentials()`. */
    public readonly Push $push;
    /** Click-ID helpers using this client's `clickIdParam` (or the organisation's, from config). */
    public readonly ClickIds $clickIds;
    /** Every API-key operation, generated from openapi.json ("advanced"). */
    public readonly ApiClient $api;
    /** Message signing: on when signing keys are set; the signing route, the worker and revocation. */
    public readonly MessageSigning $signing;
    /** Messages your own server sends for flows: `setVariables()`, `onValues()`, `onContact()`, `onSend()`, `worker()`, `handler()`, `handleEvent()`, `declare()`, `fill()`, `optOut()`, `optIn()`, `reportOptOuts()`, `getOptOuts()`, `reportDelivery()`, `start()`, `result()`. */
    public readonly Messages $messages;

    private readonly Core $core;
    private readonly GoalQueue $queue;
    private readonly string $sendMode;
    private bool $closed = false;
    private bool $shutdownRegistered = false;
    private readonly bool $shutdownHooks;

    /**
     * @param array<string, mixed> $options
     *
     * @throws ConfigurationException
     */
    public function __construct(#[\SensitiveParameter] array $options = [])
    {
        foreach (array_keys($options) as $k) {
            if (!\in_array($k, self::OPTIONS, true)) {
                throw self::invalid((string) $k, \sprintf('Unknown option "%s". See https://clikgate.com/docs/sdks/php#options.', $k));
            }
        }
        $apiKey = $options['apiKey'] ?? (getenv('CLIKGATE_API_KEY') ?: null);
        if (!\is_string($apiKey) || '' === $apiKey) {
            throw new ConfigurationException("No API key: pass ['apiKey' => …] or set CLIKGATE_API_KEY (cg_live_… or cg_test_…).", 'missing_api_key', param: 'apiKey');
        }
        if (1 !== preg_match('/^cg_(live|test)_[A-Za-z0-9_]+$/D', $apiKey, $m)) {
            throw new ConfigurationException(\sprintf('The API key is %s. Server SDKs need a cg_live_… or cg_test_… API key from Developers › API keys & clients.', self::keyType($apiKey)), 'invalid_api_key', param: 'apiKey');
        }
        $this->mode = $m[1];
        $baseUrl = $options['baseUrl'] ?? (getenv('CLIKGATE_BASE_URL') ?: 'https://api.clikgate.com');
        if (!\is_string($baseUrl)) {
            throw self::invalid('baseUrl', 'baseUrl must be a string.');
        }
        $baseUrl = rtrim($baseUrl, '/');
        $parts = parse_url($baseUrl);
        $scheme = \is_array($parts) ? ($parts['scheme'] ?? '') : '';
        $host = \is_array($parts) ? ($parts['host'] ?? '') : '';
        if ('' === $host || !('https' === $scheme || ('http' === $scheme && \in_array($host, ['localhost', '127.0.0.1', '[::1]'], true)))) {
            throw self::invalid('baseUrl', 'baseUrl must use https:// (http:// only for localhost).');
        }
        $timeout = self::number($options, 'timeout', 3.0, 0.001, 600.0, false);
        $maxRetries = (int) self::number($options, 'maxRetries', 3, 0, 10, true);
        $batchSize = (int) self::number($options, 'batchSize', 100, 1, 500, true);
        self::number($options, 'flushInterval', 1.0, 0.001, 3600.0, false);
        $maxQueueSize = (int) self::number($options, 'maxQueueSize', 10_000, 1, 1_000_000, true);
        $sendMode = $options['sendMode'] ?? 'sync';
        if (!\in_array($sendMode, ['sync', 'background', 'after_response'], true)) {
            throw self::invalid('sendMode', "sendMode must be 'sync', 'after_response' or 'background'.");
        }
        $privateMode = $options['privateMode'] ?? 'auto';
        if ('auto' !== $privateMode && !\is_bool($privateMode)) {
            throw self::invalid('privateMode', "privateMode must be 'auto', true or false.");
        }
        $clickIdParam = $options['clickIdParam'] ?? null;
        if (null !== $clickIdParam && (!\is_string($clickIdParam) || 1 !== preg_match('/^[A-Za-z0-9_]{1,32}$/D', $clickIdParam))) {
            throw self::invalid('clickIdParam', 'clickIdParam must be 1-32 letters, digits or underscores.');
        }
        $logger = $options['logger'] ?? new ErrorLogLogger();
        if (!$logger instanceof LoggerInterface) {
            throw self::invalid('logger', 'logger must be a PSR-3 LoggerInterface.');
        }
        $onError = $options['onError'] ?? null;
        if (null !== $onError && !\is_callable($onError)) {
            throw self::invalid('onError', 'onError must be callable.');
        }
        $clock = $options['clock'] ?? new SystemClock();
        if (!$clock instanceof Clock) {
            throw self::invalid('clock', 'clock must implement Clikgate\Http\Clock.');
        }
        $random = $options['random'] ?? static fn(): float => mt_rand() / (mt_getrandmax() + 1);
        if (!\is_callable($random)) {
            throw self::invalid('random', 'random must be callable.');
        }
        $proxy = $options['proxy'] ?? null;
        if (null !== $proxy && false !== $proxy && (!\is_string($proxy) || !\in_array(parse_url($proxy, \PHP_URL_SCHEME), ['http', 'https'], true))) {
            throw self::invalid('proxy', 'proxy must be an http:// or https:// URL, or false.');
        }
        $transport = self::transport($options['httpClient'] ?? null, $proxy);

        $requester = new Requester($apiKey, $baseUrl, $timeout, $maxRetries, UserAgent::build(), $transport, $clock, $random);
        $this->core = new Core($requester, $logger, $privateMode, $timeout, $onError);
        $this->sendMode = $sendMode;
        $this->queue = new GoalQueue($this->core, $batchSize, $maxQueueSize);
        $this->shutdownHooks = (bool) ($options['shutdownHooks'] ?? true);
        $this->goals = new Goals($this->core);
        $this->conversions = new Conversions($this->core);
        $this->payments = new Payments($this->core);
        $this->links = new Links($this->core);
        $this->clicks = new Clicks($this->core);
        $this->knownCustomers = new KnownCustomers($this->core);
        $this->referrals = new Referrals($this->core);
        $this->referralCodes = new ReferralCodes($this->core);
        $this->creatorProgramme = new CreatorProgramme($this->core);
        $this->privacy = new Privacy($this->core);
        $this->people = new People($this->core);
        $this->installs = new Installs($this->core);
        $this->codes = new Codes($this->core);
        $this->customers = new Customers($this->core);
        $this->segments = new Segments($this->core);
        $this->questionAnswers = new QuestionAnswers($this->core);
        $this->flows = new Flows($this->core);
        $this->websiteMessages = new WebsiteMessages($this->core);
        $this->discountCodeLists = new DiscountCodeLists($this->core);
        $this->customerImports = new CustomerImports($this->core);
        $this->installations = new Installations($this->core);
        $this->carts = new Carts($this->core);
        $this->push = new Push($this->core);
        $core = $this->core;
        $this->clickIds = new ClickIds(static function () use ($clickIdParam, $core): string {
            $fromConfig = $core->peekConfig()['click_id_param'] ?? null;

            return $clickIdParam ?? (\is_string($fromConfig) ? $fromConfig : 'cgid');
        });
        $this->api = new ApiClient($requester);
        $identitySecret = $options['identitySecret'] ?? null;
        if (null !== $identitySecret && (!\is_string($identitySecret) || '' === $identitySecret)) {
            throw self::invalid('identitySecret', 'identitySecret must be a non-empty string.');
        }
        $rawSecrets = $options['identitySecrets'] ?? null;
        $identitySecrets = null;
        if (null !== $rawSecrets) {
            if (!\is_array($rawSecrets)) {
                throw self::invalid('identitySecrets', 'identitySecrets must be an array of app IDs to identity secrets.');
            }
            $identitySecrets = [];
            foreach ($rawSecrets as $k => $v) {
                if (!\is_string($k) || !\is_string($v) || '' === $v) {
                    throw self::invalid('identitySecrets', 'identitySecrets must be an array of app IDs to identity secrets.');
                }
                $identitySecrets[$k] = $v;
            }
        }
        // Kept out of the object: no dump, export or serialisation of the client reaches an identity secret
        Hidden::set($this, 'identitySecret', $identitySecret);
        Hidden::set($this, 'identitySecrets', $identitySecrets);
        $signing = $options['signing'] ?? [];
        if (!\is_array($signing)) {
            throw self::invalid('signing', 'signing must be an array of signing options.');
        }
        /** @var array<string, mixed> $signing */
        $this->signing = new MessageSigning($signing, $apiKey, $baseUrl, $transport, $logger, $clock, fn(): ?array => $this->core->config());
        $messages = $options['messages'] ?? [];
        if (!\is_array($messages)) {
            throw self::invalid('messages', 'messages must be an array of options.');
        }
        $signer = $this->signing->signer();
        // With message signing on, its text rules look at what is to be sent (not in automatic mode, which has no rules)
        $rules = null === $signer || 'automatic' === $signer->rules->mode ? null : $signer->rules;
        $this->messages = new Messages($messages, $this->core, 'live' === $this->mode, static fn(): ?Rules => $rules);
    }

    /**
     * Record a goal. **Never throws**: failures go to `logger` and `onError`.
     *
     * In `sync` mode (the default) it sends one request and waits; `after_response` sends after the response
     * has gone to the visitor; `background` batches. See {@see Goals} for the options.
     *
     * ```php
     * $clikgate->goal('account_opened', ['clickId' => $application->click_id, 'reference' => 'APP-55231', 'value' => '2000000', 'currency' => 'NGN']);
     * ```
     *
     * @param array<string, mixed> $options
     */
    public function goal(string $key, array $options): void
    {
        $shown = fn(): array => ['goal' => $key, 'reference' => $this->core->shownReference($options['reference'] ?? null)];
        try {
            if ($this->closed) {
                $this->core->report(ErrorMapper::local('client_closed', 'This Clikgate client is closed.'), new ErrorContext('goal', [$shown()], true));

                return;
            }
            $wire = Goals::wire($key, $options);
            if ('sync' === $this->sendMode) {
                Goals::checkBeforeSend($this->core, $this->core->guardState(), $wire);
                $this->goals->sendWire($wire);

                return;
            }
            $this->registerShutdown();
            $this->queue->enqueue($wire, 'background' === $this->sendMode);
        } catch (\Throwable $e) {
            try {
                $this->core->report(ErrorMapper::wrap($e), new ErrorContext('goal', [$shown()], true));
            } catch (\Throwable) {
            }
        }
    }

    /**
     * Create an identity token for the signed-in user (path A of https://clikgate.com/docs/identify-users).
     * Return it in your sign-in and "current user" responses; the app passes it to the mobile SDK's `identifyUser()`.
     * Uses the `identitySecret` / `identitySecrets` options, else `CLIKGATE_IDENTITY_SECRET` / `CLIKGATE_IDENTITY_SECRETS`.
     * No network call. See {@see IdentityToken::create()}.
     *
     * ```php
     * return ['user' => $user, 'clikgateIdentityToken' => $clikgate->createIdentityToken((string) $user->id)];
     * $clikgate->createIdentityToken((string) $user->id, ['appId' => 'app_…']);   // several apps
     * ```
     *
     * @param array{appId?: ?string, issuedAt?: ?int, customerSince?: \DateTimeInterface|int|null} $options
     */
    public function createIdentityToken(string $customerId, array $options = []): string
    {
        return IdentityToken::createWith(
            $customerId,
            ['appId' => $options['appId'] ?? null, 'issuedAt' => $options['issuedAt'] ?? null, 'customerSince' => $options['customerSince'] ?? null],
            self::hiddenSecret(Hidden::get($this, 'identitySecret')),
            self::hiddenSecrets(Hidden::get($this, 'identitySecrets')),
        );
    }

    private static function hiddenSecret(mixed $value): ?string
    {
        return \is_string($value) ? $value : null;
    }

    /** @return array<string, string>|null */
    private static function hiddenSecrets(mixed $value): ?array
    {
        if (!\is_array($value)) {
            return null;
        }
        $out = [];
        foreach ($value as $appId => $secret) {
            if (\is_string($secret)) {
                $out[(string) $appId] = $secret;
            }
        }

        return $out;
    }

    /** What a dump shows: the mode, never the API key or an identity secret. @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['mode' => $this->mode];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }

    /**
     * Tell Clikgate who a person is (`POST /v1/people/identify`): a click (`clickId`), an app installation
     * (`installation`, or `installationId` with an optional `appId`) or your `customerId`, at least one. With a click or installation, `customerId` links it to
     * that customer. `label` is what your team sees instead of the click ID (1-80 characters, `''` clears it; Growth
     * and up). Always verified (your server), so it also satisfies a referral program's `require_identity_token`.
     * In private mode `customerId` is refused locally and `label` needs "Allow labels in private mode".
     * `customerSince` (`'YYYY-MM-DD'`, an ISO 8601 date-time, a `DateTimeInterface` or Unix seconds; needs
     * `customerId`) is when they became your customer, so existing customers are never counted as referrals or new
     * customers; Clikgate keeps the earliest date unless `customerSinceReplace` is true. Refused in private mode.
     *
     * Path B of https://clikgate.com/docs/identify-users (no identity secret or token): the app sends the
     * `Clikgate-Installation` header (from the mobile SDK) to your server. After your own sign-in check succeeds, and
     * at every signed-in app open, pass the header (or the parsed `Installation` from `Installation::fromRequest()`,
     * the PSR-15 `clikgate.installation` attribute or Laravel's `$request->clikgateInstallation()`) as `installation`
     * with your signed-in user's ID as `customerId` (never a customer ID read from the request). A missing or invalid header is ignored: skip the call.
     * `installationId` given explicitly wins over the header. `appId` is optional: Clikgate finds the app; if the
     * installation ID is in several of your apps, the API answers `409 installation_in_several_apps` (a
     * `ConflictException`, param `app_id`): send `appId` too. Clikgate accepts installations active in the last 7 days.
     *
     * ```php
     * $clikgate->identifyUser(['clickId' => $order->clickId, 'customerId' => 'user_42', 'label' => 'Ada (VIP)']);
     * // after your sign-in check: the header from the app, your user's ID
     * $clikgate->identifyUser(['installation' => $request->getHeaderLine('Clikgate-Installation'), 'customerId' => (string) $user->id]);
     * // or the parsed installation (Laravel)
     * $clikgate->identifyUser(['installation' => $request->clikgateInstallation(), 'customerId' => (string) $user->id]);
     * ```
     *
     * @param array{clickId?: ?string, installation?: string|Installation|null, appId?: ?string, installationId?: ?string, customerId?: ?string, label?: ?string, customerSince?: string|\DateTimeInterface|int|null, customerSinceReplace?: ?bool} $params
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed> `{object: "person_identified", person_id, label_ignored, customer_since_ignored, customer_id_warning}`
     */
    public function identifyUser(array $params, array $requestOptions = []): array
    {
        $appId = $params['appId'] ?? null;
        $installationId = $params['installationId'] ?? null;
        if (null === $installationId && null !== ($params['installation'] ?? null)) {
            // The raw Clikgate-Installation header or an Installation: ignored (never sent) when missing or invalid
            $fromHeader = Installation::from($params['installation']);
            if (null !== $fromHeader) {
                $appId ??= $fromHeader->appId;
                $installationId = $fromHeader->installationId;
            }
        }
        if (null !== $appId && null === $installationId) {
            throw ErrorMapper::local('invalid_request', 'Send installationId with appId.', 'installation_id');
        }
        if (null === ($params['clickId'] ?? null) && null === $installationId && null === ($params['customerId'] ?? null)) {
            throw ErrorMapper::local('invalid_request', 'Send clickId, an installation (installation or installationId), or customerId.', 'click_id');
        }
        $body = array_filter([
            'click_id' => $params['clickId'] ?? null,
            'app_id' => $appId,
            'installation_id' => $installationId,
            'customer_id' => $params['customerId'] ?? null,
            'label' => $params['label'] ?? null,
        ], static fn(mixed $v): bool => null !== $v);
        $since = $params['customerSince'] ?? null;
        if (null !== $since) {
            if (null === ($params['customerId'] ?? null)) {
                throw ErrorMapper::local('invalid_request', 'customerSince needs customerId.', 'customer_since');
            }
            $body['customer_since'] = self::sinceWire($since);
        }
        if (true === ($params['customerSinceReplace'] ?? null)) {
            $body['customer_since_replace'] = true;
        }
        if ($this->core->guardState()[0]) {
            Guard::check('identify', $body);
        }
        [, $data] = $this->core->requester->request((new ApiRequest('POST', '/v1/people/identify'))->withBody($body)->withOptions($requestOptions));

        return Links::arr($data);
    }

    private static function sinceWire(mixed $value): string
    {
        if (\is_string($value) && 1 === preg_match('/^\d{4}-\d{2}-\d{2}(T.+)?$/D', $value)) {
            return $value;
        }
        if ($value instanceof \DateTimeInterface) {
            return \DateTimeImmutable::createFromInterface($value)->setTimezone(new \DateTimeZone('UTC'))->format('Y-m-d\\TH:i:s\\Z');
        }
        if (\is_int($value)) {
            return gmdate('Y-m-d\\TH:i:s\\Z', $value);
        }

        throw ErrorMapper::local('invalid_argument', "customerSince must be 'YYYY-MM-DD', an ISO 8601 date-time, a DateTimeInterface or Unix seconds.", 'customer_since');
    }

    /**
     * The organisation's server SDK config (private mode, click-ID parameter, goals), cached for 10 minutes.
     * Null when it can't be loaded.
     *
     * ```php
     * $config = $clikgate->config();
     * if ($config['private_mode'] ?? false) { echo 'private mode is on'; }
     * ```
     *
     * @return array<string, mixed>|null
     */
    public function config(): ?array
    {
        return $this->core->config();
    }

    /**
     * Send everything queued now. Returns true when done within `$timeout` seconds. Never throws.
     *
     * ```php
     * $clikgate->flush();   // e.g. at the end of a queue worker job
     * ```
     */
    public function flush(float $timeout = 10.0): bool
    {
        try {
            return $this->queue->drain($timeout);
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * Flush, then refuse later `goal()` calls (`client_closed` to `onError`).
     *
     * ```php
     * $clikgate->close();
     * ```
     */
    public function close(float $timeout = 10.0): bool
    {
        $this->closed = true;

        return $this->flush($timeout);
    }

    /** @internal Shutdown flush (SPEC 9.4); `after_response` first lets the visitor go. */
    public function onShutdown(): void
    {
        if (0 === $this->queue->size()) {
            return;
        }
        if ('after_response' === $this->sendMode && \function_exists('fastcgi_finish_request')) {
            fastcgi_finish_request();
        }
        $this->flush(5.0);
    }

    private function registerShutdown(): void
    {
        if ($this->shutdownRegistered || !$this->shutdownHooks) {
            return;
        }
        $this->shutdownRegistered = true;
        $self = \WeakReference::create($this);
        register_shutdown_function(static function () use ($self): void {
            $self->get()?->onShutdown();
        });
    }

    public function __destruct()
    {
        if (!$this->closed && $this->shutdownHooks && $this->queue->size() > 0) {
            $this->onShutdown();
        }
    }

    private static function transport(mixed $httpClient, string|false|null $proxy): Transport
    {
        if (null !== $httpClient) {
            if (!$httpClient instanceof ClientInterface) {
                throw self::invalid('httpClient', 'httpClient must be a PSR-18 Psr\Http\Client\ClientInterface.');
            }

            return new Psr18Transport($httpClient, Psr17FactoryDiscovery::findRequestFactory(), Psr17FactoryDiscovery::findStreamFactory());
        }
        if (\extension_loaded('curl')) {
            return new CurlTransport($proxy);
        }
        try {
            return new Psr18Transport(Psr18ClientDiscovery::find(), Psr17FactoryDiscovery::findRequestFactory(), Psr17FactoryDiscovery::findStreamFactory());
        } catch (\Throwable) {
            throw self::invalid('httpClient', 'No HTTP client: enable ext-curl, or install a PSR-18 client (e.g. composer require guzzlehttp/guzzle).');
        }
    }

    /**
     * @param array<string, mixed> $options
     */
    private static function number(array $options, string $name, int|float $default, int|float $min, int|float $max, bool $integer): int|float
    {
        if (!\array_key_exists($name, $options)) {
            return $default;
        }
        $v = $options[$name];
        $ok = $integer ? \is_int($v) : (\is_int($v) || \is_float($v));
        if (!$ok || $v < $min || $v > $max) {
            throw self::invalid($name, \sprintf('%s must be a number from %s to %s.', $name, $min, $max));
        }

        return $integer ? (int) $v : (float) $v;
    }

    private static function invalid(string $param, string $message): ConfigurationException
    {
        return new ConfigurationException($message, 'invalid_option', param: $param);
    }

    private static function keyType(string $k): string
    {
        return match (true) {
            str_starts_with($k, 'cg_sdk_') => 'a mobile SDK key (cg_sdk_…)',
            str_starts_with($k, 'cg_site_') => 'a web script site key (cg_site_…)',
            str_starts_with($k, 'cg_cli_') => 'a setup command token (cg_cli_…)',
            default => 'not a Clikgate server API key',
        };
    }

    /** @internal for the add-ons */
    public function core(): Core
    {
        return $this->core;
    }

    /** @internal */
    public static function canonicalName(ClikgateException $e): string
    {
        return Core::canonical($e);
    }
}
