<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/**
 * What a rich push carries for the app's rich push add-on, from {@see RichPush::data()}. It holds your customer's
 * values: dumped, it shows nothing.
 */
final class RichPushData implements \JsonSerializable
{
    /**
     * @param array<string, string> $data       the add-on's data fields, every value a text: add them to the push's data (FCM, and Android's)
     * @param bool                  $dataOnly   true: send Android a data message (no notification), as every Android device of the person can draw the design; false: send Android the plain alert
     * @param array{aps: array{'mutable-content': int, category: string, 'thread-id': string}, cg: array<string, mixed>} $apns the keys an APNs payload adds: `aps` goes into its `aps`, `cg` is its `cg` object
     * @param string                $collapseId the APNs collapse ID (the push's group): a later push of the same group replaces this one
     * @param int|null              $expiresAt  when the phone no longer shows the design, in Unix seconds; null without one
     */
    public function __construct(
        #[\SensitiveParameter]
        public readonly array $data,
        public readonly bool $dataOnly,
        #[\SensitiveParameter]
        public readonly array $apns,
        public readonly string $collapseId,
        public readonly ?int $expiresAt,
    ) {}

    /**
     * Dumped, it shows nothing: it holds your customer's values.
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
}
