<?php

declare(strict_types=1);

namespace Clikgate\Psr15;

use Clikgate\Messages\MessagesRoute;
use Http\Discovery\Psr17FactoryDiscovery;
use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;

/**
 * The webhook route for messages as a PSR-15 request handler: `$clikgate->messages->handler()`. Needs
 * `psr/http-server-handler` (brought by `psr/http-server-middleware`).
 *
 * ```php
 * $app->post('/clikgate/messages', $clikgate->messages->handler());
 * ```
 */
final class MessagesHandler implements RequestHandlerInterface
{
    public function __construct(private readonly MessagesRoute $route, private readonly ?ResponseFactoryInterface $responseFactory = null) {}

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        // Everything that can be said without the body is said before a byte of it is read
        $out = $this->route->beforeBody($request->getMethod(), $request->getHeaders());
        if (null === $out) {
            $body = '';
            $stream = $request->getBody();
            if ($stream->isSeekable()) {
                $stream->rewind(); // a middleware may have read it
            }
            // One byte over the limit is enough to refuse the request
            while (!$stream->eof() && \strlen($body) <= MessagesRoute::MAX_BYTES) {
                $chunk = $stream->read(MessagesRoute::MAX_BYTES + 1 - \strlen($body));
                if ('' === $chunk) {
                    break;
                }
                $body .= $chunk;
            }
            $gone = '' === $body && (!\in_array($request->getHeaderLine('Content-Length'), ['', '0'], true) || !\in_array($request->getParsedBody(), [null, []], true));
            $out = $gone ? MessagesRoute::rawBodyRequired() : $this->route->handle($request->getMethod(), $request->getHeaders(), $body);
        }
        $factory = $this->responseFactory ?? Psr17FactoryDiscovery::findResponseFactory();
        $response = $factory->createResponse($out->status);
        foreach ($out->headers as $name => $value) {
            $response = $response->withHeader($name, $value);
        }
        $response->getBody()->write($out->body);

        return $response;
    }
}
