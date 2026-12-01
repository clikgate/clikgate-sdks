<?php

declare(strict_types=1);

namespace Clikgate\Signing;

use Clikgate\Http\ResponseTooLargeException;

/** {@see ClikgateApi} over {@see Http}, with the server API key. */
final class HttpApi implements ClikgateApi
{
    private const RESULT_PROBLEMS = ['lease_expired', 'already_completed', 'signature_rejected', 'key_revoked'];
    /** The largest answer kept from a call, in bytes, unless the call says otherwise. */
    private const MAX_ANSWER_BYTES = 1_048_576;
    /** The largest signing request, in bytes: the same limit the signing route has. */
    private const MAX_REQUEST_BYTES = 4_194_304;
    private readonly string $mode;
    private readonly string $base;

    public function __construct(
        #[\SensitiveParameter]
        string $apiKey,
        string $baseUrl,
        private readonly Http $http,
        private readonly string $userAgent,
    ) {
        Hidden::set($this, 'apiKey', $apiKey);
        $mode = str_starts_with($apiKey, 'cg_live_') ? 'live' : (str_starts_with($apiKey, 'cg_test_') ? 'test' : null);
        if (null === $mode) {
            throw new \InvalidArgumentException('The signing connection needs a server API key (it starts with cg_live_ or cg_test_)');
        }
        $this->mode = $mode;
        $base = rtrim($baseUrl, '/');
        if (!str_starts_with($base, 'https://') && 1 !== preg_match('/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/D', $base)) {
            throw new \InvalidArgumentException('The Clikgate API address must be https');
        }
        $this->base = $base;
    }

    public function mode(): string
    {
        return $this->mode;
    }

    /**
     * One call, with a deadline for the whole call and a bound on its answer: an answer larger than `$maxBytes`
     * ends the call without being kept.
     *
     * @return array{status: int, json: mixed, text: string}
     */
    private function call(string $method, string $path, mixed $body, float $timeout, int $maxBytes = self::MAX_ANSWER_BYTES): array
    {
        $headers = ['Authorization' => 'Bearer ' . Hidden::string($this, 'apiKey'), 'User-Agent' => $this->userAgent, 'Accept' => 'application/json'];
        $text = null;
        if (null !== $body) {
            $headers['Content-Type'] = 'application/json';
            $text = JsonObject::encode($body);
        }
        try {
            // An answer is never read past its bound, when the transport can stop early
            $response = Bounded::request($this->http, $method, $this->base . $path, $headers, $text, $timeout, $maxBytes);
        } catch (ResponseTooLargeException $e) {
            throw new ApiException($e->status, 'response_too_large');
        }

        return ['status' => $response->status, 'json' => $response->json(), 'text' => $response->body];
    }

    private static function code(mixed $json, int $status): string
    {
        $error = $json instanceof JsonObject ? $json->get('error') : null;
        $code = $error instanceof JsonObject ? $error->get('code') : null;

        return \is_string($code) ? $code : "http_{$status}";
    }

    /** @param array{status: int, json: mixed, text: string} $answer */
    private static function ok(array $answer): mixed
    {
        if ($answer['status'] < 200 || $answer['status'] >= 300) {
            throw new ApiException($answer['status'], self::code($answer['json'], $answer['status']));
        }

        return $answer['json'];
    }

    public function lease(array $body): array
    {
        $wait = \is_int($body['wait_seconds'] ?? null) ? $body['wait_seconds'] : 0;
        $max = \is_int($body['max_requests'] ?? null) ? $body['max_requests'] : 1;
        // The call may wait as long as it asked to, and a little more for the network. Its answer holds at most the
        // requests that were asked for, each at most as large as a request may be
        $answer = $this->call('POST', '/v1/signing/requests/lease', $body, $wait + 10, self::MAX_REQUEST_BYTES * $max + 65_536);
        self::ok($answer);
        // An answer nobody can read is a failed poll, not an empty one: the worker waits longer before it asks again
        return self::readLeaseAnswer($answer['text'], $max) ?? throw new ApiException($answer['status'], 'invalid_response');
    }

    /**
     * Reads the body of a 2xx lease answer. Null when nobody can read it: not JSON (an escape for half of a
     * surrogate pair, `NaN` and `Infinity` are not JSON), or not an object. Of `requests`, the entries that are
     * objects with a text `lease_id` count, the first `$maxRequests` of them; of `revoked_key_ids`, the texts. A
     * list that is missing or isn't a list is empty.
     *
     * @return array{requests: list<array{lease_id: string, lease_seconds: int|float, request?: mixed}>, revoked_key_ids: list<string>}|null
     */
    public static function readLeaseAnswer(string $body, int $maxRequests): ?array
    {
        try {
            $json = Bytes::isUtf8($body) ? JsonObject::decode($body) : null;
        } catch (\JsonException) {
            return null;
        }
        if (!$json instanceof JsonObject || !Request::isUnicodeJson($json)) {
            return null;
        }
        $requests = [];
        $list = $json->get('requests');
        foreach (\is_array($list) ? $list : [] as $item) {
            if (\count($requests) === $maxRequests) {
                break;
            }
            if (!$item instanceof JsonObject || !\is_string($item->get('lease_id'))) {
                continue;
            }
            $seconds = $item->get('lease_seconds');
            $entry = ['lease_id' => $item->get('lease_id'), 'lease_seconds' => \is_int($seconds) || \is_float($seconds) ? $seconds : 0];
            // A missing request is left out
            if ($item->has('request')) {
                $entry['request'] = $item->get('request');
            }
            $requests[] = $entry;
        }
        $revoked = [];
        $ids = $json->get('revoked_key_ids');
        foreach (\is_array($ids) ? $ids : [] as $id) {
            if (\is_string($id)) {
                $revoked[] = $id;
            }
        }

        return ['requests' => $requests, 'revoked_key_ids' => $revoked];
    }

    public function result(string $requestId, string $leaseId, array $response): string
    {
        $answer = $this->call('POST', '/v1/signing/requests/' . rawurlencode($requestId) . '/result', ['lease_id' => $leaseId, 'response' => $response], 10);
        if ($answer['status'] >= 200 && $answer['status'] < 300) {
            return 'accepted';
        }
        $problem = self::code($answer['json'], $answer['status']);
        if (\in_array($problem, self::RESULT_PROBLEMS, true)) {
            return $problem;
        }

        throw new ApiException($answer['status'], $problem);
    }

    public function getRequest(string $requestId): mixed
    {
        return self::ok($this->call('GET', '/v1/signing/requests/' . rawurlencode($requestId), null, 10, self::MAX_REQUEST_BYTES + 65_536));
    }

    public function submitApproval(string $requestId, string $token): void
    {
        self::ok($this->call('POST', '/v1/signing/requests/' . rawurlencode($requestId) . '/approval', ['token' => $token], 10));
    }

    public function submitRevocation(array $notice): void
    {
        self::ok($this->call('POST', '/v1/signing/revocations', $notice, 10));
    }

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['mode' => $this->mode, 'base' => $this->base];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
