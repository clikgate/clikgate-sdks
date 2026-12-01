<?php

declare(strict_types=1);

namespace Clikgate\Psr15;

use Clikgate\Signing\Request;
use Clikgate\Signing\RouteHandler;
use Http\Discovery\Psr17FactoryDiscovery;
use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;

/**
 * The signing route as a PSR-15 request handler: `$clikgate->signing->handler()`. Needs `psr/http-server-handler`
 * (brought by `psr/http-server-middleware`). The caller's address is `REMOTE_ADDR`; with proxies of your own in
 * front, set `trustedProxies` so the right `X-Forwarded-For` entry is used.
 *
 * ```php
 * $app->post('/clikgate/sign', $clikgate->signing->handler());
 * ```
 */
final class SigningHandler implements RequestHandlerInterface
{
    public function __construct(private readonly RouteHandler $route, private readonly ?ResponseFactoryInterface $responseFactory = null) {}

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        $remote = $request->getServerParams()['REMOTE_ADDR'] ?? null;
        $remote = \is_string($remote) ? $remote : null;
        $length = $request->getHeaderLine('Content-Length');
        // Everything that can be said without the body is said before a byte of it is read
        $out = $this->route->beforeBody($request->getMethod(), $request->getHeaders(), $remote, 1 === preg_match('/^[0-9]{1,15}$/D', $length) ? (int) $length : null);
        if (null === $out) {
            $body = '';
            $stream = $request->getBody();
            // One byte over the limit is enough to refuse the request
            while (!$stream->eof() && \strlen($body) <= Request::MAX_BYTES) {
                $chunk = $stream->read(Request::MAX_BYTES + 1 - \strlen($body));
                if ('' === $chunk) {
                    break;
                }
                $body .= $chunk;
            }
            $out = $this->route->handle($request->getMethod(), $request->getHeaders(), $body, $remote);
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
