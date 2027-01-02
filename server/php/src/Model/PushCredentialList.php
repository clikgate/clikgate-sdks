<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An app's stored push keys (`push->listCredentials()`). */
final class PushCredentialList extends Model
{
    /** `list` */
    public readonly string $object;
    /** @var list<PushCredential> */
    public readonly array $data;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = \array_map(static fn(array $x): PushCredential => new PushCredential($x), self::maps($data, 'data'));
    }

    protected function derived(): array
    {
        $out = [];
        if (\array_key_exists('data', $this->wireData())) {
            $out['data'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->data);
        }

        return $out;
    }
}
