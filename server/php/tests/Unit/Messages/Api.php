<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Messages;

use Clikgate\Clikgate;
use Clikgate\Tests\Unit\RecordingLogger;
use Clikgate\Tests\Unit\Signing\TestClock;
use Nyholm\Psr7\Response;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;

/** A stand-in for Clikgate's side of sending messages, as a PSR-18 client. */
final class Api implements ClientInterface
{
    public const KEY = 'cg_test_messagesunit00';
    /** 2026-10-26T12:00:00Z */
    public const NOW = 1_793_016_000;

    /** @var list<array{path: string, body: array<string, mixed>}> */
    public array $calls = [];
    /** @var array<string, list<ResponseInterface|\Throwable>> what to answer a path that ends so, before the usual answers */
    public array $script = [];
    /** @var list<array<string, mixed>> the requests still to hand out, one lease each */
    public array $queue = [];
    public int $perLease = 5;
    /** @var array<string, string> the attempt that started each request */
    public array $started = [];
    public readonly TestClock $clock;
    public readonly RecordingLogger $logger;

    public function __construct()
    {
        $this->clock = new TestClock(self::NOW * 1000);
        $this->logger = new RecordingLogger();
    }

    /** @param array<string, mixed> $options */
    public function client(array $options = []): Clikgate
    {
        return new Clikgate($options + ['apiKey' => self::KEY, 'httpClient' => $this, 'clock' => $this->clock, 'logger' => $this->logger, 'random' => static fn(): float => 0.5, 'shutdownHooks' => false]);
    }

    public static function json(int $status, mixed $body): ResponseInterface
    {
        return new Response($status, ['Content-Type' => 'application/json'], json_encode($body, \JSON_THROW_ON_ERROR));
    }

    public static function error(int $status, string $code): ResponseInterface
    {
        return self::json($status, ['error' => ['type' => 'error', 'code' => $code, 'message' => 'No.']]);
    }

    /**
     * @param array<string, mixed> $extra
     *
     * @return array<string, mixed>
     */
    public static function sms(string $id, array $extra = []): array
    {
        return $extra + [
            'object' => 'send_request', 'id' => $id, 'protocol' => 1, 'livemode' => false, 'channel' => 'sms', 'customer_id' => 'user_secret_8841',
            'flow_id' => 'flw_1', 'step_id' => 'stp_1', 'purpose' => 'marketing', 'expires_at' => '2026-10-27T11:59:00Z', 'variable_style' => '{{ }}',
            'variables' => [['name' => 'first_name', 'source' => 'server', 'kind' => 'text', 'fallback' => 'there']],
            'sms' => ['text' => 'Hi {{first_name}}'],
        ];
    }

    /**
     * @param array<string, mixed> $extra
     *
     * @return array<string, mixed>
     */
    public static function event(string $id, array $extra = []): array
    {
        return ['id' => 'evt_1', 'object' => 'event', 'type' => 'send_request.created', 'data' => ['object' => self::sms($id, $extra) + ['lease_id' => self::lease($id)]]];
    }

    public static function lease(string $id): string
    {
        return md5($id);
    }

    public function sendRequest(RequestInterface $request): ResponseInterface
    {
        $path = $request->getUri()->getPath();
        $body = json_decode((string) $request->getBody(), true, 512, \JSON_THROW_ON_ERROR);
        $named = [];
        foreach (\is_array($body) ? $body : [] as $name => $value) {
            $named[(string) $name] = $value;
        }
        $this->calls[] = ['path' => $path, 'body' => $named];
        $last = substr($path, (int) strrpos($path, '/') + 1);
        if ([] !== ($this->script[$last] ?? [])) {
            $answer = array_shift($this->script[$last]);

            return $answer instanceof \Throwable ? throw $answer : $answer;
        }
        if ('server' === $last) {
            return self::json(200, ['object' => 'send_server', 'variable_style' => '{{ }}', 'variables' => ['accepted' => 1, 'refused' => []]]);
        }
        if ('lease' === $last) {
            $given = array_splice($this->queue, 0, $this->perLease);

            return self::json(200, ['requests' => \array_map(static fn(array $item): array => ['lease_id' => self::lease(\is_string($item['id']) ? $item['id'] : ''), 'lease_seconds' => 60, 'request' => $item], $given)]);
        }
        $id = explode('/', $path)[3] ?? '';
        if ('start' === $last) {
            $attempt = \is_string($named['attempt_id'] ?? null) ? $named['attempt_id'] : '';
            if (($this->started[$id] ??= $attempt) !== $attempt) {
                return self::error(409, 'already_started');
            }

            return self::json(200, ['id' => $id, 'status' => 'sending']);
        }
        if ('result' === $last && 'retry' === ($named['status'] ?? null)) {
            unset($this->started[$id]);
        }

        return self::json(200, ['id' => $id, 'status' => $named['status'] ?? '']);
    }

    /** @return list<array<string, mixed>> the bodies sent to paths that end so */
    public function bodies(string $last): array
    {
        $out = [];
        foreach ($this->calls as $call) {
            if (str_ends_with($call['path'], '/' . $last)) {
                $out[] = $call['body'];
            }
        }

        return $out;
    }

    /** Everything that was logged, as one text. */
    public function logged(): string
    {
        return implode("\n", \array_map(static fn(array $line): string => implode(' ', $line), $this->logger->lines));
    }
}
