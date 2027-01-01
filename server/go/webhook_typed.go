package clikgate

import (
	"bytes"
	"encoding/json"
	"strings"
)

// eventObjectBytes is the event's data.object as JSON, when it is a JSON object; else nil. It reads the event's
// kept JSON so every byte (and every digit of every number) is exactly as sent; an event built in code (with no
// kept JSON) uses Data instead.
func (m *WebhookEvent) eventObjectBytes() []byte {
	if len(m.raw) > 0 {
		var shape struct {
			Data struct {
				Object json.RawMessage `json:"object"`
			} `json:"data"`
		}
		// A data that is not an object (or an object that is null) leaves Object empty.
		if json.Unmarshal(m.raw, &shape) != nil {
			return nil
		}
		obj := bytes.TrimSpace(shape.Data.Object)
		if len(obj) == 0 || obj[0] != '{' {
			return nil
		}
		return obj
	}
	obj := m.dataObject()
	if obj == nil {
		return nil
	}
	b, err := encodeJSON(obj)
	if err != nil {
		return nil
	}
	return b
}

// inFamily reports whether the event type is in the family ("referral" matches "referral.qualified").
func (m *WebhookEvent) inFamily(family string) bool {
	return strings.HasPrefix(m.Type, family+".")
}

// isOneOf reports whether the event type is exactly one of types.
func (m *WebhookEvent) isOneOf(types ...string) bool {
	for _, t := range types {
		if m.Type == t {
			return true
		}
	}
	return false
}

// eventObject reads data.object into a new T when match is true; else (or when the object is missing or does
// not fit T) it gives nil.
func eventObject[T any](m *WebhookEvent, match bool) *T {
	if m == nil || !match {
		return nil
	}
	b := m.eventObjectBytes()
	if b == nil {
		return nil
	}
	out := new(T)
	if err := json.Unmarshal(b, out); err != nil {
		return nil
	}
	return out
}

// AsReferral is the referral in a referral.* event (referral.created, referral.qualified, …), with the reward
// amounts filled in; nil for any other event type.
//
//	if referral := event.AsReferral(); referral != nil {
//		fmt.Println(referral.Status)
//	}
func (m *WebhookEvent) AsReferral() *Referral {
	return eventObject[Referral](m, m != nil && m.inFamily("referral"))
}

// AsAlreadyReferred is the object of a referral.already_referred event (someone already referred tried another
// code); nil for any other event type.
//
//	if again := event.AsAlreadyReferred(); again != nil {
//		_ = again
//	}
func (m *WebhookEvent) AsAlreadyReferred() *ReferralAlreadyReferred {
	return eventObject[ReferralAlreadyReferred](m, m != nil && m.Type == EventTypeReferralAlreadyReferred)
}

// AsReferrer is the referrer in a referrer.* event (referrer.blocked, …); nil for any other event type.
//
//	if referrer := event.AsReferrer(); referrer != nil {
//		fmt.Println(referrer.ID)
//	}
func (m *WebhookEvent) AsReferrer() *Referrer {
	return eventObject[Referrer](m, m != nil && m.inFamily("referrer"))
}

// AsGoalEvent is the goal event in a goal.* event (goal.completed, …); nil for any other event type.
//
//	if goal := event.AsGoalEvent(); goal != nil {
//		_ = goal
//	}
func (m *WebhookEvent) AsGoalEvent() *WebhookGoalEvent {
	return eventObject[WebhookGoalEvent](m, m != nil && m.inFamily("goal"))
}

// AsInstall is the install in an install.* event (install.attributed, …); nil for any other event type.
//
//	if install := event.AsInstall(); install != nil {
//		_ = install
//	}
func (m *WebhookEvent) AsInstall() *Install {
	return eventObject[Install](m, m != nil && m.inFamily("install"))
}

// AsPayment is the payment report in a payment.* event (payment.confirmed, …); nil for any other event type.
//
//	if payment := event.AsPayment(); payment != nil {
//		_ = payment
//	}
func (m *WebhookEvent) AsPayment() *PaymentReport {
	return eventObject[PaymentReport](m, m != nil && m.inFamily("payment"))
}

// AsDeviceChange is the object of a person.device_changed event; nil for any other event type.
//
//	if change := event.AsDeviceChange(); change != nil {
//		_ = change
//	}
func (m *WebhookEvent) AsDeviceChange() *DeviceChange {
	return eventObject[DeviceChange](m, m != nil && m.Type == EventTypePersonDeviceChanged)
}

// AsConversion is the conversion in a conversion.* event (conversion.attributed, conversion.reversed, …); nil for
// any other event type.
//
//	if conversion := event.AsConversion(); conversion != nil {
//		fmt.Println(conversion.ID)
//	}
func (m *WebhookEvent) AsConversion() *Conversion {
	return eventObject[Conversion](m, m != nil && m.inFamily("conversion"))
}

// AsCustomerStatusChange is the object of a customer.status_changed event; nil for any other event type.
//
//	if change := event.AsCustomerStatusChange(); change != nil {
//		_ = change
//	}
func (m *WebhookEvent) AsCustomerStatusChange() *CustomerStatusChange {
	return eventObject[CustomerStatusChange](m, m != nil && m.Type == EventTypeCustomerStatusChanged)
}

// AsSegmentMembership is the object of a segment.entered or segment.left event; nil for any other event type.
//
//	if membership := event.AsSegmentMembership(); membership != nil {
//		_ = membership
//	}
func (m *WebhookEvent) AsSegmentMembership() *SegmentMembership {
	return eventObject[SegmentMembership](m, m != nil && m.isOneOf(EventTypeSegmentEntered, EventTypeSegmentLeft))
}

// AsFlowEntry is the entry in a flow.entered or flow.exited event; nil for any other event type. The fields of the
// other type are empty (ExitReason on flow.entered).
//
//	if entry := event.AsFlowEntry(); entry != nil {
//		fmt.Println(entry.FlowID, entry.CustomerID, entry.ExitReason)
//	}
func (m *WebhookEvent) AsFlowEntry() *FlowEntry {
	return eventObject[FlowEntry](m, m != nil && m.isOneOf(EventTypeFlowEntered, EventTypeFlowExited))
}

// AsFlowConversion is the conversion credited to a flow in a flow.converted event; nil for any other event type.
//
//	if conversion := event.AsFlowConversion(); conversion != nil {
//		fmt.Println(conversion.FlowID, conversion.AmountMinor, conversion.Currency)
//	}
func (m *WebhookEvent) AsFlowConversion() *FlowConversion {
	return eventObject[FlowConversion](m, m != nil && m.Type == EventTypeFlowConverted)
}

// AsFlowStepFailure is the failed step in a flow.step_failed event; nil for any other event type.
//
//	if failure := event.AsFlowStepFailure(); failure != nil {
//		fmt.Println(failure.StepID, failure.Reason, failure.Attempts)
//	}
func (m *WebhookEvent) AsFlowStepFailure() *FlowStepFailure {
	return eventObject[FlowStepFailure](m, m != nil && m.Type == EventTypeFlowStepFailed)
}

// AsFlowAction is what a flow's "Tell your server" step sends, in a flow.action event; nil for any other event
// type. Answer with a 2xx status; the flow retries other answers, then sends flow.step_failed. Don't log Details or
// CustomerID.
//
//	if action := event.AsFlowAction(); action != nil {
//		fmt.Println(action.EventName, action.FlowID, action.StepID)
//	}
func (m *WebhookEvent) AsFlowAction() *FlowAction {
	return eventObject[FlowAction](m, m != nil && m.Type == EventTypeFlowAction)
}

// AsUninstallCheckRequest is the request in an installation.uninstall_check_requested event; nil for any other
// event type. Send your own silent push to each installation and report every answer with the request's ID as
// CheckRequestID before RespondBy. The event carries installation IDs only, never device tokens or customer IDs.
//
//	if req := event.AsUninstallCheckRequest(); req != nil {
//		for _, inst := range req.Installations {
//			// push, then ReportUninstalled / ReportStillInstalled / ReportNoPushToken with CheckRequestID: req.ID
//		}
//	}
func (m *WebhookEvent) AsUninstallCheckRequest() *UninstallCheckRequest {
	return eventObject[UninstallCheckRequest](m, m != nil && m.Type == EventTypeInstallationUninstallCheckRequested)
}

// AsPushCredential is the app's push key in an app.push_credentials_invalid event (Apple or Firebase refused it:
// Status invalid, LastError set); nil for any other event type. The event's provider_reason and http_status stay
// in Data. Upload a new key with SetAPNsCredentials or SetFCMCredentials. It never holds the key.
//
//	if cred := event.AsPushCredential(); cred != nil {
//		log.Printf("push key for %s refused: %s", cred.AppID, cred.LastError)
//	}
func (m *WebhookEvent) AsPushCredential() *PushCredential {
	return eventObject[PushCredential](m, m != nil && m.Type == EventTypeAppPushCredentialsInvalid)
}

// AsSendRequestFailure is the message in a send_request.failed event: one for your own server that wasn't sent, and why;
// nil for any other event type (send_request.created goes to Messages.HandleEvent).
//
//	if failure := event.AsSendRequestFailure(); failure != nil {
//		log.Printf("message %s wasn't sent: %s", failure.ID, failure.Code)
//	}
func (m *WebhookEvent) AsSendRequestFailure() *SendRequestFailure {
	return eventObject[SendRequestFailure](m, m != nil && m.Type == EventTypeSendRequestFailed)
}

// AsCreatorReward is the reward in a partner_reward.* event (an in-app reward to give on
// partner_reward.delivery_requested, once per IdempotencyKey); nil for any other event type. Don't log
// ExternalUserID, Partner or CustomerID.
//
//	if reward := event.AsCreatorReward(); reward != nil && event.Type == clikgate.EventTypePartnerRewardDeliveryRequested {
//		// give reward.RewardKey × reward.Quantity to reward.ExternalUserID, then MarkDelivered
//	}
func (m *WebhookEvent) AsCreatorReward() *CreatorReward {
	return eventObject[CreatorReward](m, m != nil && m.inFamily("partner_reward"))
}

// AsCreatorCommission is the earning in a partner_earning.* event (decide on it after
// partner_earning.decision_needed); nil for any other event type. Don't log DecisionNote or CustomerID.
func (m *WebhookEvent) AsCreatorCommission() *CreatorCommission {
	return eventObject[CreatorCommission](m, m != nil && m.inFamily("partner_earning"))
}

// AsCreator is the creator in a partner.* event; nil for any other event type and for partner.user_linked and
// partner.user_unlinked (use AsCreatorUserLink).
func (m *WebhookEvent) AsCreator() *Creator {
	return eventObject[Creator](m, m != nil && m.inFamily("partner") && !m.isUserLinkEvent())
}

// AsCreatorUserLink is the link in a partner.user_linked or partner.user_unlinked event (ExternalUserID is "" on
// unlink); nil for any other event type. Don't log ExternalUserID.
func (m *WebhookEvent) AsCreatorUserLink() *CreatorUserLink {
	return eventObject[CreatorUserLink](m, m != nil && m.isUserLinkEvent())
}

func (m *WebhookEvent) isUserLinkEvent() bool {
	return m.Type == EventTypePartnerUserLinked || m.Type == EventTypePartnerUserUnlinked
}

// AsCreatorMilestone is the milestone in a partner_milestone.* event; nil for any other event type.
func (m *WebhookEvent) AsCreatorMilestone() *CreatorMilestone {
	return eventObject[CreatorMilestone](m, m != nil && m.inFamily("partner_milestone"))
}
