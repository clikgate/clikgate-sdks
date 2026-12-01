<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** What an app remembers between runs: the revoked key IDs (never cleared) and the highest version seen of each message. */
final class AppState
{
    /**
     * @param array<string, true> $revoked
     * @param array<string, int>  $versions
     */
    public function __construct(public array $revoked = [], public array $versions = []) {}
}
