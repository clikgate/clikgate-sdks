<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Http\Middleware;

use Clikgate\ClickIds;
use Clikgate\Clikgate as Client;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The `clikgate` middleware: makes `$request->clikgateClickId()` available, and keeps a click ID that arrives
 * in the query string in the first-party `_cg_<param>` cookie (last click wins, like the web script).
 *
 * Consent (SPEC 13.2): the cookie is read and written only when the visitor allowed attribution or doesn't need to.
 * Tell the middleware with `Clikgate::consentUsing(fn (Request $request): bool => …)` (e.g. from your consent banner's
 * cookie) or `cookie.consent` in `config/clikgate.php` (true, false, or an invokable class given the request).
 * Without either, the cookie is used when the web script marked it (`_cg_ok=1`) or when the visitor's country is
 * unknown or outside the EEA, the UK and Switzerland. A click ID in the query string or the `Clikgate-Click-Id` header
 * is still available either way.
 *
 * ```php
 * Route::middleware('clikgate')->group(function () { … });            // or in bootstrap/app.php:
 * ->withMiddleware(fn (Middleware $m) => $m->web(append: ['clikgate']))
 * ```
 */
final class CaptureClickId
{
    public const ATTRIBUTE = 'clikgate.click_id';

    /** @var (\Closure(Request): bool)|null */
    private static ?\Closure $consent = null;

    public function __construct(private readonly Application $app) {}

    /**
     * Decide consent for the click-ID cookie per request (SPEC 13.2); null goes back to `cookie.consent` in the config.
     *
     * @param (callable(Request): bool)|null $callback
     */
    public static function consentUsing(?callable $callback): void
    {
        self::$consent = null === $callback ? null : \Closure::fromCallable($callback);
    }

    /**
     * This request's consent for the click-ID cookie: the `consentUsing()` callback, else `cookie.consent` in the config
     * (a bool, or an invokable class name or callable given the request), else null (the edge rule).
     *
     * @internal
     */
    public static function consentFor(Request $request, Application $app): ?bool
    {
        if (null !== self::$consent) {
            return (bool) (self::$consent)($request);
        }
        $repository = $app->make('config');
        $value = $repository instanceof \Illuminate\Contracts\Config\Repository ? $repository->get('clikgate.cookie.consent') : null;
        if (\is_string($value) && '' !== $value && class_exists($value)) {
            $value = $app->make($value);
        }
        if (\is_callable($value)) {
            return (bool) $value($request);
        }

        return \is_bool($value) ? $value : null;
    }

    public function handle(Request $request, \Closure $next): mixed
    {
        try {
            /** @var Client $client */
            $client = $this->app->make(Client::class);
            $helpers = $client->clickIds;
        } catch (\Throwable) {
            $helpers = new ClickIds(); // no API key yet: still capture with the default parameter (cgid)
        }
        $consent = self::consentFor($request, $this->app);
        $clickId = $helpers->fromRequest($request, ['consent' => $consent]);
        $request->attributes->set(self::ATTRIBUTE, $clickId);
        $response = $next($request);
        $repository = $this->app->make('config');
        /** @var array{persist?: bool, days?: int, domain?: ?string} $cookie */
        $cookie = $repository instanceof \Illuminate\Contracts\Config\Repository ? (array) $repository->get('clikgate.cookie', []) : [];
        if (null !== $clickId && ($cookie['persist'] ?? true) && $response instanceof Response && $helpers->fromQuery($request) === $clickId && $helpers->cookieAllowed($request, $consent)) {
            $options = ['days' => $cookie['days'] ?? 30, 'request' => $request];
            if (true === $consent) {
                $options['consent'] = true;
            }
            if (isset($cookie['domain']) && '' !== $cookie['domain']) {
                $options['domain'] = $cookie['domain'];
            }
            $helpers->persist($response, $clickId, $options);
        }

        return $response;
    }
}
