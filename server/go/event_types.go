package clikgate

// Webhook event types (SPEC 29.1): every type the API sends, as plain string constants holding the wire string,
// so event.Type == clikgate.EventTypeReferralQualified is true for a referral.qualified event. WebhookEvent.Type
// stays a plain string, so a type added after this SDK release is never an error.
//
// The names are the type in PascalCase with "." and "_" as word breaks (link.stats.hourly is
// EventTypeLinkStatsHourly).
//
//	switch event.Type {
//	case clikgate.EventTypeReferralQualified:
//		referral := event.AsReferral()
//		_ = referral
//	}
const (
	EventTypeAbTestLikelyWinner                  = "ab_test.likely_winner"
	EventTypeAlertResolved                       = "alert.resolved"
	EventTypeAlertTriggered                      = "alert.triggered"
	EventTypeAppPushCredentialsInvalid           = "app.push_credentials_invalid"
	EventTypeAppReengaged                        = "app.reengaged"
	EventTypeAppBannerPaused                     = "app_banner.paused"
	EventTypeAppBannerPublished                  = "app_banner.published"
	EventTypeCampaignPaused                      = "campaign.paused"
	EventTypeCampaignResumed                     = "campaign.resumed"
	EventTypeChallengeCancelled                  = "challenge.cancelled"
	EventTypeChallengeEnded                      = "challenge.ended"
	EventTypeChallengeFinalized                  = "challenge.finalized"
	EventTypeChallengeScheduled                  = "challenge.scheduled"
	EventTypeChallengeStarted                    = "challenge.started"
	EventTypeClickCreated                        = "click.created"
	EventTypeCodeRedeemed                        = "code.redeemed"
	EventTypeConversionAttributed                = "conversion.attributed"
	EventTypeConversionReversed                  = "conversion.reversed"
	EventTypeConversionUnattributed              = "conversion.unattributed"
	EventTypeCreditNoteIssued                    = "credit_note.issued"
	EventTypeCustomerStatusChanged               = "customer.status_changed"
	EventTypeDomainGroupChanged                  = "domain.group_changed"
	EventTypeDomainSettingsUpdated               = "domain.settings_updated"
	EventTypeDomainStatusChanged                 = "domain.status_changed"
	EventTypeFlowAction                          = "flow.action"
	EventTypeFlowConverted                       = "flow.converted"
	EventTypeFlowEntered                         = "flow.entered"
	EventTypeFlowExited                          = "flow.exited"
	EventTypeFlowStepFailed                      = "flow.step_failed"
	EventTypeFraudInstallFlagged                 = "fraud.install_flagged"
	EventTypeFunnelStuck                         = "funnel.stuck"
	EventTypeGoalCompleted                       = "goal.completed"
	EventTypeGoalReversed                        = "goal.reversed"
	EventTypeIdentityDuplicateDetected           = "identity.duplicate_detected"
	EventTypeInappMessageEnded                   = "inapp_message.ended"
	EventTypeInappMessagePaused                  = "inapp_message.paused"
	EventTypeInappMessagePublished               = "inapp_message.published"
	EventTypeInstallAttributed                   = "install.attributed"
	EventTypeInstallAttributionUpdated           = "install.attribution_updated"
	EventTypeInstallOrganic                      = "install.organic"
	EventTypeInstallUninstallReverted            = "install.uninstall_reverted"
	EventTypeInstallUninstalled                  = "install.uninstalled"
	EventTypeInstallationUninstallCheckRequested = "installation.uninstall_check_requested"
	EventTypeInvoiceIssued                       = "invoice.issued"
	EventTypeInvoicePaid                         = "invoice.paid"
	EventTypeInvoiceVoided                       = "invoice.voided"
	EventTypeJobCompleted                        = "job.completed"
	EventTypeLeaderboardPeriodClosed             = "leaderboard.period_closed"
	EventTypeLeaderboardPeriodFinalized          = "leaderboard.period_finalized"
	EventTypeLeaderboardRankChanged              = "leaderboard.rank_changed"
	EventTypeLeaderboardTargetReached            = "leaderboard.target_reached"
	EventTypeLeaderboardTargetRevoked            = "leaderboard.target_revoked"
	EventTypeLinkArchived                        = "link.archived"
	EventTypeLinkCreated                         = "link.created"
	EventTypeLinkDestinationChanged              = "link.destination_changed"
	EventTypeLinkExpired                         = "link.expired"
	EventTypeLinkFlagged                         = "link.flagged"
	EventTypeLinkPaused                          = "link.paused"
	EventTypeLinkResumed                         = "link.resumed"
	EventTypeLinkStatsHourly                     = "link.stats.hourly"
	EventTypeLinkUpdated                         = "link.updated"
	EventTypeOrganizationDeleted                 = "organization.deleted"
	EventTypeOrganizationFeatureChanged          = "organization.feature_changed"
	EventTypeOrganizationFeatureDataPurged       = "organization.feature_data_purged"
	EventTypePartnerApproved                     = "partner.approved"
	EventTypePartnerUserLinked                   = "partner.user_linked"
	EventTypePartnerUserUnlinked                 = "partner.user_unlinked"
	EventTypePartnerEarningApproved              = "partner_earning.approved"
	EventTypePartnerEarningDecisionNeeded        = "partner_earning.decision_needed"
	EventTypePartnerEarningHoldExtended          = "partner_earning.hold_extended"
	EventTypePartnerEarningRejected              = "partner_earning.rejected"
	EventTypePartnerMilestoneReached             = "partner_milestone.reached"
	EventTypePartnerPayoutPaid                   = "partner_payout.paid"
	EventTypePartnerRewardApplied                = "partner_reward.applied"
	EventTypePartnerRewardApproved               = "partner_reward.approved"
	EventTypePartnerRewardDeliveryFailed         = "partner_reward.delivery_failed"
	EventTypePartnerRewardDeliveryOverdue        = "partner_reward.delivery_overdue"
	EventTypePartnerRewardDeliveryRequested      = "partner_reward.delivery_requested"
	EventTypePartnerRewardRemoved                = "partner_reward.removed"
	EventTypePartnerRewardReversed               = "partner_reward.reversed"
	EventTypePaymentNotConfirmed                 = "payment.not_confirmed"
	EventTypePaymentRefunded                     = "payment.refunded"
	EventTypePaymentRejected                     = "payment.rejected"
	EventTypePaymentVerified                     = "payment.verified"
	EventTypePersonDeviceChanged                 = "person.device_changed"
	EventTypePrivacyRequestCompleted             = "privacy.request_completed"
	EventTypeReceiptIssued                       = "receipt.issued"
	EventTypeReferralAlreadyReferred             = "referral.already_referred"
	EventTypeReferralCreated                     = "referral.created"
	EventTypeReferralDisqualified                = "referral.disqualified"
	EventTypeReferralHolding                     = "referral.holding"
	EventTypeReferralQualified                   = "referral.qualified"
	EventTypeReferralRefereeUninstalled          = "referral.referee_uninstalled"
	EventTypeReferralRejected                    = "referral.rejected"
	EventTypeReferralStepCompleted               = "referral.step_completed"
	EventTypeReferrerBlocked                     = "referrer.blocked"
	EventTypeReferrerCreated                     = "referrer.created"
	EventTypeReferrerQualityChanged              = "referrer.quality_changed"
	EventTypeReferrerUnblocked                   = "referrer.unblocked"
	EventTypeSaleMatched                         = "sale.matched"
	EventTypeSaleRefunded                        = "sale.refunded"
	EventTypeSegmentEntered                      = "segment.entered"
	EventTypeSegmentLeft                         = "segment.left"
	EventTypeSendRequestCreated                  = "send_request.created"
	EventTypeSendRequestFailed                   = "send_request.failed"
	EventTypeSkanPostbackReceived                = "skan.postback_received"
	EventTypeSubscriptionActivated               = "subscription.activated"
	EventTypeSubscriptionCancelled               = "subscription.cancelled"
	EventTypeSubscriptionChanged                 = "subscription.changed"
	EventTypeSubscriptionExpired                 = "subscription.expired"
	EventTypeSubscriptionGraceStarted            = "subscription.grace_started"
	EventTypeSubscriptionRenewed                 = "subscription.renewed"
	EventTypeSubscriptionTrialConverted          = "subscription.trial_converted"
	EventTypeSubscriptionTrialEnded              = "subscription.trial_ended"
	EventTypeSubscriptionTrialExtended           = "subscription.trial_extended"
	EventTypeSubscriptionTrialStarted            = "subscription.trial_started"
	EventTypeSubscriptionUpdated                 = "subscription.updated"
	EventTypeUsageThresholdReached               = "usage.threshold_reached"
	EventTypeWebhookTest                         = "webhook.test"
	EventTypeWebhookEndpointDisabled             = "webhook_endpoint.disabled"
	EventTypeWhatsappConversationAttributed      = "whatsapp.conversation_attributed"
)

// eventTypes lists every constant above, sorted.
var eventTypes = []string{
	EventTypeAbTestLikelyWinner,
	EventTypeAlertResolved,
	EventTypeAlertTriggered,
	EventTypeAppPushCredentialsInvalid,
	EventTypeAppReengaged,
	EventTypeAppBannerPaused,
	EventTypeAppBannerPublished,
	EventTypeCampaignPaused,
	EventTypeCampaignResumed,
	EventTypeChallengeCancelled,
	EventTypeChallengeEnded,
	EventTypeChallengeFinalized,
	EventTypeChallengeScheduled,
	EventTypeChallengeStarted,
	EventTypeClickCreated,
	EventTypeCodeRedeemed,
	EventTypeConversionAttributed,
	EventTypeConversionReversed,
	EventTypeConversionUnattributed,
	EventTypeCreditNoteIssued,
	EventTypeCustomerStatusChanged,
	EventTypeDomainGroupChanged,
	EventTypeDomainSettingsUpdated,
	EventTypeDomainStatusChanged,
	EventTypeFlowAction,
	EventTypeFlowConverted,
	EventTypeFlowEntered,
	EventTypeFlowExited,
	EventTypeFlowStepFailed,
	EventTypeFraudInstallFlagged,
	EventTypeFunnelStuck,
	EventTypeGoalCompleted,
	EventTypeGoalReversed,
	EventTypeIdentityDuplicateDetected,
	EventTypeInappMessageEnded,
	EventTypeInappMessagePaused,
	EventTypeInappMessagePublished,
	EventTypeInstallAttributed,
	EventTypeInstallAttributionUpdated,
	EventTypeInstallOrganic,
	EventTypeInstallUninstallReverted,
	EventTypeInstallUninstalled,
	EventTypeInstallationUninstallCheckRequested,
	EventTypeInvoiceIssued,
	EventTypeInvoicePaid,
	EventTypeInvoiceVoided,
	EventTypeJobCompleted,
	EventTypeLeaderboardPeriodClosed,
	EventTypeLeaderboardPeriodFinalized,
	EventTypeLeaderboardRankChanged,
	EventTypeLeaderboardTargetReached,
	EventTypeLeaderboardTargetRevoked,
	EventTypeLinkArchived,
	EventTypeLinkCreated,
	EventTypeLinkDestinationChanged,
	EventTypeLinkExpired,
	EventTypeLinkFlagged,
	EventTypeLinkPaused,
	EventTypeLinkResumed,
	EventTypeLinkStatsHourly,
	EventTypeLinkUpdated,
	EventTypeOrganizationDeleted,
	EventTypeOrganizationFeatureChanged,
	EventTypeOrganizationFeatureDataPurged,
	EventTypePartnerApproved,
	EventTypePartnerUserLinked,
	EventTypePartnerUserUnlinked,
	EventTypePartnerEarningApproved,
	EventTypePartnerEarningDecisionNeeded,
	EventTypePartnerEarningHoldExtended,
	EventTypePartnerEarningRejected,
	EventTypePartnerMilestoneReached,
	EventTypePartnerPayoutPaid,
	EventTypePartnerRewardApplied,
	EventTypePartnerRewardApproved,
	EventTypePartnerRewardDeliveryFailed,
	EventTypePartnerRewardDeliveryOverdue,
	EventTypePartnerRewardDeliveryRequested,
	EventTypePartnerRewardRemoved,
	EventTypePartnerRewardReversed,
	EventTypePaymentNotConfirmed,
	EventTypePaymentRefunded,
	EventTypePaymentRejected,
	EventTypePaymentVerified,
	EventTypePersonDeviceChanged,
	EventTypePrivacyRequestCompleted,
	EventTypeReceiptIssued,
	EventTypeReferralAlreadyReferred,
	EventTypeReferralCreated,
	EventTypeReferralDisqualified,
	EventTypeReferralHolding,
	EventTypeReferralQualified,
	EventTypeReferralRefereeUninstalled,
	EventTypeReferralRejected,
	EventTypeReferralStepCompleted,
	EventTypeReferrerBlocked,
	EventTypeReferrerCreated,
	EventTypeReferrerQualityChanged,
	EventTypeReferrerUnblocked,
	EventTypeSaleMatched,
	EventTypeSaleRefunded,
	EventTypeSegmentEntered,
	EventTypeSegmentLeft,
	EventTypeSendRequestCreated,
	EventTypeSendRequestFailed,
	EventTypeSkanPostbackReceived,
	EventTypeSubscriptionActivated,
	EventTypeSubscriptionCancelled,
	EventTypeSubscriptionChanged,
	EventTypeSubscriptionExpired,
	EventTypeSubscriptionGraceStarted,
	EventTypeSubscriptionRenewed,
	EventTypeSubscriptionTrialConverted,
	EventTypeSubscriptionTrialEnded,
	EventTypeSubscriptionTrialExtended,
	EventTypeSubscriptionTrialStarted,
	EventTypeSubscriptionUpdated,
	EventTypeUsageThresholdReached,
	EventTypeWebhookTest,
	EventTypeWebhookEndpointDisabled,
	EventTypeWhatsappConversationAttributed,
}

// EventTypes lists every webhook event type this SDK release knows, sorted. The slice is a copy: changing it
// changes nothing else.
//
//	for _, t := range clikgate.EventTypes() {
//		fmt.Println(t)
//	}
func EventTypes() []string {
	return append([]string(nil), eventTypes...)
}
