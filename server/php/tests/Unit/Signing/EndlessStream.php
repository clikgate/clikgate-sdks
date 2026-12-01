<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Psr\Http\Message\StreamInterface;

/** A body that never ends, and counts what was read of it. */
final class EndlessStream implements StreamInterface
{
    public int $read = 0;
    public bool $closed = false;

    public function __toString(): string
    {
        throw new \LogicException('the whole body was asked for');
    }

    public function close(): void
    {
        $this->closed = true;
    }

    public function detach()
    {
        return null;
    }

    public function getSize(): ?int
    {
        return null;
    }

    public function tell(): int
    {
        return $this->read;
    }

    public function eof(): bool
    {
        return false;
    }

    public function isSeekable(): bool
    {
        return false;
    }

    public function seek(int $offset, int $whence = \SEEK_SET): void
    {
        throw new \RuntimeException('not seekable');
    }

    public function rewind(): void
    {
        throw new \RuntimeException('not seekable');
    }

    public function isWritable(): bool
    {
        return false;
    }

    public function write(string $string): int
    {
        throw new \RuntimeException('not writable');
    }

    public function isReadable(): bool
    {
        return true;
    }

    public function read(int $length): string
    {
        $this->read += $length;

        return str_repeat('x', $length);
    }

    public function getContents(): string
    {
        throw new \LogicException('the whole body was asked for');
    }

    public function getMetadata(?string $key = null)
    {
        return null === $key ? [] : null;
    }
}
