<?php

declare(strict_types=1);

namespace Clikgate\Laravel;

use Clikgate\ClickIds;
use Clikgate\Clikgate as Client;
use Clikgate\Installation;
use Clikgate\Laravel\Console\RevokeSigningKey;
use Clikgate\Laravel\Console\RunMessages;
use Clikgate\Laravel\Console\RunSigner;
use Clikgate\Laravel\Events\SigningDecided;
use Clikgate\Laravel\Http\Controllers\KeepClickId;
use Clikgate\Laravel\Http\Controllers\ReviewSigningRequest;
use Clikgate\Laravel\Http\Controllers\SendMessage;
use Clikgate\Laravel\Http\Controllers\SignRequest;
use Clikgate\Laravel\Http\Middleware\CaptureClickId;
use Clikgate\Laravel\Messages\Functions;
use Clikgate\Signing\ApprovalRequest;
use Clikgate\Signing\Signer;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Cookie\Middleware\EncryptCookies;
use Illuminate\Http\Request;
use Illuminate\Routing\Router;
use Illuminate\Support\ServiceProvider;

/**
 * Auto-discovered. Registers the client (a singleton), the `clikgate` middleware alias, the `Clikgate` facade
 * the `$request->clikgateClickId()` and `$request->clikgateInstallation()` macros and the `Route::clikgateKeep('/cg/keep')` route macro.
 * Message signing: the `Route::clikgateSigning('/clikgate/sign')` and `Route::clikgateSigningApprovals()` route
 * macros and the `clikgate:signer` and `clikgate:signing-revoke` commands.
 * Messages your server sends: the functions of `clikgate.messages`, the `Route::clikgateMessages('/clikgate/messages')`
 * route macro and the `clikgate:messages` command.
 */
final class ClikgateServiceProvider extends ServiceProvider
{
    /** @internal */
    public const CSRF_MIDDLEWARE = [
        'Illuminate\\Foundation\\Http\\Middleware\\ValidateCsrfToken',
        'Illuminate\\Foundation\\Http\\Middleware\\VerifyCsrfToken',
        'App\\Http\\Middleware\\VerifyCsrfToken',
    ];

    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__ . '/../config/clikgate.php', 'clikgate');
        $this->app->singleton(Client::class, fn(Application $app): Client => new Client(self::clientOptions($this->config(), $app->bound('log') ? $app->make('log') : null, $app)));
        // Sets the functions of clikgate.messages; what your own service provider sets afterwards wins
        $this->app->afterResolving(Client::class, static fn(Client $client, Application $app) => $app->make(Functions::class)->register($client));
        $this->app->singleton(ClikgateManager::class, static fn(Application $app): ClikgateManager => new ClikgateManager($app));
        $this->app->alias(ClikgateManager::class, 'clikgate');
    }

    public function boot(): void
    {
        $this->publishes([__DIR__ . '/../config/clikgate.php' => $this->app->configPath('clikgate.php')], 'clikgate-config');
        $router = $this->app->make(Router::class);
        $router->aliasMiddleware('clikgate', CaptureClickId::class);
        // The web script reads the click-ID cookie, so Laravel must not encrypt it
        $param = $this->config()['click_id_param'] ?? null;
        EncryptCookies::except(array_values(array_unique(['_cg_cgid', '_cg_' . (\is_string($param) && '' !== $param ? $param : 'cgid'), ClickIds::MARKER, ClickIds::CONSENT_MARKER])));
        // Route::clikgateKeep('/cg/keep'): the /cg/keep route for the web script's data-server-endpoint (SPEC 13.1).
        // Every method reaches the handler (it answers 405 itself, with Cache-Control); CSRF is skipped for this
        // route only, because the handler checks Sec-Fetch-Site / Origin and accepts nothing but a click ID.
        Router::macro('clikgateKeep', function (string $uri = '/cg/keep'): \Illuminate\Routing\Route {
            /** @var Router $this */
            return $this->any($uri, KeepClickId::class)->withoutMiddleware(ClikgateServiceProvider::CSRF_MIDDLEWARE);
        });
        // Route::clikgateSigning('/clikgate/sign'): the signing route for serverless backends. Every method reaches the
        // handler (it answers 405 itself); CSRF is skipped because the request key's signature proves the sender.
        // It exists whatever the keys: while signing is off it answers 503 signing_off, and booting never fails.
        Router::macro('clikgateSigning', function (string $uri = '/clikgate/sign'): \Illuminate\Routing\Route {
            /** @var Router $this */
            return $this->any($uri, SignRequest::class)->withoutMiddleware(ClikgateServiceProvider::CSRF_MIDDLEWARE);
        });
        // Route::clikgateSigningApprovals('/clikgate/approvals'): the review page of approval links
        Router::macro('clikgateSigningApprovals', function (string $uri = '/clikgate/approvals'): \Illuminate\Routing\Route {
            /** @var Router $this */
            return $this->match(['GET', 'POST'], $uri, ReviewSigningRequest::class)->withoutMiddleware(ClikgateServiceProvider::CSRF_MIDDLEWARE);
        });
        // Route::clikgateMessages('/clikgate/messages'): the webhook route for messages, for serverless backends. Every
        // method reaches the handler (it answers 405 itself); CSRF is skipped because the webhook signature proves the sender.
        Router::macro('clikgateMessages', function (string $uri = '/clikgate/messages'): \Illuminate\Routing\Route {
            /** @var Router $this */
            return $this->any($uri, SendMessage::class)->withoutMiddleware(ClikgateServiceProvider::CSRF_MIDDLEWARE);
        });
        if ($this->app->runningInConsole()) {
            $this->commands([RunSigner::class, RevokeSigningKey::class, RunMessages::class]);
        }
        Request::macro('clikgateClickId', function (): ?string {
            /** @var Request $this */
            $value = $this->attributes->get(CaptureClickId::ATTRIBUTE);
            if (\is_string($value)) {
                return $value;
            }

            return app(Client::class)->clickIds->fromRequest($this, ['consent' => CaptureClickId::consentFor($this, app())]);
        });
        // The app's Clikgate-Installation header (for identifyUser, after your own sign-in check): null when missing or invalid
        Request::macro('clikgateInstallation', function (): ?Installation {
            /** @var Request $this */
            return Installation::fromRequest($this);
        });
    }

    /** @return array<string, mixed> */
    private function config(): array
    {
        $repository = $this->app->make('config');
        $c = $repository instanceof \Illuminate\Contracts\Config\Repository ? $repository->get('clikgate', []) : [];

        /** @var array<string, mixed> */
        return \is_array($c) ? $c : [];
    }

    /**
     * @param array<string, mixed> $c
     *
     * @return array<string, mixed>
     */
    public static function clientOptions(array $c, mixed $logger = null, ?Application $app = null): array
    {
        $privateMode = $c['private_mode'] ?? 'auto';
        if (\is_string($privateMode) && 'auto' !== $privateMode) {
            $privateMode = filter_var($privateMode, \FILTER_VALIDATE_BOOL);
        }
        $options = array_filter([
            'apiKey' => $c['api_key'] ?? null,
            'baseUrl' => $c['base_url'] ?? null,
            'sendMode' => $c['send_mode'] ?? null,
            'privateMode' => $privateMode,
            'timeout' => $c['timeout'] ?? null,
            'maxRetries' => $c['max_retries'] ?? null,
            'proxy' => $c['proxy'] ?? null,
            'clickIdParam' => $c['click_id_param'] ?? null,
            'identitySecret' => \is_string($c['identity_secret'] ?? null) ? $c['identity_secret'] : null,
            'identitySecrets' => self::identitySecrets($c['identity_secrets'] ?? null),
        ], static fn(mixed $v): bool => null !== $v && '' !== $v);
        if ($logger instanceof \Psr\Log\LoggerInterface) {
            $options['logger'] = $logger;
        }
        $options['signing'] = self::signingOptions(\is_array($c['signing'] ?? null) ? $c['signing'] : [], $app);
        $messages = \is_array($c['messages'] ?? null) ? $c['messages'] : [];
        $options['messages'] = array_filter([
            'variableStyle' => $messages['variable_style'] ?? null,
            'valuesTimeout' => $messages['values_timeout'] ?? null,
            'sendTimeout' => $messages['send_timeout'] ?? null,
            'concurrency' => $messages['concurrency'] ?? null,
        ], static fn(mixed $v): bool => null !== $v);

        return $options;
    }

    private const SIGNING_ENV = [
        'key' => 'CLIKGATE_SIGNING_KEY',
        'backup_key' => 'CLIKGATE_SIGNING_BACKUP_KEY',
        'test_key' => 'CLIKGATE_SIGNING_TEST_KEY',
        'request_key' => 'CLIKGATE_SIGNING_REQUEST_KEY',
        'allowed_ips' => 'CLIKGATE_SIGNING_ALLOWED_IPS',
        'trusted_proxies' => 'CLIKGATE_SIGNING_TRUSTED_PROXIES',
    ];

    /**
     * `clikgate.signing` as the client's `signing` option. The config file reads the `CLIKGATE_SIGNING_*`
     * variables (and keeps working under `config:cache`), so its values are handed to the SDK as the environment:
     * keys set there are "keys from the environment". Everything else the key vaults need (cloud credentials)
     * still comes from the real environment.
     *
     * @param array<array-key, mixed> $c
     *
     * @return array<string, mixed>
     */
    public static function signingOptions(array $c, ?Application $app = null): array
    {
        $env = [];
        foreach (Signer::env([]) as $name => $value) {
            if (!str_starts_with($name, 'CLIKGATE_SIGNING_')) {
                $env[$name] = $value;
            }
        }
        foreach (self::SIGNING_ENV as $key => $name) {
            $value = $c[$key] ?? null;
            if (\is_array($value)) {
                $value = implode(',', array_filter($value, '\is_string'));
            }
            if (\is_int($value)) {
                $value = (string) $value;
            }
            if (\is_string($value) && '' !== trim($value)) {
                $env[$name] = $value;
            }
        }
        $options = ['env' => $env];
        $rules = $c['rules'] ?? null;
        if (\is_array($rules) && [] !== $rules) {
            $options['rules'] = $rules;
        } elseif (\is_string($rules) && '' !== $rules) {
            $options['rules'] = $rules;
        }
        $enabled = $c['enabled'] ?? true;
        if (false === filter_var($enabled, \FILTER_VALIDATE_BOOL, \FILTER_NULL_ON_FAILURE)) {
            $options['enabled'] = false;
        }
        if (null !== $app) {
            $approve = $c['approve'] ?? null;
            if (\is_string($approve) && '' !== $approve) {
                $options['approve'] = static function (ApprovalRequest $request) use ($app, $approve): mixed {
                    $handler = $app->make($approve);

                    return \is_callable($handler) ? $handler($request) : 'pending';
                };
            }
            $options['onDecision'] = static function (array $decision) use ($app): void {
                $events = $app->bound('events') ? $app->make('events') : null;
                if ($events instanceof \Illuminate\Contracts\Events\Dispatcher) {
                    $record = [];
                    foreach ($decision as $key => $value) {
                        $record[(string) $key] = $value;
                    }
                    $events->dispatch(new SigningDecided($record));
                }
            };
        }

        return $options;
    }

    /**
     * `clikgate.identity_secrets` as app ID => secret: an array, or the JSON text of `CLIKGATE_IDENTITY_SECRETS`.
     * Null when unset or malformed (then {@see ClikgateManager::createIdentityToken()} reports it; the rest of the
     * client keeps working).
     *
     * @return array<string, string>|null
     */
    public static function identitySecrets(mixed $value): ?array
    {
        if (\is_string($value)) {
            if ('' === trim($value)) {
                return null;
            }
            $value = json_decode($value, true);
        }
        if (!\is_array($value) || [] === $value || array_is_list($value)) {
            return null;
        }
        $out = [];
        foreach ($value as $k => $v) {
            if (!\is_string($k) || !\is_string($v) || '' === $v) {
                return null;
            }
            $out[$k] = $v;
        }

        return $out;
    }
}
