<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Http\Controllers;

use Clikgate\Clikgate as Client;
use Clikgate\Laravel\Messages\Functions;
use Clikgate\Messages\MessagesRoute;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * The webhook route for messages, registered with `Route::clikgateMessages('/clikgate/messages')`: for backends that
 * can't run the `php artisan clikgate:messages` worker (serverless). Clikgate posts the event `send_request.created`,
 * signed with the webhook endpoint's secret (`CLIKGATE_WEBHOOK_SECRET`); anything else is refused.
 *
 * The macro excludes Laravel's CSRF middleware for this route only: the webhook signature is what proves the request
 * comes from Clikgate. Without a secret the route answers `503 secret_not_set`.
 */
final class SendMessage
{
    public function __construct(private readonly Client $client, private readonly Functions $functions) {}

    public function __invoke(Request $request): Response
    {
        $route = $this->client->messages->route($this->functions->webhookSecrets());
        // Everything that can be said without the body is said before a byte of it is read
        $out = $route->beforeBody($request->getMethod(), $request->headers->all());
        if (null === $out) {
            $stream = $request->getContent(true);
            $read = \is_resource($stream) ? stream_get_contents($stream, MessagesRoute::MAX_BYTES + 1) : false;
            $out = $route->handle($request->getMethod(), $request->headers->all(), \is_string($read) ? $read : '');
        }

        return new Response($out->body, $out->status, $out->headers);
    }
}
