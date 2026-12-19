<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/**
 * Why there is no answer. `not_connected`: nothing can have been sent. `lost` and `timeout`: the provider may have the
 * message. It never holds a cause: that can name a host with a password in it.
 *
 * @internal
 */
final class NoAnswer extends \RuntimeException
{
    /** @param 'not_connected'|'lost'|'timeout' $kind */
    public function __construct(public readonly string $kind)
    {
        parent::__construct("No answer: {$kind}");
    }
}
