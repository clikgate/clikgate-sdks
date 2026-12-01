<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Events;

/**
 * Dispatched for every decision of message signing, for your own audit log: request ID, status (`signed`,
 * `refused`, `held`), purpose, mode, organisation, publisher, reason codes, key IDs and the number of documents.
 * Never message text.
 *
 * ```php
 * Event::listen(fn (SigningDecided $event) => Log::channel('audit')->info('signing', $event->decision));
 * ```
 */
final class SigningDecided
{
    /**
     * @param array<string, mixed> $decision
     */
    public function __construct(public readonly array $decision) {}
}
