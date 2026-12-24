<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What an app remembers between runs, all of it kept for good: the revoked key IDs, the lowest version of each
 * message it still accepts (the highest one seen, or one above the version a withdrawal covers; the version of the
 * signed settings is kept there too, under {@see Verify::SETTINGS_NAME}), and the last signed settings that passed
 * every check, as they arrived.
 */
final class AppState
{
    /**
     * @param array<string, true>                               $revoked
     * @param array<string, int>                                $versions
     * @param array{signed: string, signatures: list<mixed>}|null $settings
     */
    public function __construct(public array $revoked = [], public array $versions = [], public ?array $settings = null) {}
}
