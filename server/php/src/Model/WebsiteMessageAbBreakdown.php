<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A website message's A/B test split by a category. */
final class WebsiteMessageAbBreakdown extends Model
{
    public readonly string $object;
    public readonly string $messageId;
    public readonly string $category;
    public readonly ?string $currency;
    /** @var list<WebsiteBreakdownRow> */
    public readonly array $rows;
    public readonly ?string $note;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->messageId = self::string($data, 'message_id');
        $this->category = self::string($data, 'category');
        $this->currency = self::str($data, 'currency');
        $this->rows = \array_map(static fn(array $x): WebsiteBreakdownRow => new WebsiteBreakdownRow($x), self::maps($data, 'rows'));
        $this->note = self::str($data, 'note');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('rows', $wire)) {
            $out['rows'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->rows);
        }

        return $out;
    }
}
