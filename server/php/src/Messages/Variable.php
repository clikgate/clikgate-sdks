<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Signing\Bytes;

/** @internal A variable of a content, as it was read. */
final class Variable
{
    public function __construct(
        public readonly string $name,
        /** `server` or `clikgate` */
        public readonly string $source = 'server',
        /** `text` or `link` */
        public readonly string $kind = 'text',
        public readonly ?string $fallback = null,
        #[\SensitiveParameter]
        public readonly mixed $value = null,
    ) {}

    /** Reads a variable of a request or of `fill()`; null when it isn't one. */
    public static function read(string $name, mixed $source, mixed $kind, #[\SensitiveParameter] mixed $fallback, #[\SensitiveParameter] mixed $value): ?self
    {
        if (('server' !== $source && 'clikgate' !== $source) || ('text' !== $kind && 'link' !== $kind) || (null !== $fallback && (!\is_string($fallback) || !Bytes::isUtf8($fallback)))) {
            return null;
        }

        return new self($name, $source, $kind, $fallback, $value);
    }
}
