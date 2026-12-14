package clikgate

import "encoding/json"

// WebhookEvent is a verified webhook event. Data is the event's data exactly as sent; the As… methods read its
// object as a typed model (AsReferral, AsGoalEvent, …) and give nil for an event of another type.
type WebhookEvent struct {
	rawObject
	ID             string          `json:"id"`
	Object         string          `json:"object"`
	Type           string          `json:"type"`
	APIVersion     string          `json:"api_version"`
	CreatedAt      json.RawMessage `json:"created_at"`
	OrganizationID string          `json:"organization_id"`
	Livemode       bool            `json:"livemode"`
	Data           map[string]any  `json:"data"`
}

func (m *WebhookEvent) UnmarshalJSON(b []byte) error {
	type plain WebhookEvent
	return readModel(b, (*plain)(m), &m.rawObject)
}
func (m WebhookEvent) MarshalJSON() ([]byte, error) {
	type plain WebhookEvent
	return writeModel(m.rawObject, plain(m))
}

// dataObject is data.object when it is a JSON object, else nil.
func (m *WebhookEvent) dataObject() map[string]any {
	obj, _ := m.Data["object"].(map[string]any)
	return obj
}
