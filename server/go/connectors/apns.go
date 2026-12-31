package connectors

// Push straight to the Apple Push Notification service.

import (
	"context"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/secret"
)

// APNsOptions are the options of APNs.
type APNsOptions struct {
	// KeyID is the key's ID, 10 characters. Required.
	KeyID string
	// TeamID is your Apple developer team's ID. Required.
	TeamID string
	// P8 is the text of the key file, AuthKey_….p8. Required.
	P8 clikgate.Secret
	// Topic is your app's bundle ID. Required.
	Topic string
	// Environment is "sandbox" for apps run from Xcode, else "production" (the default).
	Environment string
	// OnInvalidToken is called when Apple says that a token is gone for good: delete it.
	OnInvalidToken InvalidTokenFunc
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

// appleTokenAge is how long a signed token is used. Apple refuses one that is older than an hour, and more than one new
// one in 20 minutes.
const appleTokenAge = 50 * time.Minute

var (
	appleID    = regexp.MustCompile(`^[A-Za-z0-9]{1,20}$`)
	appleTopic = regexp.MustCompile(`^[A-Za-z0-9.-]{1,255}$`)
	// appleSetup are the reasons that say something of the app's set-up
	appleSetup = map[any]bool{"DeviceTokenNotForTopic": true, "BadTopic": true, "MissingTopic": true, "TopicDisallowed": true}
)

// APNs sends push straight to Apple. OnContact gives a device token (hex) or a list of up to 20. The message's deep link
// is the field deep_link of the payload.
//
//	send, err := connectors.APNs(connectors.APNsOptions{KeyID: "ABC123DEFG", TeamID: "TEAM123456", P8: clikgate.SecretText(os.Getenv("APNS_P8")), Topic: "com.shop.app"})
func APNs(options APNsOptions) (clikgate.SendFunc, error) {
	kept := &keptConnection{idle: keptFor}
	return newAPNs(options, seams{post: kept.post, now: time.Now})
}

// newAPNs makes the connector; with.post speaks HTTP/2.
func newAPNs(options APNsOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "APNs"}
	keyID := s.text("key_id", options.KeyID, appleID)
	teamID := s.text("team_id", options.TeamID, appleID)
	topic := s.text("topic", options.Topic, appleTopic)
	host := "https://api.push.apple.com"
	if s.oneOf("environment", options.Environment, "production", "sandbox") == "sandbox" {
		host = "https://api.sandbox.push.apple.com"
	}
	timeout := s.timeout(options.Timeout)
	sign := p256Signer(secret.Reveal(options.P8))
	if sign == nil {
		s.refuse("p8", "p8 must be the text of the key file from Apple (AuthKey_….p8).")
	}
	if s.err != nil {
		return nil, s.err
	}
	a := &apns{with: with, sign: sign, keyID: keyID, teamID: teamID, topic: topic, host: host, timeout: timeout}
	return pushConnector("apns", appleToken.MatchString, options.OnInvalidToken, with.now, a.send), nil
}

type apns struct {
	with                       seams
	sign                       signer
	keyID, teamID, topic, host string
	timeout                    time.Duration

	mu    sync.Mutex
	token string
	made  time.Time
}

// bearer is the signed token: the one there is, unless it is old or is the refused one.
func (a *apns) bearer(refused string) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.with.now()
	if a.token != "" && a.token != refused && now.Sub(a.made) < appleTokenAge {
		return a.token, nil
	}
	token, err := a.sign(map[string]any{"alg": "ES256", "kid": a.keyID}, map[string]any{"iss": a.teamID, "iat": now.Unix()})
	if err != nil {
		return "", err
	}
	a.token, a.made = token, now
	return token, nil
}

func (a *apns) send(ctx context.Context, device string, message *clikgate.Message) result {
	refused := ""
	for {
		bearer, err := a.bearer(refused)
		if err != nil {
			return noted(notConfigured, "credentials", nil)
		}
		sent := call(ctx, a.with.post, a.ask(device, message, bearer), readAPNs)
		// Apple didn't look at the message, only at the token's age: the one answer after which the same call is made
		// again, once
		if refused != "" || !strings.HasSuffix(sent.note, " ExpiredProviderToken") {
			return sent
		}
		refused = bearer
	}
}

func (a *apns) ask(device string, message *clikgate.Message, bearer string) *ask {
	push, rich := message.Push, clikgate.RichPushData(message)
	aps := map[string]any{"alert": map[string]string{"title": push.Title, "body": push.Body}, "sound": "default"}
	body := map[string]any{"aps": aps, messageIDField: message.ID}
	expires, collapse := expiry(message), message.ID
	if rich != nil {
		// A rich push (SPEC 42.4): the add-on's keys, the group as the collapse ID, no image
		for key, value := range rich.APNsAps {
			aps[key] = value
		}
		body["cg"] = rich.APNsCG
		expires, collapse = richExpiry(expires, rich), rich.CollapseID
	} else if push.ImageURL != "" {
		aps["mutable-content"] = 1
		body["image_url"] = push.ImageURL
	}
	if push.DeepLink != "" {
		body["deep_link"] = push.DeepLink
	}
	return &ask{url: a.host + "/3/device/" + device, body: encode(body), timeout: a.timeout, header: map[string]string{
		"authorization":    "bearer " + bearer,
		"apns-push-type":   "alert",
		"apns-topic":       a.topic,
		"apns-priority":    "10",
		"apns-expiration":  seconds(expires),
		"apns-collapse-id": collapse,
		"apns-id":          uuidOf(message.ID + "\n" + device),
	}}
}

func readAPNs(a *answer) result {
	if a.status == 200 {
		return byStatus(a, nil)
	}
	reason := at(a.json(), "reason")
	switch {
	case a.status == 410:
		return deadToken(a, reason)
	case a.status == 429 && reason == "TooManyProviderTokenUpdates":
		return noted(limited(20*time.Minute), a.code(), reason)
	case a.status == 429:
		return noted(limited(a.retryAfter()), a.code(), reason)
	case a.status >= 500:
		// Any answer but 200 says that Apple didn't take it
		return noted(clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, 15*time.Minute), a.code(), reason)
	case isText(reason) && appleSetup[reason]:
		return noted(notConfigured, a.code(), reason)
	}
	return byStatus(a, reason)
}

// isText reports a JSON text; a list or an object can't be looked up in a map.
func isText(value any) bool {
	_, ok := value.(string)
	return ok
}
