<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Http\Controllers;

use Clikgate\Clikgate as Client;
use Clikgate\Signing\Request as SigningRequest;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * The signing route, registered with `Route::clikgateSigning('/clikgate/sign')`: for backends that can't run the
 * `php artisan clikgate:signer` worker (serverless). Clikgate posts each signing request with the request key's
 * signature (`CLIKGATE_SIGNING_REQUEST_KEY`); anything else is refused. The caller's address is the connection's;
 * with proxies of your own in front, set `clikgate.signing.trusted_proxies`.
 *
 * The macro excludes Laravel's CSRF middleware for this route only: the request key's signature is what proves
 * the request comes from Clikgate.
 */
final class SignRequest
{
    public function __construct(private readonly Client $client) {}

    public function __invoke(Request $request): Response
    {
        $stream = $request->getContent(true);
        $read = \is_resource($stream) ? stream_get_contents($stream, SigningRequest::MAX_BYTES + 1) : false;
        $remote = $request->server('REMOTE_ADDR');
        $out = $this->client->signing->route()->handle($request->getMethod(), $request->headers->all(), \is_string($read) ? $read : '', \is_string($remote) ? $remote : null);

        return new Response($out->body, $out->status, $out->headers);
    }
}
