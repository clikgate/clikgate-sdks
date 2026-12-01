<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/** An answer of {@see Http}. Header names are lowercase. */
final class HttpResponse
{
    /**
     * @param array<string, string> $headers
     */
    public function __construct(public readonly int $status, public readonly string $body, public readonly array $headers = []) {}

    /** The body as JSON objects ({@see JsonObject}) and lists, or null when it isn't JSON. */
    public function json(): mixed
    {
        if ('' === $this->body) {
            return null;
        }
        try {
            return JsonObject::decode($this->body);
        } catch (\JsonException) {
            return null;
        }
    }
}
