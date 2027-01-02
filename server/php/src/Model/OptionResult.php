<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The count and share of one option (or one rating, `option_id` "1" to "5"). */
final class OptionResult extends Model
{
    public readonly string $optionId;
    /** Null when fewer than 10 (or withheld). */
    public readonly ?int $count;
    /** "1,204", "Fewer than 10" or "Hidden". */
    public readonly string $countText;
    /** Share of the question's responses, 0 to 1; null with `count`. */
    public readonly ?float $share;
    /** Hidden only so that a small group can't be worked out by subtraction (it may be 10 or more). */
    public readonly bool $withheld;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->optionId = self::string($data, 'option_id');
        $this->count = self::int($data, 'count');
        $this->countText = self::string($data, 'count_text');
        $this->share = self::float($data, 'share');
        $this->withheld = self::bool($data, 'withheld') ?? false;
    }

    /**
     * @param array<string, mixed> $data
     *
     * @return list<self>
     */
    public static function listOf(array $data, string $key): array
    {
        return \array_map(static fn(array $m): self => new self($m), self::maps($data, $key));
    }
}
