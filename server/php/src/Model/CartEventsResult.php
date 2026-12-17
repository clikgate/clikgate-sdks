<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The answer of `carts->reportEvents()`. Cart events are never goals, never charged and never on a meter. */
final class CartEventsResult extends Model
{
    /** `cart_events` */
    public readonly string $object;
    /** Events applied to the customer's cart and Customer Trail. */
    public readonly int $accepted;
    /** Events already applied (the same `eventId`). */
    public readonly int $duplicates;
    /** Events not applied (too old, or missing what their type needs). */
    public readonly int $dropped;
    /**
     * Why nothing was stored (`cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`), or null. A string:
     * new values may be added.
     */
    public readonly ?string $notStored;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->accepted = self::int($data, 'accepted') ?? 0;
        $this->duplicates = self::int($data, 'duplicates') ?? 0;
        $this->dropped = self::int($data, 'dropped') ?? 0;
        $this->notStored = self::str($data, 'not_stored');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
