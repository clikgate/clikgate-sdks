<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * One word of a folded text, with what stands before it.
 *
 * @internal
 */
final class Token
{
    /**
     * @param int  $from        the first index of the plain words this word covers
     * @param int  $to          one past the last
     * @param bool $breakBefore a sentence part ended between the word before and this one
     * @param bool $commaBefore a comma stands between the word before and this one
     * @param bool $question    the sentence part this word is in ends with a question mark
     */
    public function __construct(
        public readonly string $text,
        public readonly int $from,
        public readonly int $to,
        public readonly bool $breakBefore,
        public readonly bool $commaBefore,
        public bool $question = false,
    ) {}
}
