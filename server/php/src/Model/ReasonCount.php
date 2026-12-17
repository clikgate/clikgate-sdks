<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A count of people by reason (why they left, or why they didn't enter). */
final class ReasonCount extends Model
{
    public readonly string $reason;
    /** Null when 1 to 9, or hidden. */
    public readonly ?int $count;
    public readonly ?string $text;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->reason = self::string($data, 'reason');
        $this->count = self::int($data, 'count');
        $this->text = self::str($data, 'text');
        $this->hidden = self::hiddenMap($data);
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['hidden'] ?? null)) {
            $out['hidden'] = new \stdClass();
        }

        return $out;
    }
}
