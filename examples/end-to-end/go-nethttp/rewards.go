package main

import "sync"

// ProcessedEvents holds the webhook event IDs already handled. Delivery is at least once, so the same event can
// arrive again. In your app: a table clikgate_webhook_events (event_id PRIMARY KEY, received_at), where the unique
// key makes MarkNew safe when two deliveries race.
type ProcessedEvents struct {
	mu       sync.Mutex
	eventIDs map[string]bool
}

// NewProcessedEvents makes an empty store.
func NewProcessedEvents() *ProcessedEvents { return &ProcessedEvents{eventIDs: map[string]bool{}} }

// MarkNew is true the first time an event ID is seen, false for a repeat delivery.
func (p *ProcessedEvents) MarkNew(eventID string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.eventIDs[eventID] {
		return false
	}
	p.eventIDs[eventID] = true
	return true
}

// Reward is one referral's reward record.
type Reward struct {
	ReferralID     string
	ReferrerUserID string
	// RefereeUserID is "" until the app identified the referred person.
	RefereeUserID string
	Amount        string
	Status        string // "paid" or "disqualified"
}

// RewardAmount is your own rule. Here: ₦1,000 to the person who referred a friend.
const RewardAmount = "1000"

// RewardStore holds referral rewards, one per referral. Clikgate never pays rewards: it tells your backend when to.
// In your app: a table referral_rewards (referral_id PRIMARY KEY, referrer_user_id, referee_user_id, amount, status,
// paid_at). The primary key on the referral ID is what makes "pay once" hold.
type RewardStore struct {
	mu         sync.Mutex
	byReferral map[string]Reward
}

// NewRewardStore makes an empty store.
func NewRewardStore() *RewardStore { return &RewardStore{byReferral: map[string]Reward{}} }

// PayOnce records the payout once per referral; false when this referral already has a record.
func (s *RewardStore) PayOnce(referralID, referrerUserID, refereeUserID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.byReferral[referralID]; ok {
		return false
	}
	s.byReferral[referralID] = Reward{referralID, referrerUserID, refereeUserID, RewardAmount, "paid"}
	return true
}

// MarkDisqualified records that nothing is owed. A paid referral is final and stays paid.
func (s *RewardStore) MarkDisqualified(referralID, referrerUserID, refereeUserID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.byReferral[referralID]; ok {
		return
	}
	s.byReferral[referralID] = Reward{referralID, referrerUserID, refereeUserID, "0", "disqualified"}
}

// Find is the record for a referral.
func (s *RewardStore) Find(referralID string) (Reward, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	reward, ok := s.byReferral[referralID]
	return reward, ok
}

// PaidCount is how many referrals were paid.
func (s *RewardStore) PaidCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, reward := range s.byReferral {
		if reward.Status == "paid" {
			n++
		}
	}
	return n
}
