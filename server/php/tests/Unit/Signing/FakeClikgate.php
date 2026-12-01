<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Http;
use Clikgate\Signing\HttpResponse;
use Clikgate\Signing\Keys;
use Clikgate\Signing\Signatures;

/**
 * A stand-in for Clikgate's signing queue: it leases each request to one worker at a time (30 seconds), keeps the
 * first valid answer, checks every returned signature against the registered public keys, and takes in
 * revocation notices. In-process it is an {@see Http}; `serve()` answers a real HTTP request (with `php -S`),
 * keeping the queue in a file under a lock so several processes share it.
 */
final class FakeClikgate implements Http
{
    /** @var array<string, mixed> */
    public array $state;
    /** @var \Closure(): int seconds */
    private \Closure $now;

    /**
     * @param list<string>          $publicKeys registered `cgpk_…` keys
     * @param list<array<string, mixed>> $requests  signing requests to offer
     */
    public function __construct(array $publicKeys = [], array $requests = [], ?callable $now = null)
    {
        $this->now = null === $now ? static fn(): int => time() : \Closure::fromCallable($now);
        $this->state = ['public_keys' => $publicKeys, 'revoked' => [], 'requests' => [], 'leases' => 0, 'presence' => [], 'revocations' => [], 'calls' => []];
        foreach ($requests as $request) {
            $this->add($request);
        }
    }

    /** @param array<string, mixed> $request */
    public function add(array $request): void
    {
        $this->state['requests'][(string) $request['id']] = ['request' => $request, 'status' => 'pending', 'lease' => null, 'result' => null, 'leased_to' => [], 'retry_at' => 0];
    }

    public function setNow(callable $now): void
    {
        $this->now = \Closure::fromCallable($now);
    }

    /** @param array<string, string> $headers */
    public function request(string $method, string $url, array $headers, ?string $body = null, float $timeout = 10.0): HttpResponse
    {
        $auth = '';
        foreach ($headers as $name => $value) {
            if ('authorization' === strtolower($name)) {
                $auth = $value;
            }
        }
        $path = (string) parse_url($url, \PHP_URL_PATH);
        [$status, $answer] = $this->answer($method, $path, $auth, (string) $body);

        return new HttpResponse($status, (string) json_encode($answer, \JSON_UNESCAPED_SLASHES | \JSON_UNESCAPED_UNICODE));
    }

    /** @return array{0: int, 1: mixed} */
    public function answer(string $method, string $path, string $auth, string $body): array
    {
        $this->state['calls'][] = "{$method} {$path}";
        if (1 !== preg_match('/^Bearer cg_(live|test)_[A-Za-z0-9_]+$/D', $auth, $m)) {
            return [401, ['error' => ['code' => 'invalid_api_key', 'message' => 'no']]];
        }
        $apiMode = $m[1];
        if (str_contains($auth, 'revoked_api_key')) {
            return [401, ['error' => ['code' => 'invalid_api_key', 'message' => 'no']]];
        }
        $json = '' === $body ? [] : json_decode($body, true);
        if (!\is_array($json)) {
            return [400, ['error' => ['code' => 'invalid_json', 'message' => 'no']]];
        }
        $now = ($this->now)();
        if ('POST' === $method && '/v1/signing/requests/lease' === $path) {
            return $this->lease($json, $apiMode, $now);
        }
        if ('POST' === $method && 1 === preg_match('#^/v1/signing/requests/([^/]+)/result$#D', $path, $r)) {
            return $this->result(rawurldecode($r[1]), $json, $now);
        }
        if ('GET' === $method && 1 === preg_match('#^/v1/signing/requests/([^/]+)$#D', $path, $r)) {
            $item = $this->state['requests'][rawurldecode($r[1])] ?? null;

            return null === $item ? [404, ['error' => ['code' => 'not_found', 'message' => 'no']]] : [200, $item['request']];
        }
        if ('POST' === $method && 1 === preg_match('#^/v1/signing/requests/([^/]+)/approval$#D', $path, $r)) {
            $id = rawurldecode($r[1]);
            if (!isset($this->state['requests'][$id])) {
                return [404, ['error' => ['code' => 'not_found', 'message' => 'no']]];
            }
            $this->state['requests'][$id]['request']['approvals'][] = (string) ($json['token'] ?? '');
            $this->state['requests'][$id]['retry_at'] = 0;
            if ('held' === $this->state['requests'][$id]['status']) {
                $this->state['requests'][$id]['status'] = 'pending';
            }

            return [200, ['status' => 'accepted']];
        }
        if ('POST' === $method && '/v1/signing/revocations' === $path) {
            return $this->revocation($json);
        }
        if ('GET' === $method && '/v1/server-sdk/config' === $path) {
            return [200, ['private_mode' => false, 'organization_id' => \Clikgate\Tests\Unit\Signing\Fixtures::ORG]];
        }

        return [404, ['error' => ['code' => 'not_found', 'message' => 'no']]];
    }

    /**
     * @param array<string, mixed> $body
     *
     * @return array{0: int, 1: mixed}
     */
    private function lease(array $body, string $apiMode, int $now): array
    {
        $worker = (string) ($body['worker_id'] ?? '');
        if (1 !== ($body['protocol'] ?? null) || 1 !== preg_match('/^[0-9a-f]{32}$/D', $worker)) {
            return [400, ['error' => ['code' => 'invalid_request', 'message' => 'no']]];
        }
        $this->state['presence'][$worker] = $now;
        $modes = \is_array($body['modes'] ?? null) ? $body['modes'] : [];
        $allowed = 'test' === $apiMode ? array_intersect(['test'], $modes) : $modes;
        $max = (int) ($body['max_requests'] ?? 4);
        $given = [];
        foreach ($this->state['requests'] as $id => $item) {
            if (\count($given) >= $max) {
                break;
            }
            $leased = 'leased' === $item['status'] && $item['lease']['until'] > $now;
            $open = 'pending' === $item['status'] || ('leased' === $item['status'] && !$leased) || ('held' === $item['status'] && $item['retry_at'] <= $now);
            if (!$open || !\in_array($item['request']['mode'], $allowed, true)) {
                continue;
            }
            $leaseId = 'lse_' . bin2hex(random_bytes(8));
            ++$this->state['leases'];
            $this->state['requests'][$id]['status'] = 'leased';
            $this->state['requests'][$id]['lease'] = ['worker' => $worker, 'lease_id' => $leaseId, 'until' => $now + 30];
            $this->state['requests'][$id]['leased_to'][] = $worker;
            $given[] = ['lease_id' => $leaseId, 'lease_seconds' => 30, 'request' => $item['request']];
        }

        return [200, ['requests' => $given, 'revoked_key_ids' => array_keys($this->state['revoked'])]];
    }

    /**
     * @param array<string, mixed> $body
     *
     * @return array{0: int, 1: mixed}
     */
    private function result(string $id, array $body, int $now): array
    {
        $item = $this->state['requests'][$id] ?? null;
        if (null === $item) {
            return [404, ['error' => ['code' => 'not_found', 'message' => 'no']]];
        }
        $response = \is_array($body['response'] ?? null) ? $body['response'] : [];
        if (null !== $item['result']) {
            return $item['result'] === $response ? [200, ['status' => 'accepted']] : [409, ['error' => ['code' => 'already_completed', 'message' => 'no']]];
        }
        $lease = $item['lease'];
        if (null === $lease || $lease['lease_id'] !== ($body['lease_id'] ?? null) || $lease['until'] < $now) {
            return [409, ['error' => ['code' => 'lease_expired', 'message' => 'no']]];
        }
        $status = (string) ($response['status'] ?? '');
        if ('signed' === $status) {
            $documents = $item['request']['documents'];
            $purpose = 'setup_check' === $item['request']['purpose'] ? 'setup-check' : 'inapp-message';
            foreach ($documents as $index => $document) {
                $list = $response['signatures'][$index] ?? [];
                if (!\is_array($list) || [] === $list) {
                    return [422, ['error' => ['code' => 'signature_rejected', 'message' => 'no']]];
                }
                foreach ($list as $signature) {
                    $key = $this->registered((string) ($signature['kid'] ?? ''));
                    if (null === $key) {
                        return [422, ['error' => ['code' => 'signature_rejected', 'message' => 'no']]];
                    }
                    if (isset($this->state['revoked'][$key->keyId])) {
                        return [409, ['error' => ['code' => 'key_revoked', 'message' => 'no']]];
                    }
                    $fits = 'live' === $item['request']['mode'] ? \in_array($key->role, ['live', 'backup'], true) : 'test' === $key->role;
                    if (!$fits || !Signatures::verifyDocument($key, $purpose, (string) $document, $signature)) {
                        return [422, ['error' => ['code' => 'signature_rejected', 'message' => 'no']]];
                    }
                }
            }
        }
        $this->state['requests'][$id]['result'] = $response;
        $this->state['requests'][$id]['status'] = 'held' === $status ? 'held' : $status;
        if ('held' === $status) {
            $this->state['requests'][$id]['result'] = null;
            $this->state['requests'][$id]['request']['signer_state'] = $response['signer_state'] ?? null;
            $this->state['requests'][$id]['retry_at'] = $now + (int) ($response['hold']['retry_after'] ?? 30);
            $this->state['requests'][$id]['held'][] = $response;
        }

        return [200, ['status' => 'accepted']];
    }

    private function registered(string $kid): ?\Clikgate\Signing\PublicKey
    {
        foreach ($this->state['public_keys'] as $text) {
            $key = Keys::parsePublicKey($text);
            if ($key->keyId === $kid) {
                return $key;
            }
        }

        return null;
    }

    /**
     * @param array<string, mixed> $body
     *
     * @return array{0: int, 1: mixed}
     */
    private function revocation(array $body): array
    {
        $signed = (string) ($body['signed'] ?? '');
        foreach (\is_array($body['signatures'] ?? null) ? $body['signatures'] : [] as $signature) {
            $key = $this->registered((string) ($signature['kid'] ?? ''));
            if (null !== $key && 'backup' === $key->role && Signatures::verifyDocument($key, 'revocation', $signed, $signature)) {
                $notice = json_decode($signed, true);
                $target = \is_array($notice) ? $this->registered((string) ($notice['revoked_kid'] ?? '')) : null;
                if (null === $target || 'live' !== $target->role) {
                    break;
                }
                $this->state['revoked'][$target->keyId] = true;
                $this->state['revocations'][] = $body;

                return [200, ['status' => 'accepted']];
            }
        }

        return [422, ['error' => ['code' => 'invalid_revocation', 'message' => 'no']]];
    }

    /** Answers one real HTTP request (`php -S`), the queue kept in `$file` under a lock. */
    public static function serve(string $file): void
    {
        $handle = fopen($file, 'c+');
        \assert(false !== $handle);
        flock($handle, \LOCK_EX);
        $text = stream_get_contents($handle);
        $fake = new self();
        $saved = unserialize((string) $text);
        if (\is_array($saved)) {
            $fake->state = $saved;
        }
        $headers = \function_exists('getallheaders') ? getallheaders() : [];
        $auth = '';
        foreach ($headers as $name => $value) {
            if ('authorization' === strtolower((string) $name)) {
                $auth = (string) $value;
            }
        }
        [$status, $answer] = $fake->answer((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'), (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), \PHP_URL_PATH), $auth, (string) file_get_contents('php://input'));
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, serialize($fake->state));
        fflush($handle);
        flock($handle, \LOCK_UN);
        fclose($handle);
        http_response_code($status);
        header('Content-Type: application/json');
        echo json_encode($answer, \JSON_UNESCAPED_SLASHES | \JSON_UNESCAPED_UNICODE);
    }
}
