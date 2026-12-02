<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * A text folded once, for the three text rules that look at it (requests for secrets, blocked words, contact
 * details). Made by {@see Text::prepareText()}.
 *
 * @phpstan-import-type WordToken from Text
 * @phpstan-import-type DisplayOrders from Text
 */
final class PreparedText
{
    /**
     * Every way the text's words are read, made the first time a rule needs them.
     *
     * @internal
     *
     * @var list<list<WordToken>>|null
     */
    public ?array $streams = null;

    /**
     * The orders a screen shows the text in, each folded, made the first time a rule needs them.
     *
     * @internal
     *
     * @var DisplayOrders|null
     */
    public ?array $orders = null;

    /**
     * Which order of the text each reading reads.
     *
     * @internal
     *
     * @var list<string>
     */
    public array $families = [];

    /**
     * For each order, the place of its first reading.
     *
     * @internal
     *
     * @var array<string, int>
     */
    public array $firsts = [];

    /**
     * @param string $direction    `plain`, `mixed` or `refused`
     * @param int    $foldedLength the number of code points of the folded text
     */
    public function __construct(
        public readonly string $value,
        public readonly string $folded,
        public readonly string $direction,
        public readonly int $foldedLength,
    ) {}
}
