<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/** @internal What a provider answered. */
final class Answer
{
    private bool $read = false;
    private mixed $body = null;

    /** @param array<string, string> $headers names in lower case */
    public function __construct(public readonly int $status, public readonly array $headers, #[\SensitiveParameter] public readonly string $text) {}

    public function isTaken(): bool
    {
        return $this->status >= 200 && $this->status < 300;
    }

    /** `body[a][b]…` of a JSON answer, where each step is there; null otherwise. */
    public function at(string|int ...$path): mixed
    {
        if (!$this->read) {
            $this->read = true;
            $this->body = json_decode($this->text, true);
        }

        return self::step($this->body, ...$path);
    }

    public static function step(#[\SensitiveParameter] mixed $value, string|int ...$path): mixed
    {
        foreach ($path as $step) {
            if (!\is_array($value) || !isset($value[$step])) {
                return null;
            }
            $value = $value[$step];
        }

        return $value;
    }

    /** `Retry-After`, when it is a whole number of seconds. */
    public function retryAfter(): ?int
    {
        $value = $this->headers['retry-after'] ?? '';

        return 1 === preg_match('/\A[0-9]{1,9}\z/', $value) ? (int) $value : null;
    }
}
