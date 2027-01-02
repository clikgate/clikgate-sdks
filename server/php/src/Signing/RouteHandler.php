<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The signing route, for backends that can't keep an outgoing connection (serverless functions). Clikgate posts
 * a signing request; the route answers only when the request carries the organisation's request key signature
 * and, when an address list is set, comes from an allowed address. Framework-neutral: the PSR-15 handler and the
 * Laravel route call {@see handle()}.
 *
 * Made with `null` (signing is off: no keys) the route answers every POST `503 signing_off`, so an application
 * can mount it whether or not keys are set.
 */
final class RouteHandler
{
    private const BASE_HEADERS = ['Content-Type' => 'application/json; charset=utf-8', 'Cache-Control' => 'no-store'];
    private const NOT_SIGNED = 'The request is not signed with this organisation’s request key';

    public function __construct(private readonly ?Signer $signer) {}

    /** @param array<string, string> $extra */
    private static function refuse(int $status, string $code, string $message, array $extra = []): RouteResponse
    {
        return new RouteResponse($status, self::BASE_HEADERS + $extra, JsonObject::encode(['error' => ['code' => $code, 'message' => $message]]));
    }

    private static function tooLarge(): RouteResponse
    {
        return self::refuse(413, 'request_too_large', 'The request is too large');
    }

    /** @param array<array-key, mixed> $headers */
    private static function header(array $headers, string $name): ?string
    {
        foreach ($headers as $key => $value) {
            if (Bytes::asciiLower((string) $key) === $name) {
                if (\is_array($value)) {
                    return implode(', ', \array_map(static fn(mixed $item): string => \is_scalar($item) ? (string) $item : '', $value));
                }

                return \is_scalar($value) ? (string) $value : null;
            }
        }

        return null;
    }

    /**
     * Everything the route can say before it reads a body, in the handler's own order: the method, whether signing
     * is on, whether a request key is set, the address list, that a signature was sent at all, and the length the
     * request says it has. A server runs this first, so that nobody without the key can make it read four
     * megabytes. Returns the refusal, or null to go on.
     *
     * @param array<array-key, mixed> $headers
     */
    public function beforeBody(string $method, array $headers, ?string $remoteAddress = null, ?int $declaredLength = null): ?RouteResponse
    {
        // A to Z only: a word that only looks like post (a long s) is refused
        if ('post' !== Bytes::asciiLower($method)) {
            return self::refuse(405, 'method_not_allowed', 'Use POST', ['Allow' => 'POST']);
        }
        // The route exists wherever the application mounted it. With signing off it says so, to every caller
        if (null === $this->signer) {
            return self::refuse(503, 'signing_off', 'Signing is off on this server: no signing keys are set');
        }
        // Without a request key nobody can prove they are Clikgate, so nobody is answered
        if (!$this->signer->hasRequestKey()) {
            return self::refuse(401, 'request_key_not_set', 'This signing route has no request key set');
        }
        if (null !== $this->signer->allowedRanges) {
            $address = Request::clientAddress($remoteAddress, self::header($headers, 'x-forwarded-for'), $this->signer->trustedProxies());
            if (!Request::addressAllowed($address, $this->signer->allowedRanges)) {
                return self::refuse(403, 'address_not_allowed', 'Requests from this address are not accepted');
            }
        }
        $signature = self::header($headers, 'clikgate-signature');
        if (null === $signature || '' === Bytes::trimSpaces($signature)) {
            return self::refuse(401, 'missing_signature', self::NOT_SIGNED);
        }

        return null !== $declaredLength && $declaredLength > Request::MAX_BYTES ? self::tooLarge() : null;
    }

    /**
     * Answers one request, in order: only POST; signing is on (`503 signing_off` otherwise); a request key is set;
     * the address is on the list (when there is one); a `Clikgate-Signature` header was sent; the body is at most
     * 4 MiB; the header is the request key's signature of the body, made within 5 minutes; the body is JSON. Then
     * the signer decides: 200 with its answer, whether it signed, refused or is holding the request. A key that
     * couldn't sign is `503 signing_unavailable`; a fault of this server is `500 internal_error`. The body is never
     * echoed or logged.
     *
     * @param array<array-key, mixed> $headers header names in any case; values text or lists of text
     * @param string                  $body    the exact bytes of the body
     */
    public function handle(string $method, array $headers, string $body, ?string $remoteAddress = null): RouteResponse
    {
        $early = $this->beforeBody($method, $headers, $remoteAddress);
        if (null !== $early || null === $this->signer) {
            return $early ?? self::refuse(503, 'signing_off', 'Signing is off on this server: no signing keys are set');
        }
        if (\strlen($body) > Request::MAX_BYTES) {
            return self::tooLarge();
        }
        $problem = $this->signer->routeSignatureProblem($body, self::header($headers, 'clikgate-signature'));
        if (null !== $problem) {
            return self::refuse(401, $problem, self::NOT_SIGNED);
        }
        // JSON read by value. NaN, Infinity, an escape for half of a surrogate pair and a byte order mark are not JSON
        try {
            if (!Bytes::isUtf8($body)) {
                throw new \JsonException('not UTF-8');
            }
            $value = JsonObject::decode($body);
        } catch (\JsonException) {
            return self::refuse(400, 'invalid_json', 'The request body is not JSON');
        }
        if (!Request::isUnicodeJson($value)) {
            return self::refuse(400, 'invalid_json', 'The request body is not JSON');
        }
        try {
            $response = $this->signer->handle($value);

            return new RouteResponse(200, self::BASE_HEADERS, JsonObject::encode($response));
        } catch (SigningUnavailableException) {
            // The key couldn't sign (a key vault is down): say so, and Clikgate tries again
            return self::refuse(503, 'signing_unavailable', 'The signing service cannot sign right now', ['Retry-After' => '30']);
        } catch (\Throwable) {
            // Anything else is a fault of this server, and is reported as one: nothing here is a reason to try for ever
            $id = $value instanceof JsonObject && \is_string($value->get('id')) && 1 === preg_match('/^[A-Za-z0-9_-]{1,64}$/D', $value->get('id')) ? $value->get('id') : '';
            $this->signer->logger()->error('Clikgate signing: a request could not be decided because of an internal error', ['clikgate_code' => 'signing_internal_error', 'request_id' => $id]);

            return self::refuse(500, 'internal_error', 'The signing service could not answer');
        }
    }
}
