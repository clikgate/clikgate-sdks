package clikgate

import (
	"strconv"

	"github.com/clikgate/clikgate-go/internal/sendmsg"
)

// RichPushPayload is what a push carries for the app's rich push add-on (SPEC 42.2): the result of RichPushData.
type RichPushPayload struct {
	// Data are the add-on's data fields, every value a text: the FCM data of the push (Android's too).
	Data map[string]string
	// DataOnly is true when Android gets a data message (no notification): every Android device of the person can
	// draw the design. False: Android gets the plain alert.
	DataOnly bool
	// APNsAps are the keys to add to an APNs payload's "aps": mutable-content, category and thread-id.
	APNsAps map[string]any
	// APNsCG is the payload's "cg" object for the add-on on an iPhone.
	APNsCG map[string]any
	// CollapseID is the APNs collapse ID (apns-collapse-id): the push's group.
	CollapseID string
	// ExpiresAt is when the phone no longer shows the design, in Unix seconds; 0 without one. A push's time to live
	// ends at the earlier of this and the message's ExpiresAt.
	ExpiresAt int64
}

// RichPushData is what a push of your own sender carries for the app's rich push add-on; nil when the message isn't
// a rich push. The connectors FCM and APNs use it; a send function of your own puts Data into the push's data and
// APNsAps, APNsCG and CollapseID into an APNs request.
//
//	if rich := clikgate.RichPushData(message); rich != nil {
//		for key, value := range rich.Data {
//			data[key] = value
//		}
//	}
func RichPushData(message *Message) *RichPushPayload {
	if message == nil || message.Push == nil || message.Push.Rich == nil {
		return nil
	}
	push, rich := message.Push, message.Push.Rich
	cg := map[string]any{"t": "rp", "d": message.ID, "m": rich.DesignID, "v": rich.Version, "g": rich.Group}
	data := map[string]string{"cg_t": "rp", "cg_d": message.ID, "cg_m": rich.DesignID, "cg_v": strconv.FormatInt(rich.Version, 10), "cg_g": rich.Group,
		"cg_ft": push.Title, "cg_fb": push.Body}
	if rich.Variant != "" {
		cg["a"], data["cg_a"] = rich.Variant, rich.Variant
	}
	if push.DeepLink != "" {
		cg["l"], data["cg_l"] = push.DeepLink, push.DeepLink
	}
	if len(rich.Values) > 0 {
		values := make(map[string]any, len(rich.Values))
		for name, value := range rich.Values {
			values[name] = value
		}
		cg["x"], data["cg_x"] = values, sendmsg.RichValuesJSON(values)
	}
	if rich.ExpiresAt > 0 {
		cg["e"], data["cg_e"] = rich.ExpiresAt, strconv.FormatInt(rich.ExpiresAt, 10)
	}
	return &RichPushPayload{
		Data: data, DataOnly: rich.AndroidData, CollapseID: rich.Group, ExpiresAt: rich.ExpiresAt, APNsCG: cg,
		APNsAps: map[string]any{"mutable-content": 1, "category": "cg_rp_" + rich.Template, "thread-id": rich.Group},
	}
}
