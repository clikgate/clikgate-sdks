<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The answer of `messages->declare()`: what Clikgate took of the variables this server fills. */
final class SendServer extends Model
{
    public readonly string $variableStyle;
    /** How many variables were taken. */
    public readonly int $accepted;
    /** @var list<array{name: string, code: string}> those that weren't, and why */
    public readonly array $refused;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->variableStyle = self::string($data, 'variable_style');
        $variables = self::map($data, 'variables') ?? [];
        $this->accepted = self::int($variables, 'accepted') ?? 0;
        $this->refused = \array_map(static fn(array $x): array => ['name' => self::string($x, 'name'), 'code' => self::string($x, 'code')], self::maps($variables, 'refused'));
    }
}
