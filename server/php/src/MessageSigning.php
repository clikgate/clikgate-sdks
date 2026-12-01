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
 *   from the dashboard.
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

    /** @var array<string, true> start-up lines already logged by this process */
    private static array $announced = [];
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
    ) {
        Hidden::set($this, 'apiKey', $apiKey);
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
     * @return array{keys: list<array{key_id: string, role: string, algorithm: string, source: string, revoked: bool}>, keys_from: string, mode: string, rules: string, rules_digest: string}|null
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

    /** Logs the start-up line once per process for each way in. */
    public function announce(string $transport): void
    {
        $signer = $this->required();
        $line = $signer->startupLine($transport);
        if (!isset(self::$announced[$line])) {
            self::$announced[$line] = true;
            $signer->announce($transport);
        }
    }

    /**
     * The signing route as a PSR-15 request handler, for serverless backends: Clikgate posts each signing request
     * to it with your request key's signature (`CLIKGATE_SIGNING_REQUEST_KEY`). Needs `psr/http-server-handler`.
     *
     * ```php
     * $app->post('/clikgate/sign', $clikgate->signing->handler());
     * ```
     */
    public function handler(?ResponseFactoryInterface $responseFactory = null): Psr15\SigningHandler
    {
        return new Psr15\SigningHandler($this->route(), $responseFactory);
    }

    /** The framework-neutral signing route: `handle($method, $headers, $body, $remoteAddress)`. */
    public function route(): RouteHandler
    {
        $this->announce('signing route');

        return new RouteHandler($this->required());
    }

    /**
     * The review page for approval links (`approval.links` in the settings), as a PSR-15 request handler at the
     * address in `approval.links.base_url`.
     */
    public function approvalsHandler(?ResponseFactoryInterface $responseFactory = null): Psr15\ApprovalPageHandler
    {
        return new Psr15\ApprovalPageHandler($this->approvalPage(), $responseFactory);
    }

    /** The framework-neutral review page: `handle($method, $pathAndQuery, $formBody)`. */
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
        $this->announce('outgoing connection');

        return new Worker($this->required(), $this->api(), $waitSeconds, 4, $this->logger, 'clikgate-php/' . Version::VERSION, $this->clock);
    }

    /**
     * Revokes the main key when it is lost or exposed: makes a revocation notice signed with the backup key (which
     * must be loaded), switches this process to the backup key, and sends the notice to Clikgate, which delivers
     * it to every app. It can't be undone. Put the backup key in `CLIKGATE_SIGNING_KEY` on your other signing
     * servers. Returns the notice; when it couldn't be sent, send it again with {@see submitRevocation()}.
     *
     * @return array{signed: string, signatures: list<array{kid: string, sig: string}>, revoked_kid: string, sent: bool}
     */
    public function revoke(string $which = 'live', ?string $organization = null): array
    {
        try {
            $notice = $this->required()->revoke($which, $organization);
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
