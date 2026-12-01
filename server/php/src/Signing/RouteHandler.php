<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The signing route, for backends that can't keep an outgoing connection (serverless functions). Clikgate posts
 * a signing request; the route answers only when the request carries the organisation's request key signature
 * and, when an address list is set, comes from an allowed address. Framework-neutral: the PSR-15 handler and the
 * Laravel route call {@see handle()}.
 */
final class RouteHandler
{
    private const BASE_HEADERS = ['Content-Type' => 'application/json; charset=utf-8', 'Cache-Control' => 'no-store'];

    public function __construct(private readonly Signer $signer) {}

    /** @param array<string, string> $extra */
    private static function refuse(int $status, string $code, string $message, array $extra = []): RouteResponse
    {
        return new RouteResponse($status, self::BASE_HEADERS + $extra, JsonObject::encode(['error' => ['code' => $code, 'message' => $message]]));
    }

    /** @param array<array-key, mixed> $headers */
    private static function header(array $headers, string $name): ?string
    {
        foreach ($headers as $key => $value) {
            if (strtolower((string) $key) === $name) {
                if (\is_array($value)) {
                    return implode(', ', array_map(static fn(mixed $item): string => \is_scalar($item) ? (string) $item : '', $value));
                }

                return \is_scalar($value) ? (string) $value : null;
            }
        }

        return null;
    }

    /**
     * Answers one request, in order: only POST; a request key must be set; the body is at most 4 MiB; the
     * address is on the list (when there is one); the `Clikgate-Signature` header is the request key's signature
     * of the body, made within the last 5 minutes; the body is JSON. Then the signer decides: 200 with its
     * answer, whether it signed, refused or is holding the request. The body is never echoed or logged.
     *
     * @param array<array-key, mixed> $headers header names in any case; values text or lists of text
     * @param string                  $body    the exact bytes of the body
     */
    public function handle(string $method, array $headers, string $body, ?string $remoteAddress = null): RouteResponse
    {
        if ('POST' !== strtoupper($method)) {
            return self::refuse(405, 'method_not_allowed', 'Use POST', ['Allow' => 'POST']);
        }
        $key = $this->signer->requestKey();
        // Without a request key nobody can prove they are Clikgate, so nobody is answered
        if (null === $key) {
            return self::refuse(401, 'request_key_not_set', 'This signing route has no request key set');
        }
        if (\strlen($body) > Request::MAX_BYTES) {
            return self::refuse(413, 'request_too_large', 'The request is too large');
        }
        if (null !== $this->signer->allowedRanges) {
            $address = Request::clientAddress($remoteAddress, self::header($headers, 'x-forwarded-for'), $this->signer->trustedProxies());
            if (!Request::addressAllowed($address, $this->signer->allowedRanges)) {
                return self::refuse(403, 'address_not_allowed', 'Requests from this address are not accepted');
            }
        }
        $problem = Request::checkSignature($body, self::header($headers, 'clikgate-signature'), $key, $this->signer->nowSeconds());
        if (null !== $problem) {
            return self::refuse(401, $problem, 'The request is not signed with this organisation’s request key');
        }
        try {
            if (!Bytes::isUtf8($body)) {
                throw new \JsonException('not UTF-8');
            }
            $value = JsonObject::decode($body);
        } catch (\JsonException) {
            return self::refuse(400, 'invalid_json', 'The request body is not JSON');
        }
        try {
            $response = $this->signer->handle($value);

            return new RouteResponse(200, self::BASE_HEADERS, JsonObject::encode($response));
        } catch (\Throwable) {
            // The key couldn't sign (a key vault is down): say so, and Clikgate tries again
            return self::refuse(503, 'signing_unavailable', 'The signing service cannot sign right now', ['Retry-After' => '30']);
        }
    }
}
