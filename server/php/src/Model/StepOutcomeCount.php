<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** People by outcome at one step. */
final class StepOutcomeCount extends Model
{
    public readonly string $outcome;
    public readonly ?string $reason;
    public readonly ?int $count;
    public readonly ?string $text;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->outcome = self::string($data, 'outcome');
        $this->reason = self::str($data, 'reason');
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
