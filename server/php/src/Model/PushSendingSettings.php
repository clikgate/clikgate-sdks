<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An app's push sending settings, as stored (`push->updateSending()`). Other stored fields are kept. */
final class PushSendingSettings extends Model
{
    /** Clikgate sends the app's flow push messages. */
    public readonly bool $clikgateSends;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->clikgateSends = self::bool($data, 'clikgate_sends') ?? false;
    }
}
