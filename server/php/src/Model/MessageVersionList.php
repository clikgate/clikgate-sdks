<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Every version of a website message (not paged), as in-app messages show them. */
final class MessageVersionList extends Model
{
    public readonly string $object;
    /** @var list<array<string, mixed>> */
    public readonly array $data;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = self::maps($data, 'data');
    }
}
