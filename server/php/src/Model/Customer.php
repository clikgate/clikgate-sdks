<?php

declare(strict_types=1);

namespace Clikgate\Model;

/**
 * One customer of the Customer Trail, by your own customer ID. Amounts are confirmed payments so far (history, never
 * a forecast). `segments` and `attributes` are filled by `customers->get()` and `customers->setAttributes()`.
 */
final class Customer extends Model
{
    /** The Customer Trail id (`ctm_…`). */
    public readonly string $id;
    /** Your customer ID (the one identify sent); null in private mode. */
    public readonly ?string $customerId;
    /** False when the ID came without an identity token. */
    public readonly bool $customerIdVerified;
    /** @var array<string, mixed> `channel`, `campaign_id`, `link_id`, `partner_id` */
    public readonly array $firstArrivedFrom;
    public readonly bool $referred;
    /** @var array<string, mixed>|null `referrer_id`, `customer_id` (never a name) */
    public readonly ?array $referredBy;
    public readonly ?string $firstSeenAt;
    public readonly ?string $identifiedAt;
    /** Null for organisations without an app. */
    public readonly ?bool $appInstalled;
    public readonly ?string $appPlatform;
    public readonly ?string $appLanguage;
    public readonly ?string $country;
    public readonly int $confirmedPayments;
    /** @var array<string, mixed> `amount_minor`, `currency`: confirmed payments so far in the reporting currency */
    public readonly array $paidSoFar;
    /** @var array<string, int> confirmed payments so far per currency, in minor units */
    public readonly array $paidByCurrency;
    public readonly ?string $firstPaymentAt;
    public readonly ?string $lastPaymentAt;
    public readonly ?int $averagePaymentMinor;
    public readonly int $goalsReached;
    public readonly int $friendsReferred;
    public readonly int $friendsReferredPaid;
    public readonly ?int $inappSeen;
    public readonly ?int $inappTapped;
    /** @var array<string, mixed>|null `type`, `at`, `goal_key`, `link_id`, `message_id`, `platform` */
    public readonly ?array $lastActivity;
    /** @var array<string, mixed> `key` (new, first_time_buyer, repeat, inactive), `name` (your name for it), `changed_at` */
    public readonly array $status;
    /** @var list<array<string, mixed>>|null the segments the customer is in now: `id`, `name` */
    public readonly ?array $segments;
    /** @var array<string, mixed>|null your custom attributes */
    public readonly ?array $attributes;
    /** @var list<string>|null the customer's tags (`customers->setTags()`) */
    public readonly ?array $tags;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->customerId = self::str($data, 'customer_id');
        $this->customerIdVerified = self::bool($data, 'customer_id_verified') ?? false;
        $this->firstArrivedFrom = self::map($data, 'first_arrived_from') ?? [];
        $this->referred = self::bool($data, 'referred') ?? false;
        $this->referredBy = self::map($data, 'referred_by');
        $this->firstSeenAt = self::str($data, 'first_seen_at');
        $this->identifiedAt = self::str($data, 'identified_at');
        $this->appInstalled = self::bool($data, 'app_installed');
        $this->appPlatform = self::str($data, 'app_platform');
        $this->appLanguage = self::str($data, 'app_language');
        $this->country = self::str($data, 'country');
        $this->confirmedPayments = self::int($data, 'confirmed_payments') ?? 0;
        $this->paidSoFar = self::map($data, 'paid_so_far') ?? [];
        $byCurrency = [];
        foreach (self::map($data, 'paid_by_currency') ?? [] as $currency => $minor) {
            if (\is_int($minor)) {
                $byCurrency[(string) $currency] = $minor;
            }
        }
        $this->paidByCurrency = $byCurrency;
        $this->firstPaymentAt = self::str($data, 'first_payment_at');
        $this->lastPaymentAt = self::str($data, 'last_payment_at');
        $this->averagePaymentMinor = self::int($data, 'average_payment_minor');
        $this->goalsReached = self::int($data, 'goals_reached') ?? 0;
        $this->friendsReferred = self::int($data, 'friends_referred') ?? 0;
        $this->friendsReferredPaid = self::int($data, 'friends_referred_paid') ?? 0;
        $this->inappSeen = self::int($data, 'inapp_seen');
        $this->inappTapped = self::int($data, 'inapp_tapped');
        $this->lastActivity = self::map($data, 'last_activity');
        $this->status = self::map($data, 'status') ?? [];
        $this->segments = \is_array($data['segments'] ?? null) ? self::maps($data, 'segments') : null;
        $this->attributes = self::map($data, 'attributes');
        $this->tags = \is_array($data['tags'] ?? null) ? self::strings($data, 'tags') : null;
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    /** The status key: `new`, `first_time_buyer`, `repeat` or `inactive`. */
    public function statusKey(): ?string
    {
        return self::str($this->status, 'key');
    }
}
