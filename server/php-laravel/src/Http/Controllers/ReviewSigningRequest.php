<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Http\Controllers;

use Clikgate\Clikgate as Client;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * The review page of approval links, registered with `Route::clikgateSigningApprovals('/clikgate/approvals')` at
 * the address in `approval.links.base_url` of your settings file. GET shows the message exactly as it would be
 * signed; the page's own form records the decision. The link's signed token is what authorises the decision, so
 * the macro leaves out Laravel's CSRF middleware for this route; put your own sign-in middleware in front of it
 * if only some people may approve.
 */
final class ReviewSigningRequest
{
    public function __construct(private readonly Client $client) {}

    public function __invoke(Request $request): Response
    {
        if (!$this->client->signing->enabled()) {
            return new Response('Message signing is off on this server.', 404, ['Content-Type' => 'text/plain; charset=utf-8', 'Cache-Control' => 'no-store']);
        }
        $page = $this->client->signing->approvalPage();
        $url = $request->getRequestUri();
        $body = 'POST' === strtoupper($request->getMethod()) ? substr((string) $request->getContent(), 0, 16_384) : '';
        $out = $page->handle($request->getMethod(), $url, $body);

        return new Response($out->body, $out->status, $out->headers);
    }
}
