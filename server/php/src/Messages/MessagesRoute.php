<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Exception\SignatureVerificationException;
use Clikgate\Signing\Bytes;
use Clikgate\Signing\RouteResponse;
use Clikgate\Webhooks;

/**
 * The webhook route for backends that can't run a worker. Clikgate posts the event `send_request.created`, signed with
 * the webhook endpoint's secret, and the answer's body is what became of the message. Framework-neutral: the PSR-15
 * handler and the Laravel route call {@see handle()}. Made by `$clikgate->messages->route()`.
 */
final class MessagesRoute
{
    /** The largest body taken, in bytes. */
    public const MAX_BYTES = 4_194_304;

    private const JSON_HEADERS = ['Content-Type' => 'application/json; charset=utf-8', 'Cache-Control' => 'no-store'];
    private const NOT_SIGNED = 'The request is not signed by Clikgate';

    /**
     * @internal made by `$clikgate->messages->route()`
     *
     * @param \Closure(): list<string>               $secrets
     * @param \Closure(): int                        $nowSeconds
     * @param \Closure(array<string, mixed>): RouteResponse $event    what to do with a verified event
     */
    public function __construct(private readonly \Closure $secrets, private readonly \Closure $nowSeconds, private readonly \Closure $event) {}

    /**
     * @internal
     *
     * @param array<string, string> $extra
     */
    public static function refuse(int $status, string $code, string $message, array $extra = []): RouteResponse
    {
        return new RouteResponse($status, self::JSON_HEADERS + $extra, json_encode(['error' => ['code' => $code, 'message' => $message]], \JSON_THROW_ON_ERROR | \JSON_UNESCAPED_SLASHES));
    }

    /** @internal */
    public static function empty(int $status): RouteResponse
    {
        return new RouteResponse($status, ['Cache-Control' => 'no-store'], '');
    }

    /**
     * @internal
     *
     * @param array<string, mixed> $value
     */
    public static function json(array $value): RouteResponse
    {
        return new RouteResponse(200, self::JSON_HEADERS, json_encode($value, \JSON_THROW_ON_ERROR));
    }

    /** The answer for a framework that has read the body already and can't give it back. */
    public static function rawBodyRequired(): RouteResponse
    {
        return self::refuse(400, 'raw_body_required', 'The messages route needs the raw request body: give it the request before its body is read');
    }

    /** @param array<array-key, mixed> $headers */
    private static function header(array $headers, string $name): string
    {
        foreach ($headers as $key => $value) {
            if (Bytes::asciiLower((string) $key) === $name) {
                $texts = \array_map(static fn(mixed $item): string => \is_scalar($item) ? (string) $item : '', \is_array($value) ? $value : [$value]);

                return Bytes::trimSpaces(implode(', ', $texts));
            }
        }

        return '';
    }

    /**
     * Everything the route can say before it reads a body: the method, whether a secret is set, that a signature was
     * sent at all, and the length the request says it has. A server runs this first, so that nobody can make it read
     * four megabytes for nothing. Returns the refusal, or null to go on.
     *
     * @param array<array-key, mixed> $headers header names in any case; values text or lists of text
     */
    public function beforeBody(string $method, array $headers): ?RouteResponse
    {
        // A to Z only: a word that only looks like post (a long s) is refused
        if ('post' !== Bytes::asciiLower($method)) {
            return self::refuse(405, 'method_not_allowed', 'Use POST', ['Allow' => 'POST']);
        }
        if ([] === ($this->secrets)()) {
            return self::refuse(503, 'secret_not_set', 'No webhook secret is set on this server');
        }
        if ('' === self::header($headers, 'clikgate-signature')) {
            return self::refuse(401, 'missing_signature', self::NOT_SIGNED);
        }
        $length = self::header($headers, 'content-length');

        return 1 === preg_match('/\A[0-9]{1,15}\z/', $length) && (int) $length > self::MAX_BYTES ? self::tooLarge() : null;
    }

    private static function tooLarge(): RouteResponse
    {
        return self::refuse(413, 'request_too_large', 'The request is too large');
    }

    /**
     * Answers one delivery. Nothing of the body is echoed or logged, and nothing is thrown.
     *
     * @param array<array-key, mixed> $headers header names in any case; values text or lists of text
     * @param string                  $body    the exact bytes of the body
     */
    public function handle(string $method, array $headers, #[\SensitiveParameter] string $body): RouteResponse
    {
        try {
            $early = $this->beforeBody($method, $headers);
            if (null !== $early) {
                return $early;
            }
            if (\strlen($body) > self::MAX_BYTES) {
                return self::tooLarge();
            }
            try {
                $event = Webhooks::verifyAny($body, self::header($headers, 'clikgate-signature'), ($this->secrets)(), 300, ($this->nowSeconds)());
            } catch (SignatureVerificationException $e) {
                $code = $e->getErrorCode();

                return 'invalid_payload' === $code ? self::refuse(400, $code, 'The body is not an event') : self::refuse(401, $code, self::NOT_SIGNED);
            }

            return ($this->event)($event->toArray());
        } catch (\Throwable) {
            return self::refuse(500, 'internal_error', 'The messages route could not answer');
        }
    }
}
