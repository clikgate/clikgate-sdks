<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One page of a customer's timeline, newest first. The next page: `timeline($id, ['before' => $page->nextCursor])`. */
final class CustomerTimeline extends Model
{
    /** The Customer Trail id (`ctm_…`). */
    public readonly string $customer;
    public readonly ?string $identifiedAt;
    /** Where the "first payment" divider goes. */
    public readonly ?string $firstPaymentAt;
    /** @var list<TimelineEntry> */
    public readonly array $data;
    public readonly bool $hasMore;
    public readonly ?string $nextCursor;
    public readonly bool $livemode;

    /** @param array<string, mixed> $wire */
    public function __construct(array $wire)
    {
        parent::__construct($wire);
        $this->customer = self::string($wire, 'customer');
        $this->identifiedAt = self::str($wire, 'identified_at');
        $this->firstPaymentAt = self::str($wire, 'first_payment_at');
        $this->data = \array_map(static fn(array $e): TimelineEntry => new TimelineEntry($e), self::maps($wire, 'data'));
        $this->hasMore = self::bool($wire, 'has_more') ?? false;
        $this->nextCursor = self::str($wire, 'next_cursor');
        $this->livemode = self::bool($wire, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        return ['data' => \array_map(static fn(Model $m): array => $m->toArray(), $this->data)];
    }
}
