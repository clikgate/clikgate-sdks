<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ConfigurationException;
use Clikgate\Http\Clock;
use Clikgate\Http\Transport;
use Clikgate\Signing\ApprovalPage;
use Clikgate\Signing\Hidden;
use Clikgate\Signing\HttpApi;
use Clikgate\Signing\RouteHandler;
use Clikgate\Signing\Signer;
use Clikgate\Signing\SigningConfigurationException;
use Clikgate\Signing\TransportHttp;
use Clikgate\Signing\Worker;
use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Log\LoggerInterface;

/**
 * Message signing: your own server signs every in-app message before it can be published, and your app shows
 * only messages your server signed. `$clikgate->signing`.
 *
 * Signing turns on by itself when keys are set (`CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`,
 * `CLIKGATE_SIGNING_TEST_KEY`, or the `signing` option) and stays off without them. Clikgate's signing requests
 * reach it one of two ways:
 *
 * - **the outgoing connection**: `vendor/bin/clikgate-signer` (or `php artisan clikgate:signer`) runs as a worker
 *   process, asks Clikgate for requests with your server API key and answers them. Nothing is opened for Clikgate
 *   to call in;
 * - **the signing route**, for serverless backends: `$clikgate->signing->handler()` (PSR-15), with the request key
 *   from the dashboard. Mounting it never fails: while signing is off it answers `503 signing_off`.
 *
 * ```php
 * $clikgate = new \Clikgate\Clikgate(['signing' => ['rules' => __DIR__ . '/clikgate-signing.yaml']]);
 * $app->post('/clikgate/sign', $clikgate->signing->handler());   // the signing route (Slim, Mezzio, …)
 * $notice = $clikgate->signing->revoke('live');                  // the main key is lost or exposed
 * ```
 */
final class MessageSigning
{
    /** The options of `['signing' => […]]`. */
    public const OPTIONS = ['key', 'backupKey', 'testKey', 'rules', 'enabled', 'approve', 'onDecision', 'requestKey', 'allowedIps', 'trustedProxies', 'vault', 'env'];

    /** Whether this process has logged the start-up line: once per process, when it first takes requests. */
    private static bool $announced = false;
    private readonly ?Signer $signer;
    private ?HttpApi $api = null;

    /**
     * @param array<string, mixed> $options
     *
     * @throws ConfigurationException
     *
     * @internal made by {@see Clikgate}
     */
    public function __construct(
        #[\SensitiveParameter]
        array $options,
        #[\SensitiveParameter]
        string $apiKey,
        private readonly string $baseUrl,
        private readonly Transport $transport,
        private readonly LoggerInterface $logger,
        private readonly Clock $clock,
        #[\SensitiveParameter]
        ?\Closure $config = null,
    ) {
        Hidden::set($this, 'apiKey', $apiKey);
        // Reads the organisation's server SDK config through the client, which holds the API key: kept outside the
        // object's properties
        Hidden::set($this, 'config', $config);
        foreach (array_keys($options) as $name) {
            if (!\in_array($name, self::OPTIONS, true)) {
                throw new ConfigurationException(\sprintf('Unknown signing option "%s". See https://clikgate.com/docs/sdks/php#message-signing.', $name), 'invalid_option', param: 'signing');
            }
        }
        foreach (['approve', 'onDecision', 'vault'] as $name) {
            if (isset($options[$name]) && !\is_callable($options[$name])) {
                throw new ConfigurationException("signing.{$name} must be callable.", 'invalid_option', param: 'signing');
            }
        }
        try {
            $this->signer = Signer::create($options + [
                'logger' => $logger,
                'now' => static fn(): int => $clock->nowMs(),
                'http' => new TransportHttp($transport),
                'sdk' => 'clikgate-php/' . Version::VERSION,
            ]);
        } catch (SigningConfigurationException $e) {
            throw new ConfigurationException($e->getMessage(), $e->errorCode, param: 'signing');
        }
    }

    /** True when keys are loaded: this server can sign. */
    public function enabled(): bool
    {
        return null !== $this->signer;
    }

    /**
     * What is loaded: keys (by key ID, never the key), where they came from, the mode and the rules. Null when
     * signing is off.
     *
     * @return array{keys: list<array{key_id: string, role: string, algorithm: string, source: string, revoked: bool}>, keys_from: string, mode: string, rules: string, rules_digest: string, tables: string}|null
     */
    public function status(): ?array
    {
        return $this->signer?->status();
    }

    /** The signer itself (the core), or null when signing is off. */
    public function signer(): ?Signer
    {
        return $this->signer;
    }

    private function required(): Signer
    {
        return $this->signer ?? throw new ConfigurationException('Message signing is off: set CLIKGATE_SIGNING_KEY (and CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY), or pass the keys in the signing option.', 'signing_no_keys', param: 'signing');
    }

    /** The calls to Clikgate's signing API, with this client's API key and HTTP transport. */
    public function api(): HttpApi
    {
        return $this->api ??= new HttpApi(Hidden::string($this, 'apiKey'), $this->baseUrl, new TransportHttp($this->transport), UserAgent::build());
    }

    /**
     * Logs the start-up line, once per process, when the process first starts taking requests: when it starts to
     * poll, or, in a process that doesn't poll (PHP-FPM), when the route's handler is first made. Never while
     * signing is off.
     */
    public function announce(string $transport): void
    {
        if (null === $this->signer) {
            return;
        }
        if (!self::$announced) {
            self::$announced = true;
            $this->signer->announce($transport);
        }
    }

    /**
     * Tests only: lets the next signer of this process log the start-up line again.
     *
     * @internal
     */
    public static function resetStartupLine(): void
    {
        self::$announced = false;
    }

    /**
     * The signing route as a PSR-15 request handler, for serverless backends: Clikgate posts each signing request
     * to it with your request key's signature (`CLIKGATE_SIGNING_REQUEST_KEY`). Needs `psr/http-server-handler`.
     * It never fails because signing is off: the route then answers `503 signing_off`.
     *
     * ```php
     * $app->post('/clikgate/sign', $clikgate->signing->handler());
     * ```
     */
    public function handler(?ResponseFactoryInterface $responseFactory = null): Psr15\SigningHandler
    {
        return new Psr15\SigningHandler($this->route(), $responseFactory);
    }

    /**
     * The framework-neutral signing route: `handle($method, $headers, $body, $remoteAddress)`. While signing is off
     * it answers every POST `503 signing_off`.
     */
    public function route(): RouteHandler
    {
        if (null !== $this->signer && $this->signer->hasRequestKey()) {
            $this->announce('signing route');
        }

        return new RouteHandler($this->signer);
    }

    /**
     * The review page for approval links (`approval.links` in the settings), as a PSR-15 request handler at the
     * address in `approval.links.base_url`.
     */
    /**
     * Serve it behind your own sign-in: `$approver` gives the signed-in person's name for a request, and the
     * decision carries it.
     *
     * @param (callable(\Psr\Http\Message\ServerRequestInterface): ?string)|null $approver
     */
    public function approvalsHandler(?ResponseFactoryInterface $responseFactory = null, ?callable $approver = null): Psr15\ApprovalPageHandler
    {
        return new Psr15\ApprovalPageHandler($this->approvalPage(), $responseFactory, $approver);
    }

    /** The framework-neutral review page: `handle($method, $pathAndQuery, $formBody, $approver)`. */
    public function approvalPage(): ApprovalPage
    {
        return new ApprovalPage($this->required(), $this->api(), new TransportHttp($this->transport));
    }

    /**
     * The outgoing connection's worker. `vendor/bin/clikgate-signer` and `php artisan clikgate:signer` run it;
     * call {@see Worker::run()} to loop, or {@see Worker::pollOnce()} from your own scheduler.
     *
     * @param int $waitSeconds how long one poll may wait for a request (0 to 25)
     */
    public function worker(int $waitSeconds = 0): Worker
    {
        $this->announce($this->required()->hasRequestKey() ? 'outgoing connection and signing route' : 'outgoing connection');

        return new Worker($this->required(), $this->api(), $waitSeconds, 4, $this->logger, 'clikgate-php/' . Version::VERSION, $this->clock);
    }

    /**
     * Revokes the main key when it is lost or exposed: makes a revocation notice signed with the backup key (which
     * must be loaded), switches this process to the backup key, and sends the notice to Clikgate, which delivers
     * it to every app. It can't be undone. Put the backup key in `CLIKGATE_SIGNING_KEY` on your other signing
     * servers. Returns the notice; when it couldn't be sent, send it again with {@see submitRevocation()}.
     *
     * The organisation in the notice is the first of: `$organization`, `organization` of the signing settings, the
     * organisation of this client's API key as Clikgate reports it (`GET /v1/server-sdk/config`).
     *
     * @return array{signed: string, signatures: list<array{kid: string, sig: string}>, revoked_kid: string, sent: bool}
     */
    public function revoke(string $which = 'live', ?string $organization = null): array
    {
        $signer = $this->required();
        $fetch = Hidden::get($this, 'config');
        if (null === $organization && null === $signer->rules->organization && $fetch instanceof \Closure) {
            $config = $fetch();
            $reported = \is_array($config) ? ($config['organization_id'] ?? null) : null;
            $organization = \is_string($reported) && '' !== $reported ? $reported : null;
        }
        try {
            $notice = $signer->revoke($which, $organization);
        } catch (SigningConfigurationException $e) {
            throw new ConfigurationException($e->getMessage(), $e->errorCode, param: 'signing');
        }
        $sent = true;
        try {
            $this->submitRevocation($notice);
        } catch (\Throwable) {
            $sent = false;
            $this->logger->error('Clikgate signing: the revocation notice could not be sent to Clikgate. Send it again with $clikgate->signing->submitRevocation($notice)', ['clikgate_code' => 'signing_revocation_not_sent']);
        }

        return $notice + ['sent' => $sent];
    }

    /**
     * Sends a revocation notice to Clikgate.
     *
     * @param array{signed: string, signatures: list<array{kid: string, sig: string}>} $notice
     */
    public function submitRevocation(array $notice): void
    {
        $this->api()->submitRevocation(['signed' => $notice['signed'], 'signatures' => $notice['signatures']]);
    }

    /** What a dump shows: the status (key IDs, never a key). @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['status' => $this->status()];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
