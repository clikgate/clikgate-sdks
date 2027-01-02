<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Signing\JsonObject;
use Clikgate\Signing\Request;

/**
 * A send request of Clikgate, as it was read: whose message, with which content and variables.
 *
 * @internal
 */
final class SendRequest
{
    /** The channels, in the order they are named to Clikgate. */
    public const CHANNELS = ['email', 'sms', 'push'];

    /** It goes into a path, a log and a provider's fields. */
    private const ID = '/\A[A-Za-z0-9_-]{1,64}\z/';
    private const PROTOCOL = 1;
    private const TIME = '/\A(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3})\d*)?(?:Z|([+-])(\d{2}):(\d{2}))\z/';
    /** The content fields of each channel; true for one that must be a text. */
    private const FIELDS = [
        'email' => ['subject' => true, 'from_name' => false, 'html' => false, 'text' => false, 'provider_template_id' => false],
        'sms' => ['text' => true],
        'push' => ['app_id' => false, 'title' => true, 'body' => true, 'image_url' => false, 'deep_link' => false],
    ];

    /**
     * @param list<Variable>             $variables
     * @param array<string, string|null> $content
     */
    private function __construct(
        public readonly string $id,
        public readonly string $channel,
        #[\SensitiveParameter]
        public readonly string $customerId,
        public readonly bool $livemode,
        public readonly ?string $flowId,
        public readonly ?string $stepId,
        public readonly ?string $purpose,
        public readonly string $expiresAt,
        public readonly int $expiresMs,
        public readonly string $style,
        #[\SensitiveParameter]
        public readonly array $variables,
        #[\SensitiveParameter]
        public readonly array $content,
        /** A push's `rich` as it was sent; null without one. */
        #[\SensitiveParameter]
        public readonly mixed $rich = null,
    ) {}

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['id' => $this->id, 'channel' => $this->channel];
    }

    /**
     * JSON data, read by any reader, as plain arrays.
     *
     * @return array<mixed, mixed>|null
     */
    public static function data(#[\SensitiveParameter] mixed $value): ?array
    {
        $plain = JsonObject::plain($value instanceof \stdClass ? JsonObject::from($value) : $value);

        return \is_array($plain) ? $plain : null;
    }

    /** The ID of a request, however unreadable the rest is. */
    public static function idOf(#[\SensitiveParameter] mixed $value): ?string
    {
        $id = self::data($value)['id'] ?? null;

        return \is_string($id) && 1 === preg_match(self::ID, $id) ? $id : null;
    }

    /** A request's ID as it may be logged: an ID, or nothing. */
    public static function shownId(string $id): string
    {
        return 1 === preg_match(self::ID, $id) ? $id : '(unreadable)';
    }

    /** Reads a request of this protocol; null when something it needs is missing or unknown. */
    public static function read(#[\SensitiveParameter] mixed $value): ?self
    {
        $given = self::data($value);
        $id = self::idOf($given);
        $channel = $given['channel'] ?? null;
        $style = $given['variable_style'] ?? null;
        if (null === $given || null === $id || self::PROTOCOL !== ($given['protocol'] ?? null) || !\is_string($channel) || !isset(self::FIELDS[$channel]) || !\is_string($style) || !Filler::isStyle($style)) {
            return null;
        }
        // Half of a surrogate pair is no character: what a provider makes of it is anyone's guess
        if (!Request::isUnicodeJson($given)) {
            return null;
        }
        $livemode = $given['livemode'] ?? null;
        $customerId = $given['customer_id'] ?? null;
        $expiresAt = $given['expires_at'] ?? null;
        if (!\is_bool($livemode) || !\is_string($customerId) || '' === $customerId || !\is_string($expiresAt)) {
            return null;
        }
        $expiresMs = self::milliseconds($expiresAt);
        $variables = self::readVariables($given['variables'] ?? null);
        $part = $given[$channel] ?? null;
        if (null === $expiresMs || null === $variables || !\is_array($part)) {
            return null;
        }
        $content = [];
        foreach (self::FIELDS[$channel] as $name => $needed) {
            $field = $part[$name] ?? null;
            if (null === $field ? $needed : !\is_string($field)) {
                return null;
            }
            $content[$name] = $field;
        }
        $text = static fn(string $name): ?string => \is_string($given[$name] ?? null) ? $given[$name] : null;

        return new self($id, $channel, $customerId, $livemode, $text('flow_id'), $text('step_id'), $text('purpose'), $expiresAt, $expiresMs, $style, $variables, $content, 'push' === $channel ? ($part['rich'] ?? null) : null);
    }

    /** An RFC 3339 time in milliseconds since 1970; null when it isn't one. */
    private static function milliseconds(string $time): ?int
    {
        if (1 !== preg_match(self::TIME, $time, $m)) {
            return null;
        }
        [$year, $month, $day, $hour, $minute, $second] = \array_map(\intval(...), \array_slice($m, 1, 6));
        $offsetHours = (int) ($m[9] ?? 0);
        $offsetMinutes = (int) ($m[10] ?? 0);
        if (!checkdate($month, $day, $year) || $hour > 23 || $minute > 59 || $second > 59 || $offsetHours > 23 || $offsetMinutes > 59) {
            return null;
        }
        $offset = ('-' === ($m[8] ?? '') ? -1 : 1) * ($offsetHours * 3600 + $offsetMinutes * 60);

        return ((int) gmmktime($hour, $minute, $second, $month, $day, $year) - $offset) * 1000 + (int) str_pad($m[7] ?? '', 3, '0');
    }

    /** @return list<Variable>|null */
    private static function readVariables(#[\SensitiveParameter] mixed $value): ?array
    {
        if (!\is_array($value) || !array_is_list($value)) {
            return null;
        }
        $out = [];
        foreach ($value as $item) {
            $name = \is_array($item) ? ($item['name'] ?? null) : null;
            if (!\is_array($item) || !\is_string($name)) {
                return null;
            }
            $source = $item['source'] ?? null;
            $variable = Variable::read($name, $source, $item['kind'] ?? null, $item['fallback'] ?? null, 'clikgate' === $source ? ($item['value'] ?? null) : null);
            if (null === $variable) {
                return null;
            }
            $out[] = $variable;
        }

        return $out;
    }

    /**
     * The names this server has to fill.
     *
     * @return list<string>
     */
    public function needed(): array
    {
        return array_values(\array_map(static fn(Variable $item): string => $item->name, array_filter($this->variables, static fn(Variable $item): bool => 'server' === $item->source)));
    }

    /** The channel's content with its variables filled; the filler notes what is missing. */
    public function filled(Filler $filler): EmailContent|SmsContent|PushContent
    {
        $c = $this->content;
        $fill = static fn(string $name, string $format): ?string => isset($c[$name]) ? $filler->fill($c[$name], $format) : null;
        if ('sms' === $this->channel) {
            return new SmsContent($fill('text', 'text') ?? '');
        }
        if ('push' === $this->channel) {
            $title = $fill('title', 'line') ?? '';
            $body = $fill('body', 'text') ?? '';
            $rich = RichPush::read($this->rich, static fn(string $template): string => $filler->fill($template, 'line'));

            return new PushContent($c['app_id'] ?? null, $title, $body, $c['image_url'] ?? null, $c['deep_link'] ?? null, $rich);
        }
        $subject = $fill('subject', 'line') ?? '';
        $fromName = $fill('from_name', 'line');
        $html = $fill('html', 'html');
        $text = $fill('text', 'text');
        $template = $c['provider_template_id'] ?? null;
        $unsubscribe = '';
        foreach ($this->variables as $item) {
            if ('unsubscribe_url' === $item->name && 'link' === $item->kind) {
                $unsubscribe = $filler->value($item->name);
            }
        }

        return new EmailContent($subject, $fromName, $html, $text, $template, null === $template ? null : $filler->all(), '' === $unsubscribe ? [] : ['List-Unsubscribe' => "<{$unsubscribe}>"]);
    }

    /** What the send function gets. */
    public function message(#[\SensitiveParameter] mixed $contact, #[\SensitiveParameter] EmailContent|SmsContent|PushContent $content): Message
    {
        $about = [$this->id, $this->customerId, $this->livemode, $this->flowId, $this->stepId, $this->purpose, $this->expiresAt, $contact];

        return match (true) {
            $content instanceof EmailContent => new EmailMessage(...[...$about, $content]),
            $content instanceof SmsContent => new SmsMessage(...[...$about, $content]),
            default => new PushMessage(...[...$about, $content]),
        };
    }
}
