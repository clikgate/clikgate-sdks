<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Http;
use Nyholm\Psr7\Response;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;

/** A PSR-18 client that hands every request to an in-process {@see Http}, so the client's own transport is used. */
final class Psr18Bridge implements ClientInterface
{
    public function __construct(private readonly Http $http) {}

    public function sendRequest(RequestInterface $request): ResponseInterface
    {
        $headers = [];
        foreach ($request->getHeaders() as $name => $values) {
            $headers[(string) $name] = implode(', ', $values);
        }
        $body = (string) $request->getBody();
        $answer = $this->http->request($request->getMethod(), (string) $request->getUri(), $headers, '' === $body ? null : $body);

        return new Response($answer->status, ['Content-Type' => 'application/json'], $answer->body);
    }
}
