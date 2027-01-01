<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The result of Clikgate's own checks, which always run first. */
final class CreatorChecks extends Model
{
    /** `passed` or `flagged`. */
    public readonly ?string $result;
    public readonly ?string $category;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->result = self::str($data, 'result');
        $this->category = self::str($data, 'category');
    }
}
