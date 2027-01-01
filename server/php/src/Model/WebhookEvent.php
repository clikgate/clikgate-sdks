<?php

declare(strict_types=1);

namespace Clikgate\Model;

use Clikgate\Enum\EventType;

/**
 * A verified webhook event. `data` is the raw payload (and `$event['type']`, `$event['data']['object']` keep
 * working); the `as…()` accessors give the typed object, or null for an event of another family.
 *
 * ```php
 * $event = Webhooks::verify($rawBody, $signature, $secret);
 * $referral = $event->asReferral();          // null unless a referral.* event
 * if (null !== $referral && EventType::ReferralQualified === $event->type) {
 *     grantReward($referral->referrer->customerId, $referral->reward?->referrer?->amount);
 * }
 * ```
 */
final class WebhookEvent extends Model
{
    /** The two events that carry a creator's user link (`partner_user_link`), not the creator. */
    private const USER_LINK_TYPES = ['partner.user_linked', 'partner.user_unlinked'];

    /** `evt_…`: dedupe on it, delivery is at-least-once. */
    public readonly string $id;
    /** e.g. `referral.qualified`; compare with the {@see EventType} constants. */
    public readonly string $type;
    public readonly string $apiVersion;
    public readonly string $createdAt;
    public readonly string $organizationId;
    public readonly bool $livemode;
    /** @var array<string, mixed> the raw payload: `object`, `previous_attributes`, … */
    public readonly array $data;

    /** @param array<string, mixed> $event */
    public function __construct(array $event)
    {
        parent::__construct($event);
        $this->id = self::string($event, 'id');
        $this->type = self::string($event, 'type');
        $this->apiVersion = self::string($event, 'api_version');
        $this->createdAt = self::string($event, 'created_at');
        $this->organizationId = self::string($event, 'organization_id');
        $this->livemode = self::bool($event, 'livemode') ?? false;
        $this->data = self::map($event, 'data') ?? [];
    }

    /** The type when this SDK release lists it in {@see EventType}, else null (compare `$event->type` with the constants directly). */
    public function eventType(): ?string
    {
        return EventType::isKnown($this->type) ? $this->type : null;
    }

    /** `referral.*`: the referral, with reward amounts; else null. */
    public function asReferral(): ?Referral
    {
        $o = $this->objectOf('referral');

        return null === $o ? null : new Referral($o);
    }

    /** `referrer.*`: the referrer; else null. */
    public function asReferrer(): ?Referrer
    {
        $o = $this->objectOf('referrer');

        return null === $o ? null : new Referrer($o);
    }

    /** `goal.completed` / `goal.reversed`: the goal event as webhooks show it; else null. */
    public function asGoalEvent(): ?GoalEvent
    {
        $o = $this->objectOf('goal');

        return null === $o ? null : new GoalEvent($o);
    }

    /** `install.*`: the install; else null. */
    public function asInstall(): ?Install
    {
        $o = $this->objectOf('install');

        return null === $o ? null : new Install($o);
    }

    /** `payment.*`: the payment report; else null. */
    public function asPayment(): ?PaymentReport
    {
        $o = $this->objectOf('payment');

        return null === $o ? null : new PaymentReport($o);
    }

    /** `conversion.*`: the conversion; else null. */
    public function asConversion(): ?Conversion
    {
        $o = $this->objectOf('conversion');

        return null === $o ? null : new Conversion($o);
    }

    /** `person.device_changed`: the device change; else null. */
    public function asDeviceChange(): ?DeviceChange
    {
        if ('person.device_changed' !== $this->type) {
            return null;
        }
        $o = self::map($this->data, 'object');

        return null === $o ? null : new DeviceChange($o);
    }

    /** `referral.already_referred`: the attempt's IDs and the referral and programme that got the credit; else null. */
    public function asAlreadyReferred(): ?ReferralAlreadyReferred
    {
        if ('referral.already_referred' !== $this->type) {
            return null;
        }
        $o = $this->objectOf('referral');

        return null === $o ? null : new ReferralAlreadyReferred($o);
    }

    /** `customer.status_changed`: the customer ID, the new and previous status and when; else null. */
    public function asCustomerStatusChange(): ?CustomerStatusChange
    {
        $o = $this->exactObject(['customer.status_changed']);

        return null === $o ? null : new CustomerStatusChange($o);
    }

    /** `segment.entered` / `segment.left`: the customer ID, the segment ID and when; else null. */
    public function asSegmentMembership(): ?SegmentMembership
    {
        $o = $this->exactObject(['segment.entered', 'segment.left']);

        return null === $o ? null : new SegmentMembership($o);
    }

    /** `flow.entered` / `flow.exited`: the flow, the entry and the customer ID (null when unknown, and in private mode); else null. */
    public function asFlowEntry(): ?FlowEntry
    {
        $o = $this->exactObject(['flow.entered', 'flow.exited']);

        return null === $o ? null : new FlowEntry($o);
    }

    /** `flow.converted`: the flow, the entry, the conversion and its amount; else null. */
    public function asFlowConversion(): ?FlowConversion
    {
        $o = $this->exactObject(['flow.converted']);

        return null === $o ? null : new FlowConversion($o);
    }

    /** `flow.step_failed`: the step that could not run, why and after how many attempts; else null. */
    public function asFlowStepFailure(): ?FlowStepFailure
    {
        $o = $this->exactObject(['flow.step_failed']);

        return null === $o ? null : new FlowStepFailure($o);
    }

    /** `flow.action`: what a flow's "Tell your server" step sends (the event name, `details`, quiet hours, the customer ID); else null. */
    public function asFlowAction(): ?FlowAction
    {
        $o = $this->exactObject(['flow.action']);

        return null === $o ? null : new FlowAction($o);
    }

    /**
     * `installation.uninstall_check_requested`: installations for your server to check with its own silent push
     * (installation IDs only, never device tokens or customer IDs); else null. Answer each before `respondBy`.
     */
    public function asUninstallCheckRequest(): ?UninstallCheckRequest
    {
        $o = $this->exactObject([EventType::InstallationUninstallCheckRequested]);

        return null === $o ? null : new UninstallCheckRequest($o);
    }

    /**
     * `app.push_credentials_invalid`: Apple or Firebase refused the app's stored push key. The key's
     * `PushCredential` (`status` `invalid`, `lastError`; never the key); the event's `provider_reason` and
     * `http_status` stay in `data`. Else null. Upload a new key with `push->setApnsCredentials()` or
     * `setFcmCredentials()`.
     */
    public function asPushCredential(): ?PushCredential
    {
        $o = $this->exactObject([EventType::AppPushCredentialsInvalid]);

        return null === $o ? null : new PushCredential($o);
    }

    /**
     * `send_request.failed`: a message for your own server that wasn't sent, and why; else null.
     * (`send_request.created` goes to `messages->handleEvent()`.)
     */
    public function asSendRequestFailure(): ?SendRequestFailure
    {
        $o = $this->exactObject([EventType::SendRequestFailed]);

        return null === $o ? null : new SendRequestFailure($o);
    }

    /**
     * `partner_reward.*` (`delivery_requested`, `delivery_failed`, `delivery_overdue`, `approved`, `applied` (=
     * delivered), `removed`, `reversed`): the reward as a `CreatorReward`; else null. Store `idempotencyKey` and give
     * the reward once.
     */
    public function asCreatorReward(): ?CreatorReward
    {
        $o = $this->objectOf('partner_reward');

        return null === $o ? null : new CreatorReward($o);
    }

    /** `partner_earning.*` (`decision_needed`, `hold_extended`, `rejected`, …): a `CreatorCommission`; else null. */
    public function asCreatorCommission(): ?CreatorCommission
    {
        $o = $this->objectOf('partner_earning');

        return null === $o ? null : new CreatorCommission($o);
    }

    /**
     * `partner.*` (`approved`, …): the creator, with the fields the event carries; else null. Never matches
     * `partner_reward.*`, `partner_earning.*` or the user link events (use {@see asCreatorUserLink()}).
     */
    public function asCreator(): ?Creator
    {
        if (\in_array($this->type, self::USER_LINK_TYPES, true)) {
            return null;
        }
        $o = $this->objectOf('partner');

        return null === $o ? null : new Creator($o);
    }

    /**
     * `partner.user_linked` and `partner.user_unlinked` exactly: the creator's link to the business's own user
     * (`external_user_id` is null on unlink); else null.
     */
    public function asCreatorUserLink(): ?CreatorUserLink
    {
        $o = $this->exactObject(self::USER_LINK_TYPES);

        return null === $o ? null : new CreatorUserLink($o);
    }

    /** `partner_milestone.*` (`reached`): a `CreatorMilestone`; else null. */
    public function asCreatorMilestone(): ?CreatorMilestone
    {
        $o = $this->objectOf('partner_milestone');

        return null === $o ? null : new CreatorMilestone($o);
    }

    /**
     * @param list<string> $types
     *
     * @return array<string, mixed>|null
     */
    private function exactObject(array $types): ?array
    {
        if (!\in_array($this->type, $types, true)) {
            return null;
        }
        $object = $this->data['object'] ?? null;
        if (!\is_array($object) || ([] !== $object && array_is_list($object))) {
            return null;
        }
        /** @var array<string, mixed> $object */
        return $object;
    }

    /** @return array<string, mixed>|null */
    private function objectOf(string $family): ?array
    {
        if (!str_starts_with($this->type, $family . '.')) {
            return null;
        }
        $object = $this->data['object'] ?? null;
        if (!\is_array($object) || ([] !== $object && array_is_list($object))) {
            return null;
        }
        /** @var array<string, mixed> $object */
        return $object;
    }
}
