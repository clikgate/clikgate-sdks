<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One value of the category in a website message A/B breakdown. */
final class WebsiteBreakdownRow extends Model
{
    public readonly ?string $value;
    public readonly ?string $label;
    public readonly ?string $verdict;
    /** @var list<WebsiteBreakdownPath> */
    public readonly array $paths;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->value = self::str($data, 'value');
        $this->label = self::str($data, 'label');
        $this->verdict = self::str($data, 'verdict');
        $this->paths = \array_map(static fn(array $x): WebsiteBreakdownPath => new WebsiteBreakdownPath($x), self::maps($data, 'paths'));
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('paths', $wire)) {
            $out['paths'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->paths);
        }

        return $out;
    }
}
