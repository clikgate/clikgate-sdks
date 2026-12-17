<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One arrow on the flow map: people who went from one step to the next. */
final class ArrowPerformance extends Model
{
    public readonly string $fromStepId;
    public readonly ?string $path;
    public readonly ?string $toStepId;
    public readonly ?int $people;
    public readonly ?string $text;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->fromStepId = self::string($data, 'from_step_id');
        $this->path = self::str($data, 'path');
        $this->toStepId = self::str($data, 'to_step_id');
        $this->people = self::int($data, 'people');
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
