<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A website message's results for a period: totals, by variant and by page. */
final class WebsiteMessageResults extends Model
{
    public readonly string $object;
    public readonly string $messageId;
    public readonly ?string $dateFrom;
    public readonly ?string $dateTo;
    public readonly ?WebsiteResultTotals $totals;
    /** @var list<WebsiteResultRow> */
    public readonly array $variants;
    /** @var list<WebsiteResultRow> */
    public readonly array $pages;
    public readonly ?string $verdict;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->messageId = self::string($data, 'message_id');
        $this->dateFrom = self::str($data, 'date_from');
        $this->dateTo = self::str($data, 'date_to');
        $m = self::map($data, 'totals');
        $this->totals = null === $m ? null : new WebsiteResultTotals($m);
        $this->variants = \array_map(static fn(array $x): WebsiteResultRow => new WebsiteResultRow($x), self::maps($data, 'variants'));
        $this->pages = \array_map(static fn(array $x): WebsiteResultRow => new WebsiteResultRow($x), self::maps($data, 'pages'));
        $this->verdict = self::str($data, 'verdict');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (null !== $this->totals) {
            $out['totals'] = $this->totals->toArray();
        }
        if (\array_key_exists('variants', $wire)) {
            $out['variants'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->variants);
        }
        if (\array_key_exists('pages', $wire)) {
            $out['pages'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->pages);
        }

        return $out;
    }
}
