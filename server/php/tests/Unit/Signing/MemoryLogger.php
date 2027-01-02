<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Psr\Log\AbstractLogger;

/** A PSR-3 logger that keeps level, message and code. */
final class MemoryLogger extends AbstractLogger
{
    /** @var list<array{level: string, message: string, code: mixed, context: array<array-key, mixed>}> */
    public array $lines = [];

    public function log($level, string|\Stringable $message, array $context = []): void
    {
        $this->lines[] = ['level' => \is_string($level) ? $level : '', 'message' => (string) $message, 'code' => $context['clikgate_code'] ?? null, 'context' => $context];
    }

    /** @return list<string> */
    public function codes(?string $level = null): array
    {
        $out = [];
        foreach ($this->lines as $line) {
            if (null === $level || $line['level'] === $level) {
                $out[] = (string) $line['code'];
            }
        }

        return $out;
    }

    public function text(): string
    {
        return implode("\n", \array_map(static fn(array $line): string => $line['message'] . ' ' . json_encode($line['context']), $this->lines));
    }
}
