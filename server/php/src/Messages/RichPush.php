<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/**
 * The rich push design of a push (a countdown, a big picture, a progress bar, a carousel, buttons), for the app's rich
 * push add-on to draw: `$message->push->rich`, null for a plain push. Its values are your customer's own: dumped, it
 * shows nothing. {@see RichPush::data()} gives what the push carries for the add-on.
 */
final class RichPush implements \JsonSerializable
{
    private const DESIGN = '/\Aiam_[0-9A-Za-z]{26}\z/';
    private const GROUP = '/\Apug_[0-9A-Za-z]{26}\z/';
    private const TEMPLATE = '/\A[a-z][a-z_]{0,39}\z/';
    private const VARIANT = '/\A[a-e]\z/';
    private const DIGITS = '/\A[0-9]{1,15}\z/';
    private const LAST_SECOND = 253_402_300_799;
    private const LARGEST = 9_007_199_254_740_991;
    /** The values that are whole numbers, with their ranges. */
    private const NUMBERS = ['ends_at' => [0, self::LAST_SECOND], 'progress' => [0, 100]];
    /** The values that are texts. */
    private const TEXTS = ['reward_amount', 'campaign_name', 'first_name_of_referrer', 'partner_display_name'];
    /** The values written as `cg_x` hold no more than this many bytes of UTF-8. */
    private const MAX_VALUES_BYTES = 512;

    /**
     * @param string                $designId    the design's ID (`iam_…`)
     * @param int                   $version     the design's version, 1 or more
     * @param string|null           $variant     the A/B version this person gets (`a` to `e`), null without an A/B test
     * @param string                $group       the push's identity for a later clean-up (`pug_…`): the notification tag and the APNs collapse ID
     * @param string                $template    `big_image`, `countdown`, `progress` or `carousel`
     * @param bool                  $androidData true when every Android device of the person can draw it: then Android gets a data message
     * @param array<string, int|string> $values  the values the design shows, filled and shaped: `ends_at` and `progress` are whole numbers, the others texts
     * @param int|null              $expiresAt   when the phone no longer shows the design, in Unix seconds; null without one
     */
    public function __construct(
        public readonly string $designId,
        public readonly int $version,
        public readonly ?string $variant,
        public readonly string $group,
        public readonly string $template,
        public readonly bool $androidData,
        #[\SensitiveParameter]
        public readonly array $values,
        public readonly ?int $expiresAt,
    ) {}

    /**
     * Dumped, it shows nothing: its values are your customer's own.
     *
     * @return array{}
     */
    public function __debugInfo(): array
    {
        return [];
    }

    /** Made into JSON, it shows nothing either. */
    public function jsonSerialize(): \stdClass
    {
        return new \stdClass();
    }

    private static function whole(mixed $value, int $low, int $high): ?int
    {
        return \is_int($value) && $value >= $low && $value <= $high ? $value : null;
    }

    /** @param array<array-key, mixed> $given */
    private static function shaped(array $given, string $name, string $shape): ?string
    {
        $value = $given[$name] ?? null;

        return \is_string($value) && 1 === preg_match($shape, $value) ? $value : null;
    }

    /** An object of JSON as plain PHP data: an array that isn't a list (or the empty one, which `{}` reads as). */
    private static function isObject(mixed $value): bool
    {
        return \is_array($value) && ([] === $value || !array_is_list($value));
    }

    /**
     * The rich part of a push send request, its values filled (`$fill` fills one template, format line); null when there
     * is none or one field can't be read: the plain push is sent then, as by an SDK that doesn't know it.
     *
     * @internal
     *
     * @param \Closure(string): string $fill
     */
    public static function read(#[\SensitiveParameter] mixed $value, \Closure $fill): ?self
    {
        if (!\is_array($value) || [] === $value || array_is_list($value)) {
            return null;
        }
        $designId = self::shaped($value, 'design_id', self::DESIGN);
        $group = self::shaped($value, 'group', self::GROUP);
        $template = self::shaped($value, 'template', self::TEMPLATE);
        $version = self::whole($value['version'] ?? null, 1, self::LARGEST);
        $androidData = $value['android_data'] ?? null;
        $variant = $value['variant'] ?? null;
        $expiresAt = $value['expires_at'] ?? null;
        $fixed = $value['fixed_values'] ?? null;
        $items = $value['values'] ?? null;
        if (null === $designId || null === $group || null === $template || null === $version || !\is_bool($androidData)) {
            return null;
        }
        if (null !== $variant && (!\is_string($variant) || 1 !== preg_match(self::VARIANT, $variant))) {
            return null;
        }
        $expires = self::whole($expiresAt, 0, self::LAST_SECOND);
        if (null !== $expiresAt && null === $expires) {
            return null;
        }
        if ((null !== $fixed && !self::isObject($fixed)) || (null !== $items && (!\is_array($items) || !array_is_list($items)))) {
            return null;
        }
        /** @var array<string, int|string> $values */
        $values = [];
        foreach (self::NUMBERS as $name => [$low, $high]) {
            $number = self::whole(\is_array($fixed) ? ($fixed[$name] ?? null) : null, $low, $high);
            if (null !== $number) {
                $values[$name] = $number;
            }
        }
        foreach (\is_array($items) ? $items : [] as $item) {
            if (!self::isObject($item)) {
                continue;
            }
            /** @var array<array-key, mixed> $item */
            $name = $item['name'] ?? null;
            $kind = $item['kind'] ?? null;
            $text = $item['template'] ?? null;
            if (!\is_string($name) || '' === $name || ('number' !== $kind && 'text' !== $kind) || !\is_string($text) || '' === $text || mb_strlen($text, 'UTF-8') > 200) {
                continue;
            }
            $filled = $fill($text);
            if (isset(self::NUMBERS[$name])) {
                [$low, $high] = self::NUMBERS[$name];
                $number = 1 === preg_match(self::DIGITS, $filled) ? self::whole((int) $filled, $low, $high) : null;
                if (null !== $number) {
                    $values[$name] = $number;
                }
            } elseif (\in_array($name, self::TEXTS, true) && '' !== $filled) {
                $values[$name] = $filled;
            }
        }
        ksort($values, \SORT_STRING);
        if (\strlen(self::valuesJson($values)) > self::MAX_VALUES_BYTES) {
            $values = [];
        }

        return new self($designId, $version, $variant, $group, $template, $androidData, $values, $expires);
    }

    private static function quoted(string $text): string
    {
        return '"' . str_replace(['\\', '"'], ['\\\\', '\\"'], $text) . '"';
    }

    /**
     * `cg_x`: the names in ascending order, no spaces, a text with only `\` and `"` escaped. Not `json_encode()`, which
     * escapes other characters.
     *
     * @internal
     *
     * @param array<string, int|string> $values
     */
    public static function valuesJson(#[\SensitiveParameter] array $values): string
    {
        ksort($values, \SORT_STRING);
        $parts = [];
        foreach ($values as $name => $value) {
            $parts[] = self::quoted((string) $name) . ':' . (\is_string($value) ? self::quoted($value) : (string) $value);
        }

        return '{' . implode(',', $parts) . '}';
    }

    /**
     * What a push of your own sender carries for the app's rich push add-on; null when the message isn't a rich push.
     * The `fcm` and `apns` connectors use it themselves.
     *
     * ```php
     * $rich = RichPush::data($message);
     * if (null !== $rich) {
     *     $data += $rich->data; // send Android a data message only when $rich->dataOnly
     * }
     * ```
     */
    public static function data(#[\SensitiveParameter] Message $message): ?RichPushData
    {
        $push = $message instanceof PushMessage ? $message->push : null;
        $rich = $push?->rich;
        if (null === $push || null === $rich) {
            return null;
        }
        $cg = ['t' => 'rp', 'd' => $message->id, 'm' => $rich->designId, 'v' => $rich->version];
        if (null !== $rich->variant && '' !== $rich->variant) {
            $cg['a'] = $rich->variant;
        }
        $cg['g'] = $rich->group;
        if (null !== $push->deepLink && '' !== $push->deepLink) {
            $cg['l'] = $push->deepLink;
        }
        if ([] !== $rich->values) {
            $cg['x'] = $rich->values;
        }
        if (null !== $rich->expiresAt && 0 !== $rich->expiresAt) {
            $cg['e'] = $rich->expiresAt;
        }
        $data = [];
        foreach ($cg as $key => $item) {
            $data["cg_{$key}"] = \is_array($item) ? self::valuesJson($item) : (string) $item;
        }
        $data['cg_ft'] = $push->title;
        $data['cg_fb'] = $push->body;

        return new RichPushData(
            $data,
            $rich->androidData,
            ['aps' => ['mutable-content' => 1, 'category' => "cg_rp_{$rich->template}", 'thread-id' => $rich->group], 'cg' => $cg],
            $rich->group,
            $rich->expiresAt,
        );
    }
}
