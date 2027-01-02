<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The 20 newest customer imports (not paged). */
final class CustomerImportList extends Model
{
    public readonly string $object;
    /** @var list<CustomerImport> */
    public readonly array $data;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = \array_map(static fn(array $x): CustomerImport => new CustomerImport($x), self::maps($data, 'data'));
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('data', $wire)) {
            $out['data'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->data);
        }

        return $out;
    }
}
