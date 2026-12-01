<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What a signer remembers inside one process: which requests it already sent an approval link for, and when.
 *
 * @internal
 */
final class NotifiedMemory
{
    /**
     * @param \Closure(string): bool      $has
     * @param \Closure(string, int): void $add
     * @param \Closure(int): int          $sentInTheLastHour how many links this process sent in the hour before the given second
     */
    public function __construct(
        public readonly \Closure $has,
        public readonly \Closure $add,
        public readonly \Closure $sentInTheLastHour,
    ) {}
}
