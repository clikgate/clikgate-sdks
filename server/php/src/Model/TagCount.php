<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One tag in use and how many customers have it. */
final class TagCount extends Model
{
    public readonly string $tag;
    /** Customers with the tag; null when fewer than 10. */
    public readonly ?int $customers;
    /** "1,204 customers" or "Fewer than 10". */
    public readonly string $customersText;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->tag = self::string($data, 'tag');
        $this->customers = self::int($data, 'customers');
        $this->customersText = self::string($data, 'customers_text');
    }
}
