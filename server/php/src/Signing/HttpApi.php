<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** {@see ClikgateApi} over {@see Http}, with the server API key. */
final class HttpApi implements ClikgateApi
{
    private const RESULT_PROBLEMS = ['lease_expired', 'already_completed', 'signature_rejected', 'key_revoked'];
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
     * @return array{status: int, json: mixed}
     */
    private function call(string $method, string $path, mixed $body, float $timeout): array
    {
        $headers = ['Authorization' => 'Bearer ' . Hidden::string($this, 'apiKey'), 'User-Agent' => $this->userAgent, 'Accept' => 'application/json'];
        $text = null;
        if (null !== $body) {
            $headers['Content-Type'] = 'application/json';
            $text = JsonObject::encode($body);
        }
        $response = $this->http->request($method, $this->base . $path, $headers, $text, $timeout);

        return ['status' => $response->status, 'json' => $response->json()];
    }

    private static function code(mixed $json, int $status): string
    {
        $error = $json instanceof JsonObject ? $json->get('error') : null;
        $code = $error instanceof JsonObject ? $error->get('code') : null;

        return \is_string($code) ? $code : "http_{$status}";
    }

    /** @param array{status: int, json: mixed} $answer */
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
        // The call may wait as long as it asked to, and a little more for the network
        $json = self::ok($this->call('POST', '/v1/signing/requests/lease', $body, $wait + 10));
        $requests = [];
        $revoked = [];
        if ($json instanceof JsonObject) {
            $list = $json->get('requests');
            foreach (\is_array($list) ? $list : [] as $item) {
                if ($item instanceof JsonObject && \is_string($item->get('lease_id'))) {
                    $seconds = $item->get('lease_seconds');
                    $requests[] = ['lease_id' => $item->get('lease_id'), 'lease_seconds' => \is_int($seconds) ? $seconds : 30, 'request' => $item->get('request')];
                }
            }
            $ids = $json->get('revoked_key_ids');
            foreach (\is_array($ids) ? $ids : [] as $id) {
                if (\is_string($id)) {
                    $revoked[] = $id;
                }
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
        return self::ok($this->call('GET', '/v1/signing/requests/' . rawurlencode($requestId), null, 10));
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
