<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Connectors\Connector;
use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Exception\ErrorMapper;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\MissingVariablesException;
use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\EmailMessage;
use Clikgate\Messages\Filler;
use Clikgate\Messages\MessagesRoute;
use Clikgate\Messages\PushMessage;
use Clikgate\Messages\RequestHandler;
use Clikgate\Messages\SendOutcome;
use Clikgate\Messages\SendRequest;
use Clikgate\Messages\SmsMessage;
use Clikgate\Messages\ValuesRequest;
use Clikgate\Messages\Variable;
use Clikgate\Messages\Worker;
use Clikgate\Model\MessageOptOutStatus;
use Clikgate\Model\MessageReportResult;
use Clikgate\Model\SendRequestState;
use Clikgate\Model\SendServer;
use Clikgate\Model\WebhookEvent;
use Clikgate\Signing\Bytes;
use Clikgate\Signing\RouteResponse;
use Clikgate\Signing\Rules;
use Psr\Http\Message\ResponseFactoryInterface;

/**
 * Messages your own server sends for a flow: `$clikgate->messages` (API key scope `messages:send`). A flow's email
 * and SMS steps ask this server to send, and its push step can, when you don't want Clikgate to hold your push keys; the
 * SDK fills your variables here, finds the contact here, calls your send function and answers with a fixed word. An address, a phone number, a name or a filled value never goes to Clikgate.
 *
 * ```php
 * // clikgate-messages.php, run by vendor/bin/clikgate-messages
 * $clikgate = new \Clikgate\Clikgate();
 * $clikgate->messages
 *     ->setVariables([['name' => 'first_name', 'description' => "The customer's first name"]])
 *     ->onValues(fn(ValuesRequest $request) => ['first_name' => $users->find($request->customerId)?->firstName])
 *     ->onContact(fn(ContactRequest $request) => $users->find($request->customerId)?->email)
 *     ->onSend('email', function (EmailMessage $message) use ($mailer) {
 *         $answer = $mailer->send($message->contact, $message->email->subject, $message->email->html, $message->email->headers);
 *         if (429 === $answer->status) {
 *             return SendOutcome::retry('rate_limited');
 *         }
 *     });
 *
 * return $clikgate;
 * ```
 *
 * @phpstan-type MessageVariable array{name: string, description?: ?string}
 * @phpstan-type FillVariable array{name: string, source?: string, kind?: string, fallback?: ?string, value?: mixed}
 * @phpstan-type OptOutItem array{customerId: string, channel: string, optedOut?: ?bool, at?: \DateTimeInterface|string|null}
 * @phpstan-type DeliveryReport array{id: string, status: string, at?: \DateTimeInterface|string|null}
 */
final class Messages
{
    /** The options of `['messages' => […]]`. */
    public const OPTIONS = ['variableStyle', 'valuesTimeout', 'sendTimeout', 'concurrency'];

    private const MAX_VARIABLES = 200;
    private const MAX_ITEMS = 500;
    /** How many of each list of domains Clikgate is told. */
    private const MAX_DOMAINS = 200;
    private const MAX_NAME = 41;
    private const MAX_DESCRIPTION = 120;
    /** The most a lease answer may hold, in bytes. */
    private const MAX_LEASE_BYTES = 8_388_608;
    /** Clikgate waits 10 seconds for the webhook route: an answer that took longer than this is also sent through the API. */
    private const LATE_ANSWER = 8.0;

    private readonly string $style;
    private readonly int $concurrency;
    private readonly RequestHandler $handler;
    /** @var \Closure(): ?Rules */
    private readonly \Closure $rules;
    /** @var \Closure(): float */
    private readonly \Closure $timer;
    /** @var list<array{name: string, description?: string}> */
    private array $variables = [];
    private int $revision = 0;
    private ?string $workerId = null;

    /**
     * @internal made by {@see Clikgate}
     *
     * @param array<array-key, mixed>       $options
     * @param \Closure(): ?Rules            $rules the text rules of message signing; null when it is off or in automatic mode
     * @param (\Closure(): float)|null      $timer tests only: seconds that only go forward
     *
     * @throws ConfigurationException
     */
    public function __construct(array $options, private readonly Core $core, bool $livemode, \Closure $rules, ?\Closure $timer = null)
    {
        foreach (array_keys($options) as $name) {
            if (!\in_array($name, self::OPTIONS, true)) {
                throw self::invalid(\sprintf('Unknown messages option "%s". Known: %s.', $name, implode(', ', self::OPTIONS)));
            }
        }
        $style = $options['variableStyle'] ?? '{{ }}';
        if (!\is_string($style) || !Filler::isStyle($style)) {
            throw self::invalid("messages.variableStyle must be '{{ }}', '{ }', '*| |*' or '% %'.");
        }
        $this->style = $style;
        $concurrency = $options['concurrency'] ?? 5;
        if (!\is_int($concurrency) || $concurrency < 1 || $concurrency > 20) {
            throw self::invalid('messages.concurrency must be a whole number from 1 to 20.');
        }
        $this->concurrency = $concurrency;
        $this->timer = $timer ?? static fn(): float => hrtime(true) / 1e9;
        $this->rules = $rules;
        $this->handler = new RequestHandler(
            $livemode,
            $core->requester->clock,
            $core->logger,
            self::seconds($options, 'valuesTimeout', 2.0, 30.0),
            self::seconds($options, 'sendTimeout', 60.0, 600.0),
            $rules,
            static function (string $id, string $leaseId, string $attemptId) use ($core): void {
                // The answer's status is all that counts here, so a body nobody can read doesn't undo a start
                $core->requester->send(self::call($id, 'start', ['lease_id' => $leaseId, 'attempt_id' => $attemptId]));
            },
            $this->timer,
        );
    }

    private static function invalid(string $message): ConfigurationException
    {
        return new ConfigurationException($message, 'invalid_option', param: 'messages');
    }

    /** @param array<array-key, mixed> $options */
    private static function seconds(array $options, string $name, float $default, float $max): float
    {
        $value = $options[$name] ?? $default;
        if ((!\is_int($value) && !\is_float($value)) || !($value > 0) || $value > $max) {
            throw self::invalid("messages.{$name} must be more than 0 and at most {$max} seconds.");
        }

        return (float) $value;
    }

    // YOUR FUNCTIONS

    /**
     * The variables this server fills, so your team can use them in messages: names and what they are, never a value. The
     * worker tells Clikgate; with the webhook route alone, call {@see declare()} once per deployment.
     *
     * ```php
     * $clikgate->messages->setVariables([['name' => 'first_name', 'description' => "The customer's first name"]]);
     * ```
     *
     * @param list<MessageVariable>|array<mixed, mixed> $variables at most 200
     */
    public function setVariables(array $variables): self
    {
        if (!array_is_list($variables) || \count($variables) > self::MAX_VARIABLES) {
            throw ErrorMapper::local('invalid_argument', \sprintf('Give a list of at most %d variables.', self::MAX_VARIABLES), 'variables');
        }
        $read = [];
        foreach ($variables as $item) {
            $name = \is_array($item) ? ($item['name'] ?? null) : null;
            $description = \is_array($item) ? ($item['description'] ?? '') : null;
            if (!\is_string($name) || '' === $name || !Bytes::isUtf8($name) || !\is_string($description) || !Bytes::isUtf8($description)) {
                throw ErrorMapper::local('invalid_argument', 'Each variable needs a name; its description is a text.', 'variables');
            }
            // Nothing but the two: a value next to them must never leave this server
            $read[] = ['name' => Bytes::firstCodePoints($name, self::MAX_NAME)] + ('' === $description ? [] : ['description' => Bytes::firstCodePoints($description, self::MAX_DESCRIPTION)]);
        }
        $this->variables = $read;
        ++$this->revision;

        return $this;
    }

    /**
     * Gives the values of the variables a message needs, by name: texts and whole numbers. It may take 2 seconds
     * (`valuesTimeout`). A name that is missing takes the fallback your team wrote; without one, the message isn't sent.
     *
     * ```php
     * $clikgate->messages->onValues(fn(ValuesRequest $request) => ['first_name' => $user->firstName, 'unsubscribe_url' => stopLink($request->customerId)]);
     * ```
     *
     * @param callable(ValuesRequest): (iterable<string, mixed>|null) $fn
     */
    public function onValues(callable $fn): self
    {
        $this->handler->values = \Closure::fromCallable($fn);

        return $this;
    }

    /**
     * Finds where the message goes: what it returns is `$message->contact` in your send function. Nothing (or an empty
     * text or list) means the customer has none; an outcome (`SendOutcome::skipped('opted_out')`) ends the message with it.
     * Optional: your send function can look it up itself with `$message->customerId`.
     *
     * ```php
     * $clikgate->messages->onContact(fn(ContactRequest $request) => 'email' === $request->channel ? $user->email : $user->phone);
     * ```
     *
     * @param callable(ContactRequest): mixed $fn
     */
    public function onContact(callable $fn): self
    {
        $this->handler->contact = \Closure::fromCallable($fn);

        return $this;
    }

    /**
     * Your send function for a channel: it sends one message through your provider, and returns a {@see SendOutcome} or
     * nothing for `accepted`. Return `SendOutcome::retry(…)` only when it is certain that nothing was sent. Throwing, or
     * taking longer than `sendTimeout`, means `failed`, never a second try: the provider may have taken the message.
     *
     * Returning `false` is `failed` too. Anything else it returns counts as `accepted`. {@see Connectors} has ready-made ones.
     *
     * ```php
     * $clikgate->messages->onSend('sms', function (SmsMessage $message) use ($sms): void {
     *     $sms->send($message->contact, $message->sms->text);
     * });
     * ```
     *
     * @param string                                                                                  $channel `email`, `sms` or `push`
     * @param (callable(EmailMessage): mixed)|(callable(SmsMessage): mixed)|(callable(PushMessage): mixed) $fn
     */
    public function onSend(string $channel, callable $fn): self
    {
        self::requireChannel($channel);
        if ($fn instanceof Connector && $fn->channel !== $channel) {
            throw ErrorMapper::local('invalid_argument', "The connector {$fn->name} sends {$fn->channel} messages, not {$channel}.", 'channel');
        }
        if (!isset($this->handler->senders[$channel])) {
            ++$this->revision;
        }
        $this->handler->senders[$channel] = \Closure::fromCallable($fn);

        return $this;
    }

    // THE CONNECTION

    /**
     * The outgoing connection's worker: this server asks Clikgate for messages to send, with no route and no open port.
     * `vendor/bin/clikgate-messages` and `php artisan clikgate:messages` run it; call {@see Worker::run()} to loop in a
     * script of your own, or {@see Worker::pollOnce()} from your own scheduler. One worker sends its messages one after
     * another; run several for more at the same time. It is a process of its own, next to the message signing worker.
     *
     * @param int $waitSeconds how long one poll may wait for a message (0 to 25)
     */
    public function worker(int $waitSeconds = 25): Worker
    {
        if ([] === $this->handler->senders) {
            throw new ConfigurationException("Nothing to send with: set a send function first, with \$clikgate->messages->onSend('email', …).", 'messages_no_sender', param: 'messages');
        }

        return new Worker(
            max(0, min(25, $waitSeconds)),
            $this->concurrency,
            $this->core->requester->clock,
            $this->core->logger,
            fn(): int => $this->revision,
            $this->channels(...),
            function (string $workerId): void {
                $this->declareAs($workerId, ['maxRetries' => 0]);
            },
            function (array $body, float $timeout): string {
                // One attempt, never longer than it asked to wait and a little more, and never read past its bound
                $request = (new ApiRequest('POST', '/v1/send-requests/lease'))->withBody($body)->withOptions(['maxRetries' => 0, 'timeout' => $timeout]);
                $request->maxBytes = self::MAX_LEASE_BYTES;

                return $this->core->requester->send($request)->body;
            },
            function (#[\SensitiveParameter] string $leaseId, #[\SensitiveParameter] mixed $request): void {
                $attemptId = self::attemptId();
                $outcome = $this->handler->handle($leaseId, $request, $attemptId)->outcome;
                if (null !== $outcome) {
                    $this->sendResult((string) SendRequest::idOf($request), $leaseId, $attemptId, $outcome);
                }
            },
        );
    }

    /** @return list<string> */
    private function channels(): array
    {
        return array_values(array_filter(SendRequest::CHANNELS, fn(string $channel): bool => isset($this->handler->senders[$channel])));
    }

    /**
     * Sends what became of a request. Never throws.
     *
     * @param array{status: string, code?: string, retry_after_seconds?: int} $outcome
     */
    private function sendResult(string $id, #[\SensitiveParameter] string $leaseId, string $attemptId, array $outcome): void
    {
        $shown = SendRequest::shownId($id);
        try {
            $this->core->requester->send(self::call($id, 'result', ['lease_id' => $leaseId, 'attempt_id' => $attemptId] + $outcome));
        } catch (\Throwable $e) {
            $code = $e instanceof ClikgateException ? $e->getErrorCode() : 'error';
            if ($e instanceof ClikgateException && 409 === $e->getHttpStatus()) {
                $this->core->logger->debug("Clikgate messages: the result of {$shown} wasn't needed ({$code})", ['clikgate_code' => 'messages_result_not_needed', 'request_id' => $shown]);
            } else {
                $this->core->logger->error("Clikgate messages: the result of {$shown} ({$outcome['status']}) could not be sent ({$code})", ['clikgate_code' => 'messages_result_failed', 'request_id' => $shown]);
            }
        }
    }

    private static function attemptId(): string
    {
        return bin2hex(random_bytes(16));
    }

    /** @param array<string, mixed> $body */
    private static function call(string $id, string $action, #[\SensitiveParameter] array $body): ApiRequest
    {
        return (new ApiRequest('POST', '/v1/send-requests/' . Requester::encodePathSegment($id) . '/' . $action))->withBody($body);
    }

    /**
     * Tells Clikgate which variables this server fills, how they are written and which channels it sends. The worker does
     * this by itself; a server that only uses the webhook route calls it once per deployment.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function declare(array $requestOptions = []): SendServer
    {
        return $this->declareAs($this->workerId ??= bin2hex(random_bytes(16)), $requestOptions);
    }

    /** @param array<string, mixed> $requestOptions */
    private function declareAs(string $workerId, array $requestOptions): SendServer
    {
        $body = [
            'protocol' => 1,
            'worker_id' => $workerId,
            'sdk' => ['name' => 'php', 'version' => Version::VERSION],
            'variable_style' => $this->style,
            'channels' => $this->channels(),
            'variables' => $this->variables,
        ];
        // The settings are read first: when they can't be, nothing is said at all
        $rules = ($this->rules)();
        if (null !== $rules) {
            // The hosts this server sends links to, so that Clikgate refuses others when the flow is published
            $body['link_rules'] = ['domains' => self::patterns($rules->domains), 'link_domains' => self::patterns($rules->linkDomains)];
        }
        [, $data] = $this->core->requester->request((new ApiRequest('POST', '/v1/send-requests/server'))->withBody($body)->withOptions($requestOptions));
        $server = new SendServer(Links::arr($data));
        if ([] !== $server->refused) {
            $shown = \array_map(static function (array $item): string {
                // A name that isn't one can be anything, an address included
                return (Filler::isName($item['name']) ? $item['name'] : '(not a name)') . ': ' . self::shownCode($item['code']);
            }, \array_slice($server->refused, 0, 20));
            $this->core->logger->warning(\sprintf("Clikgate messages: %d of the variables weren't taken (%s)", \count($server->refused), implode(', ', $shown)), ['clikgate_code' => 'messages_variable_refused']);
        }

        return $server;
    }

    /**
     * @param list<array{host: string, subdomains: bool}> $items
     *
     * @return list<string>
     */
    private static function patterns(array $items): array
    {
        return \array_map(static fn(array $item): string => ($item['subdomains'] ? '*.' : '') . $item['host'], \array_slice($items, 0, self::MAX_DOMAINS));
    }

    private static function shownCode(string $code): string
    {
        return 1 === preg_match('/\A[a-z0-9_]{1,60}\z/', $code) ? $code : 'refused';
    }

    // THE WEBHOOK ROUTE

    /**
     * The webhook route as a PSR-15 request handler, for backends that can't run a worker (serverless). Add a webhook
     * endpoint for `send_request.created` with this address; its secret is `$secret` (one, or a list during a change of
     * secrets), or `CLIKGATE_WEBHOOK_SECRET`. Clikgate waits 10 seconds for the answer. Needs `psr/http-server-handler`.
     *
     * ```php
     * $app->post('/clikgate/messages', $clikgate->messages->handler());
     * ```
     *
     * @param string|list<string>|null $secret
     */
    public function handler(#[\SensitiveParameter] string|array|null $secret = null, ?ResponseFactoryInterface $responseFactory = null): Psr15\MessagesHandler
    {
        return new Psr15\MessagesHandler($this->route($secret), $responseFactory);
    }

    /**
     * The framework-neutral webhook route: `handle($method, $headers, $body)` gives the status, headers and body to
     * answer with.
     *
     * ```php
     * $answer = $clikgate->messages->route()->handle($_SERVER['REQUEST_METHOD'], getallheaders(), file_get_contents('php://input'));
     * ```
     *
     * @param string|list<string>|null $secret
     */
    public function route(#[\SensitiveParameter] string|array|null $secret = null): MessagesRoute
    {
        return new MessagesRoute(
            static fn(): array => array_values(array_filter((array) ($secret ?? getenv('CLIKGATE_WEBHOOK_SECRET')), static fn(mixed $item): bool => \is_string($item) && '' !== $item)),
            fn(): int => intdiv($this->core->requester->nowMs(), 1000),
            $this->handleEvent(...),
        );
    }

    /**
     * Handles a `send_request.created` event your own webhook route has **already verified** (`Webhooks::verify()`), and
     * returns what to answer Clikgate with: `status`, `headers` and `body`. Never give it an event you didn't verify.
     *
     * ```php
     * $event = Webhooks::verify($rawBody, $signature, $secret);
     * if ('send_request.created' === $event->type) {
     *     $answer = $clikgate->messages->handleEvent($event);
     *     http_response_code($answer->status);
     *     echo $answer->body;
     * }
     * ```
     *
     * @param WebhookEvent|array<string, mixed> $event
     */
    public function handleEvent(#[\SensitiveParameter] WebhookEvent|array $event): RouteResponse
    {
        $given = $event instanceof WebhookEvent ? $event->toArray() : $event;
        $type = $given['type'] ?? null;
        if (\is_string($type) && 'send_request.created' !== $type) {
            $this->core->logger->warning('Clikgate messages: the messages route got an event of another type, and did nothing with it. Give the endpoint `send_request.created` only, or verify the event yourself and call handleEvent() for that type', ['clikgate_code' => 'messages_other_event']);

            return MessagesRoute::empty(200);
        }
        $data = SendRequest::data($given['data'] ?? null);
        $request = SendRequest::data($data['object'] ?? null);
        $leaseId = $request['lease_id'] ?? null;
        if (!\is_string($type) || null === $request || !\is_string($leaseId) || '' === $leaseId) {
            return MessagesRoute::refuse(400, 'invalid_payload', 'The body is not a send request');
        }
        $from = ($this->timer)();
        $attemptId = self::attemptId();
        $handled = $this->handler->handle($leaseId, $request, $attemptId);
        if ($handled->startRefused) {
            return MessagesRoute::refuse(503, 'start_refused', 'The message could not be started');
        }
        if (null === $handled->outcome) {
            return MessagesRoute::empty(202);
        }
        // Clikgate may have stopped waiting: a message that was sent is recorded all the same
        if (($this->timer)() - $from > self::LATE_ANSWER) {
            $this->sendResult((string) SendRequest::idOf($request), $leaseId, $attemptId, $handled->outcome);
        }

        return MessagesRoute::json($handled->outcome + ['attempt_id' => $attemptId]);
    }

    // FILL

    /**
     * Fills the variables of a content: a pure function, the same one messages are filled with. `format` says where the
     * content goes and has no default: `html` escapes every value, `text` and `line` (one line: a subject, a name) don't,
     * so never put their result into HTML. Throws {@see MissingVariablesException} with every name that has neither a
     * value nor a fallback.
     *
     * Values are texts and whole numbers; write a decimal or a date as text yourself. An "already safe" text (Laravel's
     * `HtmlString`) is escaped like any other.
     *
     * ```php
     * $clikgate->messages->fill('Hi {{first_name}}', ['first_name' => 'Ada'], ['format' => 'text']);   // "Hi Ada"
     * ```
     *
     * @param array<string, mixed>|null                                                          $values
     * @param array{format: string, variables?: list<FillVariable>|null, style?: string|null}|array<string, mixed> $options `format`; `variables` (default: those of `setVariables()`, and `unsubscribe_url`), each `name`, and optionally `source` (`server`, `clikgate`), `kind` (`text`, `link`), `fallback` and `value`; `style` (default: `messages.variableStyle`)
     */
    public function fill(#[\SensitiveParameter] string $content, #[\SensitiveParameter] ?array $values, #[\SensitiveParameter] array $options): string
    {
        $format = $options['format'] ?? null;
        if (!\is_string($format) || !\in_array($format, Filler::FORMATS, true)) {
            throw ErrorMapper::local('invalid_argument', "Say where the content goes: format 'html', 'text' or 'line'.", 'format');
        }
        if (!Bytes::isUtf8($content)) {
            throw ErrorMapper::local('invalid_argument', 'The content must be UTF-8 text.', 'content');
        }
        $style = $options['style'] ?? $this->style;
        if (!\is_string($style) || !Filler::isStyle($style)) {
            throw ErrorMapper::local('invalid_argument', "The style must be '{{ }}', '{ }', '*| |*' or '% %'.", 'style');
        }
        $given = $options['variables'] ?? [...$this->variables, ['name' => 'unsubscribe_url', 'kind' => 'link']];
        $variables = [];
        foreach (\is_array($given) ? $given : [null] as $item) {
            $name = \is_array($item) ? ($item['name'] ?? null) : null;
            $variable = \is_array($item) && \is_string($name) ? Variable::read($name, $item['source'] ?? 'server', $item['kind'] ?? 'text', $item['fallback'] ?? null, $item['value'] ?? null) : null;
            $variables[] = $variable ?? throw ErrorMapper::local('invalid_argument', 'Each variable needs a name, and a known source, kind and fallback.', 'variables');
        }
        $filler = new Filler($variables, $values ?? [], $style);
        $out = $filler->fill($content, $format);
        if ([] !== $filler->missing()) {
            throw new MissingVariablesException($filler->missing());
        }

        return $out;
    }

    // OPT-OUTS AND REPORTS

    /**
     * The customer opted out of a channel (your unsubscribe page, a "STOP" text): flows stop sending to them there. Throws
     * when Clikgate refuses it, so an opt-out is never lost without a word.
     *
     * ```php
     * $clikgate->messages->optOut((string) $user->id, 'email');
     * ```
     *
     * @param string                                     $channel        `email`, `sms` or `push`
     * @param array{at?: \DateTimeInterface|string|null} $options        `at`: when the person chose (default: now)
     * @param array<string, mixed>                       $requestOptions
     */
    public function optOut(#[\SensitiveParameter] string $customerId, string $channel, array $options = [], array $requestOptions = []): void
    {
        $this->oneOptOut($customerId, $channel, true, $options['at'] ?? null, $requestOptions);
    }

    /**
     * The customer wants messages on a channel again.
     *
     * @param string                                     $channel        `email`, `sms` or `push`
     * @param array{at?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                       $requestOptions
     */
    public function optIn(#[\SensitiveParameter] string $customerId, string $channel, array $options = [], array $requestOptions = []): void
    {
        $this->oneOptOut($customerId, $channel, false, $options['at'] ?? null, $requestOptions);
    }

    /** @param array<string, mixed> $requestOptions */
    private function oneOptOut(#[\SensitiveParameter] string $customerId, string $channel, bool $optedOut, \DateTimeInterface|string|null $at, array $requestOptions): void
    {
        $result = $this->postOptOuts([self::optOutWire(['customerId' => $customerId, 'channel' => $channel, 'optedOut' => $optedOut, 'at' => $at], $this->core->requester->nowMs())], $requestOptions);
        if ([] !== $result->rejected) {
            $code = self::shownCode($result->rejected[0]['code']);
            throw new InvalidRequestException(\sprintf('Clikgate refused the %s (%s).', $optedOut ? 'opt-out' : 'opt-in', $code), $code);
        }
    }

    /**
     * Reports up to 500 opt-outs and opt-ins at a time, e.g. those you had before: give each its `at` (default: now). The answer says which were refused, by
     * position.
     *
     * ```php
     * $result = $clikgate->messages->reportOptOuts([['customerId' => 'user_1', 'channel' => 'sms', 'at' => $stoppedAt], ['customerId' => 'user_2', 'channel' => 'email', 'optedOut' => false]]);
     * ```
     *
     * @param list<OptOutItem>|array<mixed, mixed> $optOuts
     * @param array<string, mixed>                 $requestOptions
     */
    public function reportOptOuts(#[\SensitiveParameter] array $optOuts, array $requestOptions = []): MessageReportResult
    {
        $now = $this->core->requester->nowMs();

        return $this->postOptOuts(self::items($optOuts, 'opt_outs', static fn(array $item): array => self::optOutWire($item, $now)), $requestOptions);
    }

    /**
     * @param list<array<string, mixed>> $items
     * @param array<string, mixed>       $requestOptions
     */
    private function postOptOuts(#[\SensitiveParameter] array $items, array $requestOptions): MessageReportResult
    {
        return new MessageReportResult($this->post('/v1/message-opt-outs', ['opt_outs' => $items], $requestOptions));
    }

    /**
     * Which channels a customer opted out of.
     *
     * ```php
     * $status = $clikgate->messages->getOptOuts((string) $user->id);
     * echo $status->email ? 'no email' : 'email is fine';
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getOptOuts(#[\SensitiveParameter] string $customerId, array $requestOptions = []): MessageOptOutStatus
    {
        return new MessageOptOutStatus($this->post('/v1/message-opt-outs/lookup', ['customer_id' => self::text($customerId, 'customer_id', 'customerId')], $requestOptions));
    }

    /**
     * Reports what your provider said later, by the message's `id`: `sent`, `delivered`, `opened`, `clicked`, `bounced`,
     * `failed` or `unsubscribed`. At most 500 at a time.
     *
     * ```php
     * $clikgate->messages->reportDelivery([['id' => $messageId, 'status' => 'delivered', 'at' => new DateTimeImmutable()]]);
     * ```
     *
     * @param list<DeliveryReport>|array<mixed, mixed> $reports
     * @param array<string, mixed>                     $requestOptions
     */
    public function reportDelivery(array $reports, array $requestOptions = []): MessageReportResult
    {
        $items = self::items($reports, 'reports', static fn(array $item): array => ['id' => self::text($item['id'] ?? null, 'id', 'id'), 'status' => self::text($item['status'] ?? null, 'status', 'status')] + self::at($item));

        return new MessageReportResult($this->post('/v1/send-requests/reports', ['reports' => $items], $requestOptions));
    }

    // BY HAND

    /**
     * Says that a message is about to be sent. Only for an application that takes send requests in without this SDK's
     * worker or route: send nothing when this throws. A `ConflictException` means someone else has it.
     *
     * @param string|null          $attemptId      32 lower-case hex digits, made fresh for each handling of a request (`bin2hex(random_bytes(16))`). Give the same one only when you repeat a call whose answer was lost. None: a fresh one
     * @param array<string, mixed> $requestOptions
     */
    public function start(string $id, #[\SensitiveParameter] string $leaseId, ?string $attemptId = null, array $requestOptions = []): SendRequestState
    {
        self::text($id, 'id', 'id');
        self::text($leaseId, 'lease_id', 'leaseId');

        $attemptId = self::requireAttempt($attemptId ?? self::attemptId());

        return $this->state(self::call($id, 'start', ['lease_id' => $leaseId, 'attempt_id' => $attemptId]), $requestOptions, ['attempt_id' => $attemptId]);
    }

    /**
     * Says what became of a message; the counterpart of {@see start()}. A `ConflictException` is final: don't call it again.
     *
     * @param string|null          $attemptId      the `attemptId` of {@see start()}'s answer: without it Clikgate refuses a `retry` of a message that was started
     * @param array<string, mixed> $requestOptions
     */
    public function result(string $id, #[\SensitiveParameter] string $leaseId, SendOutcome $outcome, ?string $attemptId = null, array $requestOptions = []): SendRequestState
    {
        self::text($id, 'id', 'id');
        self::text($leaseId, 'lease_id', 'leaseId');
        $wire = $outcome->wire() ?? throw ErrorMapper::local('invalid_code', "The outcome's status or code isn't one Clikgate knows. Make it with SendOutcome::accepted(), skipped(…), failed(…) or retry(…).", 'code');

        return $this->state(self::call($id, 'result', ['lease_id' => $leaseId] + (null === $attemptId ? [] : ['attempt_id' => self::requireAttempt($attemptId)]) + $wire), $requestOptions);
    }

    private static function requireAttempt(string $attemptId): string
    {
        if (1 !== preg_match('/\A[0-9a-f]{32}\z/', $attemptId)) {
            throw ErrorMapper::local('invalid_argument', 'attemptId must be 32 lower-case hex digits.', 'attempt_id');
        }

        return $attemptId;
    }

    /**
     * @param array<string, mixed>  $requestOptions
     * @param array<string, string> $sent           what the answer is to say about the call
     */
    private function state(ApiRequest $request, array $requestOptions, array $sent = []): SendRequestState
    {
        [, $data] = $this->core->requester->request($request->withOptions($requestOptions));

        return new SendRequestState($sent + Links::arr($data));
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed>
     */
    private function post(string $path, #[\SensitiveParameter] array $body, array $requestOptions): array
    {
        [, $data] = $this->core->requester->request((new ApiRequest('POST', $path))->withBody($body)->withOptions($requestOptions));

        return Links::arr($data);
    }

    // READING ARGUMENTS

    private static function requireChannel(mixed $channel): string
    {
        if (!\is_string($channel) || !\in_array($channel, SendRequest::CHANNELS, true)) {
            throw ErrorMapper::local('invalid_channel', "The channel must be 'email', 'sms' or 'push'.", 'channel');
        }

        return $channel;
    }

    private static function text(#[\SensitiveParameter] mixed $value, string $param, string $name): string
    {
        if (!\is_string($value) || '' === $value || !Bytes::isUtf8($value)) {
            throw ErrorMapper::local('invalid_argument', "{$name} must be a non-empty string.", $param);
        }

        return $value;
    }

    /**
     * @param array<mixed, mixed>                                     $items
     * @param callable(array<mixed, mixed>): array<string, mixed> $wire
     *
     * @return list<array<string, mixed>>
     */
    private static function items(#[\SensitiveParameter] array $items, string $param, callable $wire): array
    {
        if ([] === $items) {
            throw ErrorMapper::local('batch_empty', 'Send at least one item.', $param);
        }
        if (\count($items) > self::MAX_ITEMS) {
            throw ErrorMapper::local('batch_too_large', \sprintf('Send at most %d items at a time.', self::MAX_ITEMS), $param);
        }
        $out = [];
        foreach (array_values($items) as $i => $item) {
            $out[] = Installations::atIndex($i, static fn(): array => $wire(\is_array($item) ? $item : []));
        }

        return $out;
    }

    /**
     * @param array<mixed, mixed> $item
     *
     * @return array<string, mixed>
     */
    private static function optOutWire(#[\SensitiveParameter] array $item, int $nowMs): array
    {
        $optedOut = $item['optedOut'] ?? true;
        if (!\is_bool($optedOut)) {
            throw ErrorMapper::local('invalid_argument', 'optedOut must be true or false.', 'opted_out');
        }

        return ['customer_id' => self::text($item['customerId'] ?? null, 'customer_id', 'customerId'), 'channel' => self::requireChannel($item['channel'] ?? null), 'opted_out' => $optedOut, 'at' => Installations::timeWire($item['at'] ?? null, $nowMs, 'at')];
    }

    /**
     * @param array<mixed, mixed> $item
     *
     * @return array{at?: string}
     */
    private static function at(#[\SensitiveParameter] array $item): array
    {
        return isset($item['at']) ? ['at' => Installations::timeWire($item['at'], 0, 'at')] : [];
    }

    /** What a dump shows: the channels and the variables' names. @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['channels' => $this->channels(), 'variables' => array_column($this->variables, 'name')];
    }
}
