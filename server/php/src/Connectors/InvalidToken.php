<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/** A device token that is gone for good: the app was removed from that device. Delete it. */
final class InvalidToken implements \JsonSerializable
{
    /** @internal */
    public function __construct(
        #[\SensitiveParameter]
        public readonly string $token,
        #[\SensitiveParameter]
        public readonly string $customerId,
        public readonly ?string $appId,
    ) {}

    /**
     * What a dump and a log show.
     *
     * @return array{appId: string|null}
     */
    public function jsonSerialize(): array
    {
        return ['appId' => $this->appId];
    }

    /** @return array{appId: string|null} */
    public function __debugInfo(): array
    {
        return $this->jsonSerialize();
    }
}
