<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Model\CartEventsResult;

/**
 * Cart events from your server (SPEC section 38), scope `conversions:write`. They go to the same place as the website's
 * cart events: the customer's Customer Trail, their cart (what is in it now) and the flows that start on cart events.
 * Cart events are never goals, never charged and never on a meter. The customer ID is never logged.
 *
 * @phpstan-type CartEvent array{eventId: string, type: string, productId?: ?string, quantity?: ?int, unitAmountMinor?: ?int, currency?: ?string, occurredAt?: \DateTimeInterface|string|null}
 * @phpstan-type ReportCartEventsParams array{customerId?: ?string, clickId?: ?string, consent?: ?array<string, mixed>, events: list<CartEvent>}
 */
final class Carts
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Send cart events (`POST /v1/carts/events`). Send `customerId` (your customer ID for the signed-in customer) or
     * `clickId`; in private mode the API refuses `customerId` (`PrivateModeFieldRejectedException`), so send `clickId`
     * there. `consent` is the four-purpose consent array, as on goals.
     *
     * Events (at most 50): `eventId` (your own ID, 8 to 64 letters, digits, `-` or `_`: an event sent again is applied
     * once), `type` (`add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started`), and optionally `productId`
     * (needed for `add_to_cart` and `remove_from_cart`), `quantity`, `unitAmountMinor` (the price of one unit in minor
     * units), `currency` and `occurredAt` (a `DateTimeInterface` or an RFC 3339 string; default now). Events older than
     * 7 days are dropped.
     *
     * ```php
     * $result = $clikgate->carts->reportEvents([
     *     'customerId' => (string) $user->id,
     *     'events' => [['eventId' => $eventId, 'type' => 'add_to_cart', 'productId' => 'sku_123', 'quantity' => 2, 'unitAmountMinor' => 450000, 'currency' => 'NGN']],
     * ]);
     * echo $result->accepted;
     * ```
     *
     * @param ReportCartEventsParams $params
     * @param array<string, mixed>   $requestOptions
     */
    public function reportEvents(array $params, array $requestOptions = []): CartEventsResult
    {
        $body = self::body($params, $this->core->requester->nowMs());
        $req = (new ApiRequest('POST', '/v1/carts/events'))->withBody($body)->withOptions($requestOptions);
        [, $data] = $this->core->requester->request($req);

        return new CartEventsResult(Links::arr($data));
    }

    /**
     * The wire body, checked: at least one event, each an array of fields.
     *
     * @param array<string, mixed> $params
     *
     * @return array<string, mixed>
     */
    private static function body(array $params, int $nowMs): array
    {
        $events = $params['events'] ?? null;
        if (!\is_array($events) || [] === $events || !array_is_list($events)) {
            throw ErrorMapper::local('invalid_argument', 'Send at least one cart event (a list of events).', 'events');
        }
        $wire = [];
        foreach ($events as $i => $event) {
            $wire[] = Installations::atIndex($i, static function () use ($event, $nowMs): array {
                if (!\is_array($event) || ([] !== $event && array_is_list($event))) {
                    throw ErrorMapper::local('invalid_argument', 'Each cart event must be an array of fields.', 'events');
                }

                return Referrals::defined([
                    'event_id' => $event['eventId'] ?? null,
                    'type' => $event['type'] ?? null,
                    'product_id' => $event['productId'] ?? null,
                    'quantity' => $event['quantity'] ?? null,
                    'unit_amount_minor' => $event['unitAmountMinor'] ?? null,
                    'currency' => $event['currency'] ?? null,
                    'occurred_at' => Installations::timeWire($event['occurredAt'] ?? null, $nowMs, 'occurred_at'),
                ]);
            });
        }

        return Referrals::defined([
            'customer_id' => $params['customerId'] ?? null,
            'click_id' => $params['clickId'] ?? null,
            'consent' => $params['consent'] ?? null,
            'events' => $wire,
        ]);
    }
}
