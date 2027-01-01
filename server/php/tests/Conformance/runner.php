<?php

declare(strict_types=1);

/*
 * The PHP conformance runner (server/conformance/README.md, "Runner protocol").
 * Starts the shared mock server, runs every case for language "php" and lets the mock judge each one.
 *
 *   php tests/Conformance/runner.php [--filter <substring>] [--verbose]
 */

use Clikgate\Clikgate;
use Clikgate\Core;
use Clikgate\Enum\Provider;
use Clikgate\ErrorContext;
use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\PermissionException;
use Clikgate\Exception\PrivateModeFieldRejectedException;
use Clikgate\Exception\RateLimitException;
use Clikgate\Exception\ServerException;
use Clikgate\HashForAds;
use Clikgate\Http\Clock;
use Clikgate\Money;
use Psr\Log\AbstractLogger;
use Psr\Log\LogLevel;

require __DIR__ . '/../../vendor/autoload.php';

foreach (['CLIKGATE_API_KEY', 'CLIKGATE_BASE_URL', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'] as $k) {
    putenv($k);
    unset($_ENV[$k], $_SERVER[$k]);
}

$argv = $_SERVER['argv'] ?? [];
$filterAt = array_search('--filter', $argv, true);
$filter = false !== $filterAt ? ($argv[$filterAt + 1] ?? null) : null;
$verbose = in_array('--verbose', $argv, true);

final class FakeClock implements Clock
{
    /** @var list<int> */
    public array $sleeps = [];

    public function __construct(public int $now) {}

    public function nowMs(): int
    {
        return $this->now;
    }

    public function sleepMs(int $ms): void
    {
        $this->sleeps[] = $ms;
    }
}

final class CaptureLogger extends AbstractLogger
{
    /** @var list<string> */
    public array $warnings = [];
    /** @var list<string> */
    public array $logs = [];

    public function log($level, string|Stringable $message, array $context = []): void
    {
        $code = $context['clikgate_code'] ?? null;
        if (LogLevel::WARNING === $level && is_string($code)) {
            $this->warnings[] = $code;
        }
        $this->logs[] = $message . ' ' . (is_string($code) ? $code : '');
    }
}

/**
 * A new connection for each request. curl itself sends a request again, unseen, when a connection it had kept open closes
 * before any answer: the same bytes, so the same `attempt_id`. The SDK's own retries are what these cases count.
 */
final class FreshConnections implements \Psr\Http\Client\ClientInterface
{
    public function sendRequest(\Psr\Http\Message\RequestInterface $request): \Psr\Http\Message\ResponseInterface
    {
        $headers = array_map(static fn(array $lines): string => implode(', ', $lines), $request->getHeaders());
        try {
            $answer = (new \Clikgate\Http\CurlTransport())->send($request->getMethod(), (string) $request->getUri(), $headers, (string) $request->getBody(), 10.0);
        } catch (ClikgateException $e) {
            throw new class ($e->getMessage(), $request) extends RuntimeException implements \Psr\Http\Client\NetworkExceptionInterface {
                public function __construct(string $message, private \Psr\Http\Message\RequestInterface $request)
                {
                    parent::__construct($message);
                }

                public function getRequest(): \Psr\Http\Message\RequestInterface
                {
                    return $this->request;
                }
            };
        }

        return new \Nyholm\Psr7\Response($answer->status, $answer->headers, $answer->body);
    }
}

function startMock(): array
{
    $mock = realpath(__DIR__ . '/../../../conformance/mock-server/server.mjs');
    // `command -v` is a POSIX shell builtin; cmd.exe (what shell_exec uses on Windows) has `where` instead.
    $lookup = 'Windows' === PHP_OS_FAMILY ? 'where node 2>NUL' : 'command -v node';
    $node = trim(strtok((string) shell_exec($lookup), "\r\n") ?: '');
    if ('' === $node || false === $mock) {
        fwrite(STDERR, "conformance: Node 18+ must be on the PATH to start the mock server\n");
        exit(1);
    }
    $proc = proc_open([$node, $mock, '--port', '0'], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => STDERR], $pipes);
    if (!is_resource($proc)) {
        exit(1);
    }
    while (($line = fgets($pipes[1])) !== false) {
        if (preg_match('/^CLIKGATE_MOCK_READY (.*)$/', trim($line), $m)) {
            $port = json_decode($m[1], true)['port'];

            return [$proc, "http://127.0.0.1:{$port}", $pipes];
        }
    }
    fwrite(STDERR, "conformance: the mock server exited before it was ready\n");
    exit(1);
}

function control(string $base, string $path, mixed $body = null): array
{
    $ch = curl_init("{$base}/__control{$path}");
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 60, CURLOPT_PROXY => '']);
    if (null !== $body) {
        curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION), CURLOPT_HTTPHEADER => ['content-type: application/json']]);
    }
    $out = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    if (!is_string($out) || 200 !== $status) {
        throw new RuntimeException("control {$path}: HTTP {$status} " . (is_string($out) ? $out : ''));
    }

    return json_decode($out, true, 512, JSON_THROW_ON_ERROR);
}

function decode(mixed $v): mixed
{
    if (!is_array($v)) {
        return $v;
    }
    if (1 === count($v) && !array_is_list($v)) {
        $k = array_key_first($v);
        $x = $v[$k];
        switch ($k) {
            case '$decimal': return (string) $x;
            case '$float': return is_string($x) ? ('NaN' === $x ? NAN : ('-Infinity' === $x ? -INF : INF)) : (float) $x;
            case '$bigint': return (int) $x;
            case '$datetime': return new DateTimeImmutable((string) $x);
            case '$bytes_base64': return base64_decode((string) $x, true);
        }
    }

    return array_map(decode(...), $v);
}

function serialiseError(Throwable $e): array
{
    if ($e instanceof ClikgateException) {
        return [
            'class' => Core::canonical($e),
            'code' => $e->getErrorCode(),
            'http_status' => $e->getHttpStatus(),
            'param' => $e->getParam(),
            'request_id' => $e->getRequestId(),
            'type' => $e->getErrorType(),
            'retry_after' => $e instanceof RateLimitException || $e instanceof ServerException ? $e->getRetryAfter() : null,
            'field' => $e instanceof PrivateModeFieldRejectedException ? $e->getField() : null,
            'index' => $e instanceof InvalidRequestException ? $e->getIndex() : null,
            'allowed' => $e instanceof InvalidRequestException ? $e->getAllowed() : null,
            'doc_url' => $e instanceof InvalidRequestException ? $e->getDocUrl() : null,
            'required_plan' => $e instanceof PermissionException ? $e->getRequiredPlan() : null,
            'limit' => $e instanceof PermissionException ? $e->getLimit() : null,
            'message' => $e->getMessage(),
        ] + ($e instanceof \Clikgate\Exception\MissingVariablesException ? ['names' => $e->getNames()] : []);
    }
    $short = substr((string) strrchr('\\' . $e::class, '\\'), 1);

    return ['class' => $short, 'code' => null, 'message' => $e->getMessage()];
}

const CAMEL = ['click_id' => 'clickId', 'is_first' => 'isFirst', 'occurred_at' => 'occurredAt', 'kept_by' => 'keptBy', 'browser_engine' => 'browserEngine', 'hashed_email' => 'hashedEmail', 'hashed_phone_e164' => 'hashedPhoneE164', 'hashed_phone_digits' => 'hashedPhoneDigits'];

function goalOptions(array $a): array
{
    $out = [];
    foreach ($a as $k => $v) {
        if ('key' === $k || 'goal' === $k || 'idempotency_key' === $k) {
            continue;
        }
        $out[CAMEL[$k] ?? $k] = 'provider' === $k ? asProvider($v) : $v;
    }

    return $out;
}

/** A known provider string becomes the Provider case (the enum path); others stay strings. */
function asProvider(mixed $v): mixed
{
    return is_string($v) ? (Provider::tryFrom($v) ?? $v) : $v;
}

const PAYMENT_CAMEL = ['amount_minor' => 'amountMinor', 'occurred_at' => 'occurredAt', 'click_id' => 'clickId', 'customer_id' => 'customerId'];

/** @return array{app_id: string, installation_id: string}|null */
function installationWire(?\Clikgate\Installation $i): ?array
{
    return null === $i ? null : ['app_id' => $i->appId, 'installation_id' => $i->installationId];
}

function paymentOptions(array $a): array
{
    $out = [];
    foreach ($a as $k => $v) {
        if ('idempotency_key' !== $k) {
            $out[PAYMENT_CAMEL[$k] ?? $k] = 'provider' === $k ? asProvider($v) : $v;
        }
    }

    return $out;
}

function helperOptions(array $a): array
{
    return array_filter(['goal' => $a['goal'] ?? null, 'clickId' => $a['click_id'] ?? null, 'customerId' => $a['customer_id'] ?? null], static fn($v) => null !== $v);
}

/** The helpers take an array or JSON text; any other JSON value goes as its JSON text. */
function helperInput(mixed $response): array|string
{
    return is_array($response) || is_string($response) ? $response : json_encode($response, JSON_THROW_ON_ERROR);
}

/** Drop null values (an option that wasn't given). */
function customerParams(array $p): array
{
    return nn(['customerId' => $p['customer_id'] ?? null, 'filters' => $p['filters'] ?? null, 'viewId' => $p['view_id'] ?? null, 'sort' => $p['sort'] ?? null, 'limit' => $p['limit'] ?? null, 'cursor' => $p['cursor'] ?? null]);
}

function nn(array $a): array
{
    return array_filter($a, static fn($v) => null !== $v);
}

/** Conformance snake_case keys to the PHP camelCase keys of `referralCodes`; keys present stay present (null too). */
function referralCodeParams(array $p): array
{
    $keys = [
        'program_id' => 'programId', 'owner' => 'owner', 'code' => 'code', 'generate' => 'generate', 'valid_from' => 'validFrom',
        'valid_until' => 'validUntil', 'max_uses' => 'maxUses', 'platforms' => 'platforms', 'countries' => 'countries', 'label' => 'label',
        'origin' => 'origin', 'status' => 'status', 'owner_type' => 'ownerType', 'referrer_id' => 'referrerId', 'partner_id' => 'partnerId',
        'q' => 'q', 'limit' => 'limit', 'starting_after' => 'startingAfter', 'ending_before' => 'endingBefore',
    ];
    $out = [];
    foreach ($keys as $wire => $option) {
        if (array_key_exists($wire, $p)) {
            $out[$option] = $p[$wire];
        }
    }
    if (is_array($out['owner'] ?? null)) {
        $owner = [];
        foreach (['type' => 'type', 'customer_id' => 'customerId', 'display_name' => 'displayName', 'referrer_id' => 'referrerId', 'partner_id' => 'partnerId', 'name' => 'name'] as $wire => $option) {
            if (array_key_exists($wire, $out['owner'])) {
                $owner[$option] = $out['owner'][$wire];
            }
        }
        $out['owner'] = $owner;
    }

    return $out;
}

function creatorParams(array $p): array
{
    $out = [];
    foreach ($p as $wire => $value) {
        $parts = explode('_', (string) $wire);
        $out[array_shift($parts) . implode('', array_map('ucfirst', $parts))] = $value;
    }

    return $out;
}

function referralParams(array $p): array
{
    return nn([
        'programId' => $p['program_id'] ?? null,
        'referrerId' => $p['referrer_id'] ?? null,
        'refereeCustomerId' => $p['referee_customer_id'] ?? null,
        'status' => $p['status'] ?? null,
        'from' => $p['from'] ?? null,
        'to' => $p['to'] ?? null,
        'limit' => $p['limit'] ?? null,
    ]);
}

function cookieOptions(array $a): array
{
    $o = [];
    foreach (['days', 'secure', 'domain'] as $k) {
        if (isset($a[$k])) {
            $o[$k] = $a[$k];
        }
    }

    return $o;
}

/**
 * The step's `consent` (SPEC 13.2), when present.
 *
 * @return array{consent?: bool}
 */
function consentOption(array $a): array
{
    return is_bool($a['consent'] ?? null) ? ['consent' => $a['consent']] : [];
}

/** JSON-ready: empty PHP arrays from JSON objects stay objects in the judge's eyes only if they were objects. */
/** Wire option names (`starting_after`, `version_id`) to the PHP option names (`startingAfter`, `versionId`). */
function listOptions(array $p): array
{
    $out = [];
    foreach ($p as $k => $v) {
        $out[lcfirst(str_replace('_', '', ucwords((string) $k, '_')))] = $v;
    }

    return $out;
}

function collect(iterable $items, array $a): array
{
    $out = [];
    foreach ($items as $item) {
        $out[] = $item;
        if (isset($a['max_items']) && count($out) >= $a['max_items']) {
            break;
        }
    }

    return ['items' => $out];
}

function pushParams(array $a): array
{
    return nn(['appId' => $a['app_id'] ?? null, 'observedAt' => $a['observed_at'] ?? null, 'provider' => $a['provider'] ?? null, 'checkRequestId' => $a['check_request_id'] ?? null]);
}

function canonical(mixed $v): mixed
{
    return $v;
}

/** What an application's function does in a `messages.poll` or `messages.webhook` step (SPEC 40.10). */
function act(?array $does): mixed
{
    usleep((int) ($does['delay_ms'] ?? 0) * 1000);
    if (isset($does['throw'])) {
        throw new RuntimeException($does['throw']);
    }
    if (isset($does['outcome'])) {
        $o = $does['outcome'];

        return new \Clikgate\Messages\SendOutcome($o['status'], $o['code'] ?? null, $o['retry_after_seconds'] ?? null);
    }

    return $does['return'] ?? null;
}

/** @return array<string, mixed> message.push.rich as wire JSON */
function richWire(\Clikgate\Messages\RichPush $r): array
{
    return [
        'design_id' => $r->designId, 'version' => $r->version, 'variant' => $r->variant, 'group' => $r->group, 'template' => $r->template,
        'android_data' => $r->androidData, 'values' => [] === $r->values ? new stdClass() : $r->values, 'expires_at' => $r->expiresAt,
    ];
}

/** @return array<string, mixed> a message as a send function got it, as wire JSON */
function messageWire(\Clikgate\Messages\Message $m): array
{
    $content = [];
    foreach (get_object_vars($m->{$m->channel}) as $k => $v) {
        $content[strtolower((string) preg_replace('/[A-Z]/', '_$0', $k))] = [] === $v ? new stdClass() : ($v instanceof \Clikgate\Messages\RichPush ? richWire($v) : $v);
    }

    return [
        'id' => $m->id, 'channel' => $m->channel, 'customer_id' => $m->customerId, 'livemode' => $m->livemode, 'flow_id' => $m->flowId,
        'step_id' => $m->stepId, 'purpose' => $m->purpose, 'expires_at' => $m->expiresAt, 'contact' => $m->contact, $m->channel => $content,
    ];
}

/** Registers the application a step describes, and notes what it gets. */
function messagesApp(Clikgate $client, array $a): stdClass
{
    $seen = new stdClass();
    $seen->sent = [];
    $seen->values_calls = [];
    if (array_key_exists('values', $a)) {
        $client->messages->onValues(static function (\Clikgate\Messages\ValuesRequest $r) use ($seen, $a): mixed {
            $seen->values_calls[] = ['customer_id' => $r->customerId, 'needed' => $r->needed, 'channel' => $r->channel];

            return act($a['values']);
        });
    }
    if (array_key_exists('contact', $a)) {
        $client->messages->onContact(static fn(): mixed => act($a['contact']));
    }
    foreach ($a['channels'] ?? [] as $channel) {
        $client->messages->onSend($channel, static function (\Clikgate\Messages\Message $m) use ($seen, $a): mixed {
            $seen->sent[] = messageWire($m);

            return act($a['send'] ?? null);
        });
    }

    return $seen;
}

/** The client's one worker: it remembers what it declared from one poll to the next. */
function messagesWorker(Clikgate $client): \Clikgate\Messages\Worker
{
    static $workers = null;
    $workers ??= new WeakMap();

    return $workers[$client] ??= $client->messages->worker();
}

function optOutItem(mixed $item): mixed
{
    if (!is_array($item)) {
        return $item;
    }
    $out = [];
    foreach ($item as $k => $v) {
        $out[['customer_id' => 'customerId', 'opted_out' => 'optedOut'][$k] ?? $k] = $v;
    }

    return $out;
}

function runCase(string $base, array $c): array
{
    $clock = new FakeClock($c['now_ms']);
    $logger = new CaptureLogger();
    $onError = [];
    $draw = 0;
    $rand = $c['random'] ?: [0.5];
    $cl = $c['client'];
    $options = [
        'baseUrl' => $cl['base_url'],
        'timeout' => $cl['timeout_ms'] / 1000,
        'maxRetries' => $cl['max_retries'],
        'sendMode' => $cl['send_mode'],
        'privateMode' => $cl['private_mode'],
        'batchSize' => $cl['batch_size'],
        'flushInterval' => $cl['flush_interval_ms'] / 1000,
        'maxQueueSize' => $cl['max_queue_size'],
        'shutdownHooks' => false,
        'logger' => $logger,
        'clock' => $clock,
        'random' => static function () use (&$draw, $rand): float {
            $r = $rand[$draw % count($rand)];
            ++$draw;

            return (float) $r;
        },
        'onError' => static function (ClikgateException $e, ErrorContext $ctx) use (&$onError): void {
            $onError[] = serialiseError($e) + ['events' => $ctx->events, 'dropped' => $ctx->dropped, 'operation' => $ctx->operation];
        },
    ];
    if (null !== $cl['api_key']) {
        $options['apiKey'] = $cl['api_key'];
    }
    if (null !== $cl['click_id_param']) {
        $options['clickIdParam'] = $cl['click_id_param'];
    }
    if (isset($cl['messages'])) {
        $options['messages'] = nn([
            'variableStyle' => $cl['messages']['variable_style'] ?? null,
            'valuesTimeout' => isset($cl['messages']['values_timeout_ms']) ? $cl['messages']['values_timeout_ms'] / 1000 : null,
        ]);
    }
    if (in_array('messages.poll', array_column($c['steps'], 'call'), true)) {
        $options['httpClient'] = new FreshConnections();
    }
    $outcome = static function (array $steps, ?array $constructError = null) use (&$onError, $c, $clock, $logger): array {
        return [
            'case_id' => $c['id'], 'language' => 'php', 'construct_error' => $constructError, 'steps' => $steps,
            'sleeps_ms' => $clock->sleeps, 'warnings' => $logger->warnings, 'logs' => $logger->logs, 'on_error' => $onError,
        ];
    };
    try {
        $client = new Clikgate($options);
    } catch (Throwable $e) {
        return control($base, '/finish', $outcome([], serialiseError($e)));
    }
    $steps = [];
    $clients = [$client];
    foreach ($c['steps'] as $step) {
        $a = decode($step['args'] ?? []);
        if ('new_process' === $step['call']) {
            $clients[] = $client = new Clikgate($options);
            $steps[] = ['result' => null];
            continue;
        }
        $ro = isset($a['idempotency_key']) ? ['idempotencyKey' => $a['idempotency_key']] : [];
        try {
            $result = match ($step['call']) {
                'client.mode' => ['value' => $client->mode],
                'goal' => (static function () use ($client, $a) {
                    $client->goal((string) ($a['key'] ?? ''), goalOptions($a));
                    return null;
                })(),
                'goals.send' => $client->goals->send((string) $a['key'], goalOptions($a), $ro),
                'goals.send_batch' => $client->goals->sendBatch(array_map(static fn(array $e): array => ['goal' => $e['goal'] ?? null] + goalOptions($e), $a['events'])),
                'goals.reverse' => $client->goals->reverse((string) $a['key'], (string) ($a['reference'] ?? ''), array_filter(['value' => $a['value'] ?? null, 'reason' => $a['reason'] ?? null], static fn($v) => null !== $v)),
                'flush' => ['value' => $client->flush(($a['timeout_ms'] ?? 10_000) / 1000)],
                'close' => ['value' => $client->close(($a['timeout_ms'] ?? 10_000) / 1000)],
                'advance_clock' => (static function () use ($clock, $a) {
                    $clock->now += $a['ms'];
                    return null;
                })(),
                'config.get' => $client->config(),
                'conversions.create' => $client->conversions->create($a['params'] ?? [], $ro),
                'conversions.reverse' => $client->conversions->reverse((string) $a['id'], $a['params'] ?? []),
                'links.create' => $client->links->create($a['params'] ?? [], $ro),
                'links.get' => $client->links->get((string) $a['id']),
                'links.update' => $client->links->update((string) $a['id'], $a['params'] ?? [], $ro),
                'links.list' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->links->list($a['params'] ?? []) as $link) {
                        $items[] = $link;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'links.list_page' => $client->links->listPage($a['params'] ?? []),
                'links.qr' => (static function () use ($client, $a): array {
                    $q = $a;
                    unset($q['id']);
                    $qr = $client->links->qr((string) $a['id'], $q);

                    return ['content_type' => $qr->contentType, 'bytes_length' => strlen($qr->data)];
                })(),
                'clicks.get' => $client->clicks->get((string) $a['id']),
                'webhooks.verify' => (static fn() => \Clikgate\Webhooks::verify($a['raw_body'], $a['header'] ?? null, (string) $a['secret'], (int) $a['tolerance'], (int) $a['now']))(),
                'webhooks.verify_any' => (static fn() => \Clikgate\Webhooks::verifyAny($a['raw_body'], $a['header'] ?? null, $a['secrets'], (int) $a['tolerance'], (int) $a['now']))(),
                'referrals.get_or_create_referrer' => $client->referrals->getOrCreateReferrer((string) $a['program_id'], nn(['customerId' => $a['customer_id'] ?? null, 'appId' => $a['app_id'] ?? null, 'displayName' => $a['display_name'] ?? null, 'code' => $a['code'] ?? null, 'externalCode' => $a['external_code'] ?? null]), $ro),
                'referrals.get_or_create_default_referrer' => $client->referrals->getOrCreateDefaultReferrer(nn(['customerId' => $a['customer_id'] ?? null, 'appId' => $a['app_id'] ?? null, 'displayName' => $a['display_name'] ?? null, 'code' => $a['code'] ?? null, 'externalCode' => $a['external_code'] ?? null]), $ro),
                'referrals.pause_program' => $client->referrals->pauseProgram((string) $a['id'], $ro),
                'referrals.resume_program' => $client->referrals->resumeProgram((string) $a['id'], $ro),
                'referrals.archive_program' => $client->referrals->archiveProgram((string) $a['id'], $ro),
                'referrals.restore_program' => $client->referrals->restoreProgram((string) $a['id'], $ro),
                'referrals.make_default_program' => $client->referrals->makeDefaultProgram((string) $a['id'], nn(['appId' => $a['app_id'] ?? null]), $ro),
                'referrals.get_referrer' => $client->referrals->getReferrer((string) $a['id']),
                'referrals.find_referrer' => $client->referrals->findReferrer((string) $a['program_id'], nn(['customerId' => $a['customer_id'] ?? null, 'code' => $a['code'] ?? null])),
                'referrals.get' => $client->referrals->get((string) $a['id']),
                'referrals.list' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->referrals->list(referralParams($a['params'] ?? [])) as $r) {
                        $items[] = $r;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'referrals.list_page' => $client->referrals->listPage(referralParams($a['params'] ?? [])),
                'referrals.qualify' => $client->referrals->qualify((string) $a['id'], ['reason' => (string) $a['reason']], $ro),
                'referrals.disqualify' => $client->referrals->disqualify((string) $a['id'], ['reason' => (string) $a['reason']], $ro),
                'referrals.complete_step' => $client->referrals->completeStep((string) $a['id'], nn(['goal' => $a['goal'] ?? null, 'occurredAt' => $a['occurred_at'] ?? null, 'value' => $a['value'] ?? null, 'currency' => $a['currency'] ?? null]), $ro),
                'referrals.import_referrers' => $client->referrals->importReferrers((string) $a['program_id'], array_map(static fn(array $r): array => nn(['customerId' => $r['customer_id'] ?? null, 'externalCode' => $r['external_code'] ?? null, 'displayName' => $r['display_name'] ?? null]), $a['rows'] ?? []), $ro),
                'referrals.block_referrer' => $client->referrals->blockReferrer((string) $a['id'], nn(['reason' => $a['reason'] ?? null]), $ro),
                'referrals.unblock_referrer' => $client->referrals->unblockReferrer((string) $a['id'], $ro),
                'referrals.update_referrer' => $client->referrals->updateReferrer((string) $a['id'], nn(['displayName' => $a['display_name'] ?? null, 'externalCode' => $a['external_code'] ?? null, 'attributes' => $a['attributes'] ?? null]), $ro),
                'privacy.create_request' => $client->privacy->createRequest(nn(['type' => $a['type'] ?? null, 'subjectType' => $a['subject_type'] ?? null, 'subjectId' => $a['subject_id'] ?? null, 'appId' => $a['app_id'] ?? null]), $ro),
                'privacy.get_request' => $client->privacy->getRequest((string) $a['id']),
                'links.archive' => $client->links->archive((string) $a['id']),
                'links.get_by_reference' => $client->links->getByReference((string) $a['reference']),
                'links.pause' => $client->links->pause((string) $a['id'], $ro),
                'links.resume' => $client->links->resume((string) $a['id'], $ro),
                'people.get' => $client->people->get((string) $a['id']),
                'people.set_label' => $client->people->setLabel((string) $a['id'], $a['label'] ?? null, $ro),
                'people.search' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->people->search((string) $a['q']) as $p) {
                        $items[] = $p;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'people.search_page' => $client->people->searchPage((string) $a['q'], nn(['cursor' => $a['cursor'] ?? null, 'limit' => $a['limit'] ?? null])),
                'installs.get_by_customer' => $client->installs->getByCustomer((string) $a['customer_id'], nn(['appId' => $a['app_id'] ?? null])),
                'installs.get_by_installation' => $client->installs->getByInstallation((string) $a['installation_id'], nn(['appId' => $a['app_id'] ?? null])),
                'codes.redeem' => $client->codes->redeem(nn(['externalId' => $a['external_id'] ?? null, 'code' => $a['code'] ?? null, 'channel' => $a['channel'] ?? null, 'appId' => $a['app_id'] ?? null, 'occurredAt' => $a['occurred_at'] ?? null, 'metadata' => $a['metadata'] ?? null, 'subject' => $a['subject'] ?? null, 'agentId' => $a['agent_id'] ?? null, 'location' => $a['location'] ?? null]), $ro),
                'customers.get' => $client->customers->get((string) $a['customer_id'], $ro),
                'customers.list' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->customers->list(customerParams($a['params'] ?? [])) as $c) {
                        $items[] = $c;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'customers.list_page' => $client->customers->listPage(customerParams($a['params'] ?? []), $ro),
                'customers.timeline' => $client->customers->timeline((string) $a['customer_id'], nn(['before' => $a['before'] ?? null, 'limit' => $a['limit'] ?? null]), $ro),
                'customers.set_attributes' => $client->customers->setAttributes((string) $a['customer_id'], $a['attributes'] ?? null, $ro),
                'customers.delete' => $client->customers->delete((string) $a['customer_id'], $ro),
                'customers.get_deletion' => $client->customers->getDeletion((string) $a['id']),
                'segments.list' => $client->segments->list(),
                'segments.get' => $client->segments->get((string) $a['id']),
                'segments.create' => $client->segments->create(nn(['name' => $a['name'] ?? null, 'rules' => $a['rules'] ?? null, 'description' => $a['description'] ?? null, 'kind' => $a['kind'] ?? null]), $ro),
                'segments.update' => $client->segments->update((string) $a['id'], array_intersect_key($a, ['name' => 1, 'description' => 1, 'rules' => 1]), $ro),
                'segments.delete' => (static function () use ($client, $a) {
                    $client->segments->delete((string) $a['id']);

                    return null;
                })(),
                'segments.members' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->segments->members((string) $a['id'], nn(['limit' => $a['limit'] ?? null])) as $m) {
                        $items[] = $m;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'segments.members_page' => $client->segments->membersPage((string) $a['id'], nn(['limit' => $a['limit'] ?? null, 'startingAfter' => $a['starting_after'] ?? null])),
                'segments.summary' => $client->segments->summary((string) $a['id']),
                'segments.add_members' => $client->segments->addMembers((string) $a['id'], $a['customer_ids'] ?? null, $ro),
                'segments.remove_members' => $client->segments->removeMembers((string) $a['id'], $a['customer_ids'] ?? null, $ro),
                'customers.set_tags' => $client->customers->setTags((string) $a['customer_id'], nn(['add' => $a['add'] ?? null, 'remove' => $a['remove'] ?? null]), $ro),
                'customers.export' => (static function () use ($client, $a, $ro): array {
                    $p = $a['params'] ?? [];

                    return ['value' => $client->customers->export(nn(['customerId' => $p['customer_id'] ?? null, 'filters' => $p['filters'] ?? null, 'viewId' => $p['view_id'] ?? null, 'columns' => $p['columns'] ?? null]), $ro)];
                })(),
                'question_answers.list' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->questionAnswers->list((string) $a['message_id'], nn(['questionId' => $a['question_id'] ?? null, 'limit' => $a['limit'] ?? null])) as $m) {
                        $items[] = $m;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'question_answers.list_page' => $client->questionAnswers->listPage((string) $a['message_id'], nn(['questionId' => $a['question_id'] ?? null, 'limit' => $a['limit'] ?? null, 'startingAfter' => $a['starting_after'] ?? null])),
                'question_answers.lookup' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->questionAnswers->lookup((string) $a['customer_id'], nn(['messageId' => $a['message_id'] ?? null, 'limit' => $a['limit'] ?? null])) as $m) {
                        $items[] = $m;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'question_answers.lookup_page' => $client->questionAnswers->lookupPage((string) $a['customer_id'], nn(['messageId' => $a['message_id'] ?? null, 'limit' => $a['limit'] ?? null, 'startingAfter' => $a['starting_after'] ?? null]), $ro),
                'customers.list_tags' => $client->customers->listTags(),
                'question_answers.summary' => $client->questionAnswers->summary((string) $a['message_id']),
                'question_answers.export' => ['value' => $client->questionAnswers->export((string) $a['message_id'])],
                'flows.list' => collect($client->flows->list(listOptions($a['params'] ?? [])), $a),
                'flows.list_page' => $client->flows->listPage(listOptions($a['params'] ?? [])),
                'flows.get' => $client->flows->get((string) $a['flow_id']),
                'flows.create' => $client->flows->create($a['params'] ?? [], $ro),
                'flows.update' => $client->flows->update((string) $a['flow_id'], $a['params'] ?? [], $ro),
                'flows.archive' => $client->flows->archive((string) $a['flow_id']),
                'flows.check' => $client->flows->check((string) $a['flow_id'], $a['params'] ?? [], $ro),
                'flows.publish' => $client->flows->publish((string) $a['flow_id'], $a['params'] ?? [], $ro),
                'flows.approve' => $client->flows->approve((string) $a['flow_id'], $ro),
                'flows.reject' => $client->flows->reject((string) $a['flow_id'], (string) $a['reason'], $ro),
                'flows.pause' => $client->flows->pause((string) $a['flow_id'], $ro),
                'flows.resume' => $client->flows->resume((string) $a['flow_id'], $ro),
                'flows.duplicate' => $client->flows->duplicate((string) $a['flow_id'], $ro),
                'flows.versions' => $client->flows->versions((string) $a['flow_id']),
                'flows.get_version' => $client->flows->getVersion((string) $a['flow_id'], (string) $a['version_id']),
                'flows.restore_version' => $client->flows->restoreVersion((string) $a['flow_id'], (string) $a['version_id'], $ro),
                'flows.add_people' => $client->flows->addPeople((string) $a['flow_id'], $a['customer_ids'] ?? null, $ro),
                'flows.add_segment' => $client->flows->addSegment((string) $a['flow_id'], (string) $a['segment_id'], $ro),
                'flows.remove_people' => $client->flows->removePeople((string) $a['flow_id'], $a['customer_ids'] ?? null, $ro),
                'flows.remove_everyone' => $client->flows->removeEveryone((string) $a['flow_id'], $ro),
                'flows.results' => $client->flows->results((string) $a['flow_id'], listOptions($a['params'] ?? [])),
                'flows.performance' => $client->flows->performance((string) $a['flow_id'], listOptions($a['params'] ?? [])),
                'flows.ab_tests' => $client->flows->abTests((string) $a['flow_id'], listOptions($a['params'] ?? [])),
                'flows.ab_test_breakdown' => $client->flows->abTestBreakdown((string) $a['flow_id'], (string) $a['step_id'], (string) $a['category'], options: listOptions($a['params'] ?? [])),
                'flows.pick_ab_test_winner' => $client->flows->pickAbTestWinner((string) $a['flow_id'], (string) $a['step_id'], (string) $a['path_key'], $ro),
                'flows.breakdown' => $client->flows->breakdown((string) $a['flow_id'], (string) $a['category'], listOptions($a['params'] ?? [])),
                'flows.export' => ['value' => $client->flows->export((string) $a['flow_id'], listOptions($a['params'] ?? []))],
                'website_messages.list' => collect($client->websiteMessages->list(listOptions($a['params'] ?? [])), $a),
                'website_messages.list_page' => $client->websiteMessages->listPage(listOptions($a['params'] ?? [])),
                'website_messages.get' => $client->websiteMessages->get((string) $a['message_id']),
                'website_messages.create' => $client->websiteMessages->create($a['params'] ?? [], $ro),
                'website_messages.update' => $client->websiteMessages->update((string) $a['message_id'], $a['params'] ?? [], $ro),
                'website_messages.archive' => $client->websiteMessages->archive((string) $a['message_id']),
                'website_messages.versions' => $client->websiteMessages->versions((string) $a['message_id']),
                'website_messages.checks' => $client->websiteMessages->checks((string) $a['message_id']),
                'website_messages.publish' => $client->websiteMessages->publish((string) $a['message_id'], $ro),
                'website_messages.approve' => $client->websiteMessages->approve((string) $a['message_id'], $ro),
                'website_messages.pause' => $client->websiteMessages->pause((string) $a['message_id'], $ro),
                'website_messages.end' => $client->websiteMessages->end((string) $a['message_id'], $ro),
                'website_messages.duplicate' => $client->websiteMessages->duplicate((string) $a['message_id'], $ro),
                'website_messages.reject' => $client->websiteMessages->reject((string) $a['message_id'], (string) $a['reason'], $ro),
                'website_messages.pick_winner' => $client->websiteMessages->pickWinner((string) $a['message_id'], (string) $a['variant'], $ro),
                'website_messages.results' => $client->websiteMessages->results((string) $a['message_id'], listOptions($a['params'] ?? [])),
                'website_messages.ab_breakdown' => $client->websiteMessages->abBreakdown((string) $a['message_id'], (string) $a['category'], listOptions($a['params'] ?? [])),
                'referral_codes.create' => $client->referralCodes->create(referralCodeParams($a['params'] ?? []), $ro),
                'referral_codes.list' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->referralCodes->list(referralCodeParams($a['params'] ?? [])) as $code) {
                        $items[] = $code;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'referral_codes.list_page' => $client->referralCodes->listPage(referralCodeParams($a['params'] ?? [])),
                'referral_codes.get' => $client->referralCodes->get((string) $a['code_id']),
                'referral_codes.update' => $client->referralCodes->update((string) $a['code_id'], referralCodeParams($a['params'] ?? []), $ro),
                'referral_codes.disable' => $client->referralCodes->disable((string) $a['code_id'], $ro),
                'referral_codes.enable' => $client->referralCodes->enable((string) $a['code_id'], $ro),
                'referral_codes.check' => $client->referralCodes->check((string) $a['code'], $ro),
                'referral_codes.suggest' => $client->referralCodes->suggest($ro),
                'creator_programme.list_earnings' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->creatorProgramme->listEarnings((string) $a['program_id'], creatorParams($a['params'] ?? [])) as $earning) {
                        $items[] = $earning;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'creator_programme.list_earnings_page' => $client->creatorProgramme->listEarningsPage((string) $a['program_id'], creatorParams($a['params'] ?? [])),
                'creator_programme.list_creators' => (static function () use ($client, $a): array {
                    $items = [];
                    foreach ($client->creatorProgramme->listCreators((string) $a['program_id'], creatorParams($a['params'] ?? [])) as $creator) {
                        $items[] = $creator;
                        if (isset($a['max_items']) && count($items) >= $a['max_items']) {
                            break;
                        }
                    }

                    return ['items' => $items];
                })(),
                'creator_programme.list_creators_page' => $client->creatorProgramme->listCreatorsPage((string) $a['program_id'], creatorParams($a['params'] ?? [])),
                'creator_programme.get_creator' => $client->creatorProgramme->getCreator((string) $a['program_id'], (string) $a['partner_id']),
                'creator_programme.add_creator' => $client->creatorProgramme->addCreator((string) $a['program_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.approve' => $client->creatorProgramme->approve((string) $a['program_id'], (string) $a['earning_id'], $ro),
                'creator_programme.reject' => $client->creatorProgramme->reject((string) $a['program_id'], (string) $a['earning_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.hold' => $client->creatorProgramme->hold((string) $a['program_id'], (string) $a['earning_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.reverse' => $client->creatorProgramme->reverse((string) $a['program_id'], (string) $a['earning_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.mark_delivered' => $client->creatorProgramme->markDelivered((string) $a['program_id'], (string) $a['earning_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.mark_delivery_failed' => $client->creatorProgramme->markDeliveryFailed((string) $a['program_id'], (string) $a['earning_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.retry_delivery' => $client->creatorProgramme->retryDelivery((string) $a['program_id'], (string) $a['earning_id'], $ro),
                'creator_programme.mark_given' => $client->creatorProgramme->markGiven((string) $a['program_id'], (string) $a['earning_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.link_user' => $client->creatorProgramme->linkUser((string) $a['program_id'], (string) $a['partner_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.unlink_user' => $client->creatorProgramme->unlinkUser((string) $a['program_id'], (string) $a['partner_id'], $ro),
                'creator_programme.add_statement_adjustment' => $client->creatorProgramme->addStatementAdjustment((string) $a['program_id'], (string) $a['partner_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.create_test_reward' => $client->creatorProgramme->createTestReward((string) $a['program_id'], $ro),
                'creator_programme.get_linked_user' => $client->creatorProgramme->getLinkedUser((string) $a['program_id'], (string) $a['partner_id'], $ro),
                'creator_programme.list_statement_adjustments' => $client->creatorProgramme->listStatementAdjustments((string) $a['program_id'], (string) $a['partner_id'], (string) $a['month'], $ro),
                'creator_programme.get_decision_settings' => $client->creatorProgramme->getDecisionSettings((string) $a['program_id'], $ro),
                'creator_programme.update_decision_settings' => $client->creatorProgramme->updateDecisionSettings((string) $a['program_id'], creatorParams($a['params'] ?? []), $ro),
                'creator_programme.get_milestones' => $client->creatorProgramme->getMilestones((string) $a['program_id'], $ro),
                'creator_programme.update_milestones' => $client->creatorProgramme->updateMilestones((string) $a['program_id'], $a['milestones'] ?? null, $ro),
                'creator_programme.reason_codes' => ['reject' => \Clikgate\Enum\RejectReason::all(), 'delivery_failed' => \Clikgate\Enum\DeliveryFailReason::all()],
                'discount_code_lists.list' => $client->discountCodeLists->list(),
                'discount_code_lists.get' => $client->discountCodeLists->get((string) $a['list_id']),
                'discount_code_lists.create' => $client->discountCodeLists->create($a['params'] ?? [], $ro),
                'discount_code_lists.update' => $client->discountCodeLists->update((string) $a['list_id'], $a['params'] ?? [], $ro),
                'discount_code_lists.delete' => (static function () use ($client, $a) {
                    $client->discountCodeLists->delete((string) $a['list_id']);

                    return null;
                })(),
                'discount_code_lists.add_codes' => $client->discountCodeLists->addCodes((string) $a['list_id'], $a['codes'] ?? null, $ro),
                'customer_imports.import_rows' => $client->customerImports->importRows($a['rows'] ?? null, $ro),
                'customer_imports.list' => $client->customerImports->list(),
                'customer_imports.get' => $client->customerImports->get((string) $a['import_id']),
                'webhooks.typed' => (static function () use ($a) {
                    $event = \Clikgate\Webhooks::verify($a['raw_body'], $a['header'] ?? null, (string) $a['secret'], (int) $a['tolerance'], (int) $a['now']);

                    return match ($a['as']) {
                        'referral' => $event->asReferral(),
                        'referrer' => $event->asReferrer(),
                        'goal_event' => $event->asGoalEvent(),
                        'install' => $event->asInstall(),
                        'payment' => $event->asPayment(),
                        'conversion' => $event->asConversion(),
                        'device_change' => $event->asDeviceChange(),
                        'already_referred' => $event->asAlreadyReferred(),
                        'customer_status_change' => $event->asCustomerStatusChange(),
                        'segment_membership' => $event->asSegmentMembership(),
                        'flow_entry' => $event->asFlowEntry(),
                        'flow_conversion' => $event->asFlowConversion(),
                        'flow_step_failure' => $event->asFlowStepFailure(),
                        'flow_action' => $event->asFlowAction(),
                        'uninstall_check_request' => $event->asUninstallCheckRequest(),
                        'push_credential' => $event->asPushCredential(),
                        'send_request_failure' => $event->asSendRequestFailure(),
                        'creator_reward' => $event->asCreatorReward(),
                        'creator_commission' => $event->asCreatorCommission(),
                        'creator' => $event->asCreator(),
                        'creator_user_link' => $event->asCreatorUserLink(),
                        'creator_milestone' => $event->asCreatorMilestone(),
                    };
                })(),
                'webhooks.event_types' => (static function (): array {
                    $values = \Clikgate\Enum\EventType::all();
                    sort($values, SORT_STRING);

                    return ['value' => $values];
                })(),
                'installations.report_uninstalled' => $client->installations->reportUninstalled((string) $a['installation_id'], pushParams($a), $ro),
                'installations.report_still_installed' => $client->installations->reportStillInstalled((string) $a['installation_id'], pushParams($a), $ro),
                'installations.report_no_push_token' => $client->installations->reportNoPushToken((string) $a['installation_id'], nn(['appId' => $a['app_id'] ?? null, 'observedAt' => $a['observed_at'] ?? null, 'checkRequestId' => $a['check_request_id'] ?? null]), $ro),
                'installations.report_push_results' => $client->installations->reportPushResults(array_map(static fn(array $i): array => pushParams($i) + nn(['installationId' => $i['installation_id'] ?? null, 'result' => $i['result'] ?? null]), $a['items'] ?? []), $ro),
                'installations.get_check_request' => $client->installations->getCheckRequest((string) $a['request_id']),
                'installations.get_uninstall_tracking' => $client->installations->getUninstallTracking((string) $a['app_id'], $ro),
                'installations.update_uninstall_tracking' => $client->installations->updateUninstallTracking((string) $a['app_id'], nn(['enabled' => $a['enabled'] ?? null, 'serverReports' => $a['server_reports'] ?? null, 'serverCheckRequests' => $a['server_check_requests'] ?? null, 'clikgatePush' => $a['clikgate_push'] ?? null]), $ro),
                'push.get_sending_status' => $client->push->getSendingStatus((string) $a['app_id'], $ro),
                'push.update_sending' => $client->push->updateSending((string) $a['app_id'], nn(['clikgateSends' => $a['clikgate_sends'] ?? null]), $ro),
                'push.set_apns_credentials' => $client->push->setApnsCredentials((string) $a['app_id'], nn(['keyId' => $a['key_id'] ?? null, 'teamId' => $a['team_id'] ?? null, 'topic' => $a['topic'] ?? null, 'p8' => $a['p8'] ?? null, 'environment' => $a['environment'] ?? null]), $ro),
                'push.set_fcm_credentials' => $client->push->setFcmCredentials((string) $a['app_id'], nn(['projectId' => $a['project_id'] ?? null, 'serviceAccountJson' => $a['service_account_json'] ?? null]), $ro),
                'push.list_credentials' => $client->push->listCredentials((string) $a['app_id'], $ro),
                'push.delete_credentials' => (static function () use ($client, $a, $ro) {
                    $client->push->deleteCredentials((string) $a['app_id'], (string) $a['provider'], $ro);

                    return null;
                })(),
                'push.test_credentials' => $client->push->testCredentials((string) $a['app_id'], nn(['provider' => $a['provider'] ?? null, 'token' => $a['token'] ?? null, 'validateOnly' => $a['validate_only'] ?? null]), $ro),
                'flows.push_results' => $client->flows->pushResults((string) $a['flow_id'], nn(['stepId' => $a['step_id'] ?? null]), $ro),
                'installations.push_result_from_apns' => ['value' => \Clikgate\Installations::pushResultFromApns((int) $a['status'], $a['body'] ?? null)],
                'installations.push_result_from_fcm' => ['value' => \Clikgate\Installations::pushResultFromFcm($a['error'] ?? null)],
                'carts.report_events' => $client->carts->reportEvents(nn([
                    'customerId' => $a['customer_id'] ?? null,
                    'clickId' => $a['click_id'] ?? null,
                    'consent' => $a['consent'] ?? null,
                    'events' => array_map(static fn(array $e): array => nn([
                        'eventId' => $e['event_id'] ?? null,
                        'type' => $e['type'] ?? null,
                        'productId' => $e['product_id'] ?? null,
                        'quantity' => $e['quantity'] ?? null,
                        'unitAmountMinor' => $e['unit_amount_minor'] ?? null,
                        'currency' => $e['currency'] ?? null,
                        'occurredAt' => $e['occurred_at'] ?? null,
                    ]), $a['events'] ?? []),
                ]), $ro),
                'installations.parse_header' => ['value' => installationWire(\Clikgate\Installation::parseHeader($a['value'] ?? null))],
                'installations.from_request' => ['value' => installationWire(\Clikgate\Installation::fromRequest(['headers' => $a['request']['headers'] ?? []]))],
                'click_ids.is_valid' => ['value' => $client->clickIds->isValid($a['id'] ?? null)],
                'click_ids.from_request' => ['value' => $client->clickIds->fromRequest(['url' => $a['request']['url'], 'headers' => $a['request']['headers'] ?? []], consentOption($a))],
                'click_ids.cookie_header' => ['value' => $client->clickIds->cookieHeader((string) $a['id'], cookieOptions($a))],
                'click_ids.persist' => (static function () use ($client, $a): array {
                    $lines = array_map(static fn(string $v): string => "Set-Cookie: {$v}", $a['existing_set_cookie'] ?? []);
                    $lines = $client->clickIds->persist($lines, (string) $a['id'], cookieOptions($a) + consentOption($a));

                    return ['set_cookie' => array_map(static fn(string $l): string => substr($l, strlen('Set-Cookie: ')), $lines)];
                })(),
                'click_ids.from_payment_metadata' => ['value' => $client->clickIds->fromPaymentMetadata($a['payload'] ?? null)],
                'click_ids.context' => (static function () use ($client, $a): array {
                    $c = $client->clickIds->context(['url' => $a['request']['url'], 'headers' => $a['request']['headers'] ?? []], consentOption($a));

                    return ['click_id' => $c['clickId'], 'kept_by' => $c['keptBy'], 'browser_engine' => $c['browserEngine'], 'platform' => $c['platform']];
                })(),
                'click_ids.keep' => (static function () use ($client, $a): array {
                    $r = $a['request'];
                    $factory = new \Nyholm\Psr7\Factory\Psr17Factory();
                    $request = new \Nyholm\Psr7\ServerRequest((string) $r['method'], (string) $r['url'], (array) ($r['headers'] ?? []), (string) ($r['body'] ?? ''));
                    $response = $client->clickIds->keepRoute(cookieOptions($a), $factory)->handle($request);
                    $out = [
                        'status' => $response->getStatusCode(),
                        'cache_control' => $response->getHeaderLine('Cache-Control'),
                        'set_cookie' => $response->getHeader('Set-Cookie'),
                        'body' => (string) $response->getBody(),
                        'location' => $response->hasHeader('Location') ? $response->getHeaderLine('Location') : null,
                    ];
                    if ($response->hasHeader('Allow')) {
                        $out['allow'] = $response->getHeaderLine('Allow');
                    }

                    return $out;
                })(),
                'identify_user' => $client->identifyUser(array_filter([
                    'clickId' => $a['click_id'] ?? null,
                    'installation' => is_array($a['installation'] ?? null) ? new \Clikgate\Installation((string) ($a['installation']['app_id'] ?? ''), (string) ($a['installation']['installation_id'] ?? '')) : ($a['installation'] ?? null),
                    'appId' => $a['app_id'] ?? null,
                    'installationId' => $a['installation_id'] ?? null,
                    'customerId' => $a['customer_id'] ?? null,
                    'label' => $a['label'] ?? null,
                ], static fn($v) => null !== $v), $ro),
                'payments.confirm' => $client->payments->confirm(paymentOptions($a), $ro),
                'payments.from' => (static function () use ($client, $a) {
                    $method = 'from' . ucfirst((string) $a['gateway']);

                    return $client->payments->{$method}(helperInput($a['response'] ?? null), helperOptions($a));
                })(),
                'payments.build' => (static function () use ($client, $a): array {
                    $method = 'buildFrom' . ucfirst((string) $a['gateway']);

                    return ['value' => $client->payments->{$method}(helperInput($a['response'] ?? null), helperOptions($a))];
                })(),
                'money.format' => ['value' => Money::formatValue($a['value'] ?? null)],
                'hash_for_ads' => (static function () use ($a): array {
                    $out = [];
                    foreach (HashForAds::hash($a['email'] ?? null, $a['phone'] ?? null) as $option => $v) {
                        $out[HashForAds::FIELDS[$option]] = $v;
                    }

                    return $out;
                })(),
                'messages.fill' => ['value' => $client->messages->fill($a['content'], $a['values'] ?? null, array_intersect_key($a, ['format' => 1, 'variables' => 1, 'style' => 1]))],
                'messages.set_variables' => (static function () use ($client, $a) {
                    $client->messages->setVariables($a['variables']);
                    return null;
                })(),
                'messages.declare' => $client->messages->declare(),
                'messages.opt_out' => $client->messages->optOut((string) ($a['customer_id'] ?? ''), (string) ($a['channel'] ?? ''), ['at' => $a['at'] ?? null]),
                'messages.opt_in' => $client->messages->optIn((string) ($a['customer_id'] ?? ''), (string) ($a['channel'] ?? ''), ['at' => $a['at'] ?? null]),
                'messages.report_opt_outs' => $client->messages->reportOptOuts(array_map(optOutItem(...), $a['opt_outs'])),
                'messages.get_opt_outs' => $client->messages->getOptOuts((string) ($a['customer_id'] ?? '')),
                'messages.report_delivery' => $client->messages->reportDelivery($a['reports']),
                'messages.start' => $client->messages->start((string) ($a['id'] ?? ''), (string) ($a['lease_id'] ?? ''), $a['attempt_id'] ?? null),
                'messages.result' => $client->messages->result((string) ($a['id'] ?? ''), (string) ($a['lease_id'] ?? ''), new \Clikgate\Messages\SendOutcome((string) ($a['status'] ?? ''), $a['code'] ?? null, $a['retry_after_seconds'] ?? null), $a['attempt_id'] ?? null),
                'messages.poll' => (static function () use ($client, $a): stdClass {
                    $seen = messagesApp($client, $a);
                    messagesWorker($client)->pollOnce();

                    return $seen;
                })(),
                'messages.webhook' => (static function () use ($client, $a): array {
                    $seen = messagesApp($client, $a);
                    $answer = $client->messages->route($a['secret'] ?? '')->handle($a['method'] ?? 'POST', $a['headers'] ?? [], $a['raw_body']);

                    return ['status' => $answer->status, 'body' => '' === $answer->body ? null : json_decode($answer->body, true)] + (array) $seen;
                })(),
                default => throw new RuntimeException("runner: unknown call {$step['call']}"),
            };
            $steps[] = ['result' => $result];
        } catch (Throwable $e) {
            $steps[] = ['error' => serialiseError($e)];
        }
    }
    $verdict = control($base, '/finish', $outcome($steps));
    foreach ($clients as $client) {
        $client->close(1.0);
    }

    return $verdict;
}

[$proc, $base, $pipes] = startMock();
$passed = $failed = 0;
try {
    $cases = control($base, '/cases?language=php')['cases'];
    foreach ($cases as $c) {
        if (null !== $filter && !str_contains($c['id'], $filter)) {
            continue;
        }
        $started = control($base, '/start', ['case_id' => $c['id']]);
        $verdict = runCase($base, $started);
        if ($verdict['ok']) {
            ++$passed;
            if ($verbose) {
                echo "ok   {$c['id']}\n";
            }
        } else {
            ++$failed;
            echo "FAIL {$c['id']}: {$c['description']}\n  - " . implode("\n  - ", $verdict['failures']) . "\n";
        }
    }
} finally {
    proc_terminate($proc);
}
$total = $passed + $failed;
echo "\nconformance (php): {$passed} passed, {$failed} failed, {$total} total\n";
exit($failed > 0 || 0 === $passed ? 1 : 0);
