<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** The filled content of a push message. */
final class PushContent
{
    /**
     * @param string|null $appId    the Clikgate app it is for
     * @param string|null $deepLink what it opens in the app
     */
    public function __construct(
        public readonly ?string $appId,
        public readonly string $title,
        public readonly string $body,
        public readonly ?string $imageUrl,
        public readonly ?string $deepLink,
    ) {}

    /**
     * Dumped, it shows none of its texts: they hold your customer's values.
     *
     * @return array{}
     */
    public function __debugInfo(): array
    {
        return [];
    }
}
