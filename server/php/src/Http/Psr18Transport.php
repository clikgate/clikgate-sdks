<?php

declare(strict_types=1);

namespace Clikgate\Http;

use Clikgate\Exception\ClikgateNetworkException;
use Clikgate\Exception\ClikgateTimeoutException;
use Psr\Http\Client\ClientExceptionInterface;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestFactoryInterface;
use Psr\Http\Message\StreamFactoryInterface;

/**
 * @internal Sends through any PSR-18 client (Guzzle, Symfony HttpClient, …). PSR-18 has no timeout or proxy
 * settings: configure them on the client you pass (the SDK's `timeout` and `proxy` don't apply to it).
 *
 * PSR-18 has no redirect setting either. The client you pass must not follow redirects (Guzzle:
 * `'allow_redirects' => false`; Symfony: `'max_redirects' => 0`): a followed 307 or 308 sends the request body to the
 * new address. A 3xx answer that reaches the SDK is an error (`unexpected_status`), never followed.
 */
final class Psr18Transport implements BoundedTransport
{
    public function __construct(
        private readonly ClientInterface $client,
        private readonly RequestFactoryInterface $requests,
        private readonly StreamFactoryInterface $streams,
    ) {}

    public function send(string $method, string $url, array $headers, ?string $body, float $timeout): RawResponse
    {
        return $this->sendBounded($method, $url, $headers, $body, $timeout, null);
    }

    /**
     * The body is read from its stream in chunks, and reading stops as soon as it is larger than `$maxBytes`. Memory
     * stays bounded when the client streams bodies (Symfony's Psr18Client does; Guzzle does with `'stream' => true`);
     * a client that buffers the whole body before it returns has already read it.
     */
    public function sendBounded(string $method, string $url, array $headers, ?string $body, float $timeout, ?int $maxBytes): RawResponse
    {
        $request = $this->requests->createRequest($method, $url);
        foreach ($headers as $k => $v) {
            $request = $request->withHeader($k, $v);
        }
        if (null !== $body) {
            $request = $request->withBody($this->streams->createStream($body));
        }
        try {
            $response = $this->client->sendRequest($request);
        } catch (ClientExceptionInterface $e) {
            if (1 === preg_match('/timed? ?out|timeout/i', $e->getMessage())) {
                throw new ClikgateTimeoutException('The request timed out.', 'timeout', previous: $e);
            }
            throw new ClikgateNetworkException(\sprintf('Could not reach the Clikgate API (%s).', $e::class), 'network_error', previous: $e);
        }
        $out = [];
        foreach ($response->getHeaders() as $k => $values) {
            $out[strtolower((string) $k)] = implode(', ', $values);
        }

        $stream = $response->getBody();
        if (null === $maxBytes) {
            return new RawResponse($response->getStatusCode(), $out, (string) $stream);
        }
        $read = '';
        try {
            while (!$stream->eof()) {
                $read .= $stream->read(65_536);
                if (\strlen($read) > $maxBytes) {
                    throw new ResponseTooLargeException($response->getStatusCode());
                }
            }
        } catch (\RuntimeException $e) {
            if ($e instanceof ResponseTooLargeException) {
                $stream->close();

                throw $e;
            }
            throw new ClikgateNetworkException('Could not read the answer of the Clikgate API.', 'network_error', previous: $e);
        }

        return new RawResponse($response->getStatusCode(), $out, $read);
    }
}
