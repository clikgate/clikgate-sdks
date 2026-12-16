<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Exception\ClikgateNetworkException;
use Clikgate\Http\RawResponse;
use Clikgate\Http\Transport;
use Clikgate\Signing\Canonical;
use Clikgate\Signing\Http;

/** Requests, documents, a clock, a logger and a transport for the signing tests. */
final class Fixtures
{
    public const ORG = 'org_01JE0000000000000000000000';
    public const NOW = 1796083260;

    public static function secret(string $name): string
    {
        return Vectors::key($name)['secretText'];
    }

    public static function publicText(string $name): string
    {
        return Vectors::key($name)['publicKey']->text;
    }

    /**
     * A message document that ends a week after {@see NOW} (a signature is good for a limited time), or a preview for
     * one phone that ends ten minutes after it. Pass `$now` when the signer runs on the real clock (another process).
     *
     * @param array<string, mixed> $message
     */
    public static function document(string $mode = 'live', int $version = 1, string $id = 'iam_01JE0000000000000000000010', array $message = [], bool $preview = false, int $now = self::NOW): string
    {
        return Canonical::canonicalize([
            'v' => 1,
            'type' => 'inapp_message',
            'org' => self::ORG,
            'mode' => $mode,
            'apps' => 'all',
            'message_id' => $id,
            'version' => $version,
            'variant' => null,
            'preview' => $preview ? ['device' => 'phone_0123456789abcdef'] : false,
            'not_before' => null,
            'not_after' => $now + ($preview ? 600 : 7 * 86_400),
            'message' => $message + [
                'schema_version' => 1,
                'content' => ['schema_version' => 1, 'root' => ['id' => 'root', 'type' => 'container', 'children' => []]],
                'translations' => ['en' => ['title' => 'Fund your wallet']],
                'assets' => new \stdClass(),
                'links' => new \stdClass(),
            ],
        ]);
    }

    /**
     * @param list<string> $documents
     *
     * @return array<string, mixed>
     */
    public static function request(string $id, string $mode = 'live', ?array $documents = null, int $now = self::NOW): array
    {
        return [
            'protocol' => 1,
            'id' => $id,
            'purpose' => 'publish',
            'organization_id' => self::ORG,
            'mode' => $mode,
            'created_at' => $now - 5,
            'expires_at' => $now + 895,
            'publisher' => ['type' => 'user', 'id' => 'usr_01JE0000000000000000000020', 'email' => 'ada@payease.com', 'role' => 'marketing'],
            'approver' => null,
            'documents' => $documents ?? [self::document($mode)],
            'info' => ['message_name' => 'Fund your wallet'],
            'approvals' => [],
            'signer_state' => null,
        ];
    }

    public static function clock(int $seconds = self::NOW): TestClock
    {
        return new TestClock($seconds * 1000);
    }

    public static function logger(): MemoryLogger
    {
        return new MemoryLogger();
    }

    /** The SDK's transport over an in-process {@see Http}. */
    public static function transport(Http $http): Transport
    {
        return new class ($http) implements Transport {
            public function __construct(private readonly Http $http) {}

            public function send(string $method, string $url, array $headers, ?string $body, float $timeout): RawResponse
            {
                try {
                    $response = $this->http->request($method, $url, $headers, $body, $timeout);
                } catch (\Throwable $e) {
                    throw new ClikgateNetworkException($e->getMessage(), 'network_error');
                }

                return new RawResponse($response->status, $response->headers, $response->body);
            }
        };
    }
}
