"""Verified webhook events with typed accessors (SPEC section 29)."""

from __future__ import annotations

from typing import Any, Dict, Literal, Optional, TypedDict, Union, cast

from ._currency import to_referral, to_referrer
from ._models import (
    ConversionObject,
    Creator,
    CreatorCommission,
    CreatorMilestone,
    CreatorReward,
    CreatorUserLink,
    CustomerStatusChange,
    DeviceChange,
    FlowAction,
    FlowConversion,
    FlowEntry,
    FlowStepFailure,
    Install,
    PaymentReport,
    PushCredential,
    Referral,
    ReferralAlreadyReferred,
    Referrer,
    SegmentMembership,
    SendRequestFailure,
    UninstallCheckRequest,
    WebhookGoalEvent,
)

__all__ = ["TypedWebhookEvent", "WebhookEvent"]


_USER_LINK_TYPES = ("partner.user_linked", "partner.user_unlinked")


class WebhookEvent(Dict[str, Any]):
    """A verified webhook event: a ``dict`` (``event["type"]`` keeps working) with read-only attributes and typed accessors.

    Each ``as_…()`` accessor gives the typed ``data.object`` for its family of event types, or ``None`` for any other event.

    Example::

        event = webhooks.verify(body, header, secret)
        referral = event.as_referral()
        if referral is not None and event.type == EventType.REFERRAL_QUALIFIED:
            grant_reward(referral["referrer"]["customer_id"])
    """

    @property
    def id(self) -> str:
        """The event's ID (``evt_…``); dedupe on it: delivery is at-least-once."""
        return cast(str, self.get("id"))

    @property
    def type(self) -> str:
        """e.g. ``referral.qualified``. Compare with :class:`EventType`."""
        return cast(str, self.get("type"))

    @property
    def api_version(self) -> str:
        return cast(str, self.get("api_version"))

    @property
    def created_at(self) -> str:
        return cast(str, self.get("created_at"))

    @property
    def organization_id(self) -> str:
        return cast(str, self.get("organization_id"))

    @property
    def livemode(self) -> bool:
        return cast(bool, self.get("livemode"))

    @property
    def data(self) -> Dict[str, Any]:
        """The raw ``data`` (``{"object": …, "previous_attributes": …}``)."""
        data = self.get("data")
        return data if isinstance(data, dict) else {}

    def _object(self, family: str) -> Optional[Dict[str, Any]]:
        t = self.get("type")
        if not isinstance(t, str) or not t.startswith(family + "."):
            return None
        obj = self.data.get("object")
        return obj if isinstance(obj, dict) else None

    def as_referral(self) -> Optional[Referral]:
        """``referral.*``: the referral, with reward amounts; else ``None``."""
        obj = self._object("referral")
        return None if obj is None else to_referral(obj)

    def as_referrer(self) -> Optional[Referrer]:
        """``referrer.*``: the referrer; else ``None``."""
        o = self._object("referrer")
        return None if o is None else to_referrer(o)

    def as_goal_event(self) -> Optional[WebhookGoalEvent]:
        """``goal.completed`` / ``goal.reversed``: the goal event as webhooks show it; else ``None``."""
        return cast(Optional[WebhookGoalEvent], self._object("goal"))

    def as_install(self) -> Optional[Install]:
        """``install.*``: the install; else ``None``."""
        return cast(Optional[Install], self._object("install"))

    def as_payment(self) -> Optional[PaymentReport]:
        """``payment.*``: the payment report; else ``None``."""
        return cast(Optional[PaymentReport], self._object("payment"))

    def as_conversion(self) -> Optional[ConversionObject]:
        """``conversion.*``: the conversion; else ``None``."""
        return cast(Optional[ConversionObject], self._object("conversion"))

    def as_device_change(self) -> Optional[DeviceChange]:
        """``person.device_changed``: the device change; else ``None``."""
        if self.get("type") != "person.device_changed":
            return None
        obj = self.data.get("object")
        return cast(DeviceChange, obj) if isinstance(obj, dict) else None

    def as_already_referred(self) -> Optional[ReferralAlreadyReferred]:
        """``referral.already_referred``: the attempt's IDs and the referral and programme that got the credit; else ``None``."""
        if self.get("type") != "referral.already_referred":
            return None
        return cast(Optional[ReferralAlreadyReferred], self._object("referral"))

    def as_customer_status_change(self) -> Optional[CustomerStatusChange]:
        """``customer.status_changed``: the customer ID, the new and previous status and when; else ``None``."""
        if self.get("type") != "customer.status_changed":
            return None
        obj = self.data.get("object")
        return cast(CustomerStatusChange, obj) if isinstance(obj, dict) else None

    def as_segment_membership(self) -> Optional[SegmentMembership]:
        """``segment.entered`` / ``segment.left``: the customer ID, the segment ID and when; else ``None``."""
        if self.get("type") not in ("segment.entered", "segment.left"):
            return None
        obj = self.data.get("object")
        return cast(SegmentMembership, obj) if isinstance(obj, dict) else None

    def _typed_object(self, *types: str) -> Optional[Dict[str, Any]]:
        if self.get("type") not in types:
            return None
        obj = self.data.get("object")
        return obj if isinstance(obj, dict) else None

    def as_flow_entry(self) -> Optional[FlowEntry]:
        """``flow.entered`` / ``flow.exited``: the person's entry into the flow (``exit_reason`` and ``ended_at`` on
        ``flow.exited``); else ``None``."""
        return cast(Optional[FlowEntry], self._typed_object("flow.entered", "flow.exited"))

    def as_flow_conversion(self) -> Optional[FlowConversion]:
        """``flow.converted``: the conversion credited to the flow; else ``None``."""
        return cast(Optional[FlowConversion], self._typed_object("flow.converted"))

    def as_flow_step_failure(self) -> Optional[FlowStepFailure]:
        """``flow.step_failed``: the step that could not be done, why and how many attempts; else ``None``."""
        return cast(Optional[FlowStepFailure], self._typed_object("flow.step_failed"))

    def as_flow_action(self) -> Optional[FlowAction]:
        """``flow.action``: what a flow's "Tell your server" step sends (``event_name``, ``details``, ``in_quiet_hours``,
        ``test``, ``customer_id``); else ``None``. ``event_name`` and ``customer_id`` are ``None`` when the event leaves
        them out. Never log ``details`` or ``customer_id``."""
        obj = self._typed_object("flow.action")
        if obj is None:
            return None
        action = dict(obj)
        action.setdefault("event_name", None)
        action.setdefault("customer_id", None)
        return cast(FlowAction, action)

    def as_uninstall_check_request(self) -> Optional[UninstallCheckRequest]:
        """``installation.uninstall_check_requested``: installations for your server to check with its own silent push
        (``id``, ``app_id``, ``platform``, ``respond_by``, ``installations``); else ``None``. Answer each one with
        ``check_request_id=request["id"]`` before ``respond_by``. The fields only ``get_check_request`` gives
        (``status``, ``reason``, ``sent_at``, ``installations_count``, ``answered_count``) are ``None`` here."""
        obj = self._typed_object("installation.uninstall_check_requested")
        if obj is None:
            return None
        request = dict(obj)
        for key in ("status", "reason", "sent_at", "installations_count", "answered_count"):
            request.setdefault(key, None)
        return cast(UninstallCheckRequest, request)

    def as_push_credential(self) -> Optional[PushCredential]:
        """``app.push_credentials_invalid``: Apple or Firebase refused the app's stored push key. Gives the key's
        :class:`PushCredential` (``status`` ``invalid``, ``last_error``; never the key); the event's
        ``provider_reason`` and ``http_status`` stay in ``event.data``. Else ``None``. Upload a new key with
        ``push.set_apns_credentials`` or ``push.set_fcm_credentials``."""
        return cast(Optional[PushCredential], self._typed_object("app.push_credentials_invalid"))

    def as_send_request_failure(self) -> Optional[SendRequestFailure]:
        """``send_request.failed``: a message for your own server that wasn't sent, and why (``code``); else ``None``.
        ``customer_id`` is ``None`` when the event leaves it out. Never log it. (``send_request.created`` goes to
        ``messages.handle_event``.)"""
        obj = self._typed_object("send_request.failed")
        return None if obj is None else cast(SendRequestFailure, {"customer_id": None, **obj})

    def as_creator_reward(self) -> Optional[CreatorReward]:
        """``partner_reward.*``: a creator's reward (an in-app reward to give on ``partner_reward.delivery_requested``,
        once per ``idempotency_key``); else ``None``. Never log ``external_user_id``, ``partner`` or ``customer_id``."""
        return cast(Optional[CreatorReward], self._object("partner_reward"))

    def as_creator_commission(self) -> Optional[CreatorCommission]:
        """``partner_earning.*``: a creator's earning (to decide on with ``partner_earning.decision_needed``); else
        ``None``. Never log ``decision_note`` or ``customer_id``."""
        return cast(Optional[CreatorCommission], self._object("partner_earning"))

    def as_creator(self) -> Optional[Creator]:
        """``partner.*`` except ``partner.user_linked`` / ``partner.user_unlinked``: the creator; else ``None``."""
        if self.get("type") in _USER_LINK_TYPES:
            return None
        return cast(Optional[Creator], self._object("partner"))

    def as_creator_user_link(self) -> Optional[CreatorUserLink]:
        """``partner.user_linked`` / ``partner.user_unlinked``: the creator's link to a user of your app
        (``external_user_id`` is ``None`` on unlink); else ``None``. Never log ``external_user_id``."""
        return cast(Optional[CreatorUserLink], self._typed_object(*_USER_LINK_TYPES))

    def as_creator_milestone(self) -> Optional[CreatorMilestone]:
        """``partner_milestone.*``: a milestone a creator reached; else ``None``."""
        return cast(Optional[CreatorMilestone], self._object("partner_milestone"))

    def typed(self) -> TypedWebhookEvent:
        """The same event typed as :data:`TypedWebhookEvent`, narrowed by ``e["type"] == "referral.qualified"``.

        Example::

            e = event.typed()
            if e["type"] == "referral.qualified":
                print(e["data"]["object"]["referrer"]["customer_user_id"])
        """
        return cast("TypedWebhookEvent", self)


class ReferralEventData(TypedDict, total=False):
    object: Referral
    previous_attributes: Optional[Dict[str, Any]]


class ReferralWebhookEvent(TypedDict, total=False):
    """A ``referral.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "referral.created",
        "referral.disqualified",
        "referral.holding",
        "referral.qualified",
        "referral.referee_uninstalled",
        "referral.rejected",
        "referral.step_completed",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: ReferralEventData


class ReferrerEventData(TypedDict, total=False):
    object: Referrer
    previous_attributes: Optional[Dict[str, Any]]


class ReferrerWebhookEvent(TypedDict, total=False):
    """A ``referrer.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "referrer.blocked",
        "referrer.created",
        "referrer.quality_changed",
        "referrer.unblocked",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: ReferrerEventData


class GoalEventData(TypedDict, total=False):
    object: WebhookGoalEvent
    previous_attributes: Optional[Dict[str, Any]]


class GoalWebhookEvent(TypedDict, total=False):
    """A ``goal.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "goal.completed",
        "goal.reversed",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: GoalEventData


class InstallEventData(TypedDict, total=False):
    object: Install
    previous_attributes: Optional[Dict[str, Any]]


class InstallWebhookEvent(TypedDict, total=False):
    """A ``install.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "install.attributed",
        "install.attribution_updated",
        "install.organic",
        "install.uninstall_reverted",
        "install.uninstalled",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: InstallEventData


class PaymentEventData(TypedDict, total=False):
    object: PaymentReport
    previous_attributes: Optional[Dict[str, Any]]


class PaymentWebhookEvent(TypedDict, total=False):
    """A ``payment.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "payment.not_confirmed",
        "payment.refunded",
        "payment.rejected",
        "payment.verified",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: PaymentEventData


class ConversionEventData(TypedDict, total=False):
    object: ConversionObject
    previous_attributes: Optional[Dict[str, Any]]


class ConversionWebhookEvent(TypedDict, total=False):
    """A ``conversion.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "conversion.attributed",
        "conversion.reversed",
        "conversion.unattributed",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: ConversionEventData


class AlreadyReferredEventData(TypedDict, total=False):
    object: ReferralAlreadyReferred
    previous_attributes: Optional[Dict[str, Any]]


class AlreadyReferredWebhookEvent(TypedDict, total=False):
    """A ``referral.already_referred`` event: the person was credited in another programme first."""

    id: str
    object: Literal["event"]
    type: Literal["referral.already_referred"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: AlreadyReferredEventData


class DeviceChangeEventData(TypedDict, total=False):
    object: DeviceChange
    previous_attributes: Optional[Dict[str, Any]]


class DeviceChangeWebhookEvent(TypedDict, total=False):
    """A ``person.device_changed`` event."""

    id: str
    object: Literal["event"]
    type: Literal["person.device_changed"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: DeviceChangeEventData


class CustomerStatusEventData(TypedDict, total=False):
    object: CustomerStatusChange
    previous_attributes: Optional[Dict[str, Any]]


class CustomerStatusWebhookEvent(TypedDict, total=False):
    """A ``customer.status_changed`` event."""

    id: str
    object: Literal["event"]
    type: Literal["customer.status_changed"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: CustomerStatusEventData


class SegmentMembershipEventData(TypedDict, total=False):
    object: SegmentMembership
    previous_attributes: Optional[Dict[str, Any]]


class SegmentMembershipWebhookEvent(TypedDict, total=False):
    """A ``segment.entered`` or ``segment.left`` event."""

    id: str
    object: Literal["event"]
    type: Literal["segment.entered", "segment.left"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: SegmentMembershipEventData


class FlowEntryEventData(TypedDict, total=False):
    object: FlowEntry
    previous_attributes: Optional[Dict[str, Any]]


class FlowEntryWebhookEvent(TypedDict, total=False):
    """A ``flow.entered`` or ``flow.exited`` event."""

    id: str
    object: Literal["event"]
    type: Literal["flow.entered", "flow.exited"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: FlowEntryEventData


class FlowConversionEventData(TypedDict, total=False):
    object: FlowConversion
    previous_attributes: Optional[Dict[str, Any]]


class FlowConversionWebhookEvent(TypedDict, total=False):
    """A ``flow.converted`` event."""

    id: str
    object: Literal["event"]
    type: Literal["flow.converted"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: FlowConversionEventData


class FlowStepFailureEventData(TypedDict, total=False):
    object: FlowStepFailure
    previous_attributes: Optional[Dict[str, Any]]


class FlowStepFailureWebhookEvent(TypedDict, total=False):
    """A ``flow.step_failed`` event."""

    id: str
    object: Literal["event"]
    type: Literal["flow.step_failed"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: FlowStepFailureEventData


class FlowActionEventData(TypedDict, total=False):
    object: FlowAction
    previous_attributes: Optional[Dict[str, Any]]


class FlowActionWebhookEvent(TypedDict, total=False):
    """A ``flow.action`` event."""

    id: str
    object: Literal["event"]
    type: Literal["flow.action"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: FlowActionEventData


class UninstallCheckRequestEventData(TypedDict, total=False):
    object: UninstallCheckRequest
    previous_attributes: Optional[Dict[str, Any]]


class UninstallCheckRequestWebhookEvent(TypedDict, total=False):
    """An ``installation.uninstall_check_requested`` event."""

    id: str
    object: Literal["event"]
    type: Literal["installation.uninstall_check_requested"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: UninstallCheckRequestEventData


class PushCredentialEventData(TypedDict, total=False):
    object: PushCredential
    previous_attributes: Optional[Dict[str, Any]]
    #: Apple's or Firebase's reason for refusing the key.
    provider_reason: Optional[str]
    #: The HTTP status of Apple's or Firebase's answer.
    http_status: Optional[int]


class PushCredentialWebhookEvent(TypedDict, total=False):
    """An ``app.push_credentials_invalid`` event."""

    id: str
    object: Literal["event"]
    type: Literal["app.push_credentials_invalid"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: PushCredentialEventData


class SendRequestFailureEventData(TypedDict, total=False):
    object: SendRequestFailure
    previous_attributes: Optional[Dict[str, Any]]


class SendRequestFailureWebhookEvent(TypedDict, total=False):
    """A ``send_request.failed`` event."""

    id: str
    object: Literal["event"]
    type: Literal["send_request.failed"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: SendRequestFailureEventData


class CreatorRewardEventData(TypedDict, total=False):
    object: CreatorReward
    previous_attributes: Optional[Dict[str, Any]]


class CreatorRewardWebhookEvent(TypedDict, total=False):
    """A ``partner_reward.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "partner_reward.delivery_failed",
        "partner_reward.delivery_overdue",
        "partner_reward.delivery_requested",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: CreatorRewardEventData


class CreatorCommissionEventData(TypedDict, total=False):
    object: CreatorCommission
    previous_attributes: Optional[Dict[str, Any]]


class CreatorCommissionWebhookEvent(TypedDict, total=False):
    """A ``partner_earning.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal[
        "partner_earning.approved", "partner_earning.decision_needed", "partner_earning.hold_extended", "partner_earning.rejected"
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: CreatorCommissionEventData


class CreatorEventData(TypedDict, total=False):
    object: Creator
    previous_attributes: Optional[Dict[str, Any]]


class CreatorWebhookEvent(TypedDict, total=False):
    """A ``partner.*`` event other than ``partner.user_linked`` / ``partner.user_unlinked``."""

    id: str
    object: Literal["event"]
    type: Literal["partner.approved"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: CreatorEventData


class CreatorUserLinkEventData(TypedDict, total=False):
    object: CreatorUserLink
    previous_attributes: Optional[Dict[str, Any]]


class CreatorUserLinkWebhookEvent(TypedDict, total=False):
    """A ``partner.user_linked`` or ``partner.user_unlinked`` event."""

    id: str
    object: Literal["event"]
    type: Literal["partner.user_linked", "partner.user_unlinked"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: CreatorUserLinkEventData


class CreatorMilestoneEventData(TypedDict, total=False):
    object: CreatorMilestone
    previous_attributes: Optional[Dict[str, Any]]


class CreatorMilestoneWebhookEvent(TypedDict, total=False):
    """A ``partner_milestone.*`` event."""

    id: str
    object: Literal["event"]
    type: Literal["partner_milestone.reached"]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: CreatorMilestoneEventData


class OtherEventData(TypedDict, total=False):
    object: Dict[str, Any]
    previous_attributes: Optional[Dict[str, Any]]


class OtherWebhookEvent(TypedDict, total=False):
    """Every other event type this SDK release knows."""

    id: str
    object: Literal["event"]
    type: Literal[
        "ab_test.likely_winner",
        "alert.resolved",
        "alert.triggered",
        "app.reengaged",
        "app_banner.paused",
        "app_banner.published",
        "campaign.paused",
        "campaign.resumed",
        "challenge.cancelled",
        "challenge.ended",
        "challenge.finalized",
        "challenge.scheduled",
        "challenge.started",
        "click.created",
        "code.redeemed",
        "credit_note.issued",
        "domain.group_changed",
        "domain.settings_updated",
        "domain.status_changed",
        "fraud.install_flagged",
        "funnel.stuck",
        "identity.duplicate_detected",
        "inapp_message.ended",
        "inapp_message.paused",
        "inapp_message.published",
        "invoice.issued",
        "invoice.paid",
        "invoice.voided",
        "job.completed",
        "leaderboard.period_closed",
        "leaderboard.period_finalized",
        "leaderboard.rank_changed",
        "leaderboard.target_reached",
        "leaderboard.target_revoked",
        "link.archived",
        "link.created",
        "link.destination_changed",
        "link.expired",
        "link.flagged",
        "link.paused",
        "link.resumed",
        "link.stats.hourly",
        "link.updated",
        "organization.deleted",
        "organization.feature_changed",
        "organization.feature_data_purged",
        "partner_payout.paid",
        "partner_reward.applied",
        "partner_reward.approved",
        "partner_reward.removed",
        "partner_reward.reversed",
        "privacy.request_completed",
        "receipt.issued",
        "sale.matched",
        "sale.refunded",
        "send_request.created",
        "skan.postback_received",
        "subscription.activated",
        "subscription.cancelled",
        "subscription.changed",
        "subscription.expired",
        "subscription.grace_started",
        "subscription.renewed",
        "subscription.trial_converted",
        "subscription.trial_ended",
        "subscription.trial_extended",
        "subscription.trial_started",
        "subscription.updated",
        "usage.threshold_reached",
        "webhook.test",
        "webhook_endpoint.disabled",
        "whatsapp.conversation_attributed",
    ]
    api_version: str
    created_at: str
    organization_id: str
    livemode: bool
    data: OtherEventData


#: Every webhook event this SDK release knows, discriminated by ``type`` (``event.typed()``).
TypedWebhookEvent = Union[
    ReferralWebhookEvent,
    AlreadyReferredWebhookEvent,
    ReferrerWebhookEvent,
    GoalWebhookEvent,
    InstallWebhookEvent,
    PaymentWebhookEvent,
    ConversionWebhookEvent,
    DeviceChangeWebhookEvent,
    CustomerStatusWebhookEvent,
    SegmentMembershipWebhookEvent,
    FlowEntryWebhookEvent,
    FlowConversionWebhookEvent,
    FlowStepFailureWebhookEvent,
    FlowActionWebhookEvent,
    UninstallCheckRequestWebhookEvent,
    PushCredentialWebhookEvent,
    SendRequestFailureWebhookEvent,
    CreatorRewardWebhookEvent,
    CreatorCommissionWebhookEvent,
    CreatorWebhookEvent,
    CreatorUserLinkWebhookEvent,
    CreatorMilestoneWebhookEvent,
    OtherWebhookEvent,
]
