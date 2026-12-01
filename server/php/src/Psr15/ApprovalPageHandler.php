<?php

declare(strict_types=1);

namespace Clikgate\Psr15;

use Clikgate\Signing\ApprovalPage;
use Http\Discovery\Psr17FactoryDiscovery;
use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;

/**
 * The review page for approval links, as a PSR-15 request handler: `$clikgate->signing->approvalsHandler()`, at
 * the address in `approval.links.base_url`. GET shows the message; the page's own form POSTs the decision.
 */
final class ApprovalPageHandler implements RequestHandlerInterface
{
    public function __construct(private readonly ApprovalPage $page, private readonly ?ResponseFactoryInterface $responseFactory = null) {}

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        $uri = $request->getUri();
        $url = $uri->getPath() . ('' === $uri->getQuery() ? '' : '?' . $uri->getQuery());
        $body = 'POST' === strtoupper($request->getMethod()) ? $request->getBody()->read(16_384) : '';
        $out = $this->page->handle($request->getMethod(), $url, $body);
        $response = ($this->responseFactory ?? Psr17FactoryDiscovery::findResponseFactory())->createResponse($out->status);
        foreach ($out->headers as $name => $value) {
            $response = $response->withHeader($name, $value);
        }
        $response->getBody()->write($out->body);

        return $response;
    }
}
