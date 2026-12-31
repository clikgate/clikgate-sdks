package connectors

// Push through Firebase Cloud Messaging.

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/secret"
)

// FCMOptions are the options of FCM.
type FCMOptions struct {
	// ServiceAccount is the text of the service account's JSON file from the Google Cloud console. Required.
	ServiceAccount clikgate.Secret
	// OnInvalidToken is called when Firebase says that a token is gone for good: delete it.
	OnInvalidToken InvalidTokenFunc
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

const (
	googleTokenURL = "https://oauth2.googleapis.com/token"
	// googleMargin is how long before its end an access token isn't used any more.
	googleMargin = 5 * time.Minute
	// mostTTL is the longest Firebase keeps a message, in seconds.
	mostTTL = 2_419_200
)

var (
	googleProject = regexp.MustCompile(`^[A-Za-z0-9.:-]{1,100}$`)
	printable     = regexp.MustCompile(`^[!-~]+$`)
)

// FCM sends push through Firebase Cloud Messaging (Android, and iOS apps that use Firebase). OnContact gives a device
// token or a list of up to 20. The message's deep link is the data field deep_link.
//
//	send, err := connectors.FCM(connectors.FCMOptions{
//		ServiceAccount: clikgate.SecretText(os.Getenv("FIREBASE_SERVICE_ACCOUNT")),
//		OnInvalidToken: func(ctx context.Context, gone connectors.InvalidToken) { db.DeleteToken(ctx, gone.Token) },
//	})
func FCM(options FCMOptions) (clikgate.SendFunc, error) { return newFCM(options, live()) }

func newFCM(options FCMOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "FCM"}
	timeout := s.timeout(options.Timeout)
	var account struct {
		ProjectID   string `json:"project_id"`
		ClientEmail string `json:"client_email"`
		PrivateKey  string `json:"private_key"`
	}
	var sign signer
	if json.Unmarshal([]byte(secret.Reveal(options.ServiceAccount)), &account) == nil {
		sign = rsaSigner(account.PrivateKey)
	}
	if sign == nil || account.ClientEmail == "" || !googleProject.MatchString(account.ProjectID) {
		s.refuse("service_account", "service_account must be the JSON file of a service account, with its project_id, client_email and private_key.")
	}
	if s.err != nil {
		return nil, s.err
	}
	f := &fcm{with: with, timeout: timeout, email: account.ClientEmail, sign: sign, lock: make(chan struct{}, 1),
		url: "https://fcm.googleapis.com/v1/projects/" + account.ProjectID + "/messages:send"}
	usable := func(token string) bool { return len(token) <= 4096 && googleToken.MatchString(token) }
	return pushConnector("fcm", usable, options.OnInvalidToken, with.now, func(ctx context.Context, device string, message *clikgate.Message) result {
		// For each device: Google may have refused the token at the one before
		bearer, stopped := f.signIn(ctx)
		if stopped != nil {
			stopped.last = true
			return *stopped
		}
		return call(ctx, with.post, f.ask(device, message, bearer), func(a *answer) result { return f.read(a, bearer) })
	}), nil
}

type fcm struct {
	with       seams
	timeout    time.Duration
	email, url string
	sign       signer

	// lock has one place: one goroutine asks for an access token while the others wait, as long as their context lasts
	lock  chan struct{}
	token string
	until time.Time
}

// signIn gives an access token: the one it has, or a new one. Nothing is sent to anybody here, so a call without an
// answer can be made again later.
func (f *fcm) signIn(ctx context.Context) (string, *result) {
	stop := func(outcome clikgate.SendOutcome, status string, code any) (string, *result) {
		r := noted(outcome, "token "+status, code)
		return "", &r
	}
	select {
	case f.lock <- struct{}{}:
	case <-ctx.Done():
		return stop(unavailable, string(timedOut), nil)
	}
	defer func() { <-f.lock }()
	if f.token != "" && f.with.now().Before(f.until) {
		return f.token, nil
	}
	f.token = ""
	issued := f.with.now().Unix()
	assertion, err := f.sign(map[string]any{"alg": "RS256", "typ": "JWT"}, map[string]any{
		"iss": f.email, "scope": "https://www.googleapis.com/auth/firebase.messaging", "aud": googleTokenURL, "iat": issued, "exp": issued + 3600,
	})
	if err != nil {
		return stop(notConfigured, "credentials", nil)
	}
	body := form("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion", assertion)
	got, failure := f.with.post(ctx, &ask{url: googleTokenURL, header: formHeader(), body: body, timeout: f.timeout})
	switch {
	case failure != "":
		return stop(unavailable, string(failure), nil)
	case got.status == 429:
		return stop(limited(got.retryAfter()), got.code(), nil)
	case got.status >= 300 && got.status < 500 && got.status != 408:
		return stop(notConfigured, got.code(), at(got.json(), "error"))
	case got.status != 200:
		return stop(unavailable, got.code(), nil)
	}
	said := got.json()
	token, _ := at(said, "access_token").(string)
	if !printable.MatchString(token) {
		return stop(unavailable, "unreadable", nil)
	}
	lasts, _ := at(said, "expires_in").(json.Number)
	seconds, _ := lasts.Float64()
	f.token, f.until = token, f.with.now().Add(time.Duration(min(max(seconds, 0), 86_400)*float64(time.Second))-googleMargin)
	return token, nil
}

// forget drops an access token that Google refused, unless there is another one by now.
func (f *fcm) forget(token string) {
	f.lock <- struct{}{}
	if f.token == token {
		f.token = ""
	}
	<-f.lock
}

func (f *fcm) ask(device string, message *clikgate.Message, bearer string) *ask {
	push, expires := message.Push, expiry(message)
	if rich := clikgate.RichPushData(message); rich != nil {
		return f.richAsk(device, message, rich, bearer)
	}
	ttl := min(max(expires-f.with.now().Unix(), 0), mostTTL)
	notification := map[string]string{"title": push.Title, "body": push.Body}
	aps := map[string]any{"sound": "default"}
	apple := map[string]any{
		"headers": map[string]string{"apns-priority": "10", "apns-expiration": seconds(expires), "apns-collapse-id": message.ID},
		"payload": map[string]any{"aps": aps},
	}
	if push.ImageURL != "" {
		notification["image"] = push.ImageURL
		aps["mutable-content"] = 1
		apple["fcm_options"] = map[string]string{"image": push.ImageURL}
	}
	data := map[string]string{messageIDField: message.ID}
	if push.DeepLink != "" {
		data["deep_link"] = push.DeepLink
	}
	body := encode(map[string]any{"message": map[string]any{
		"token": device, "notification": notification, "data": data, "apns": apple,
		"android": map[string]any{"priority": "high", "ttl": seconds(ttl) + "s", "notification": map[string]string{"tag": message.ID}},
	}})
	return &ask{url: f.url, header: jsonHeader("Authorization", "Bearer "+bearer), body: body, timeout: f.timeout}
}

// richAsk is a rich push (SPEC 42.3): a data message on Android when every Android device can draw it, else the plain
// alert there; on an iPhone always the alert with the add-on's keys.
func (f *fcm) richAsk(device string, message *clikgate.Message, rich *clikgate.RichPushPayload, bearer string) *ask {
	push, expires := message.Push, richExpiry(expiry(message), rich)
	ttl := min(max(expires-f.with.now().Unix(), 0), mostTTL)
	aps := map[string]any{"sound": "default"}
	for key, value := range rich.APNsAps {
		aps[key] = value
	}
	apple := map[string]any{
		"headers": map[string]string{"apns-push-type": "alert", "apns-priority": "10", "apns-expiration": seconds(expires), "apns-collapse-id": rich.CollapseID},
		"payload": map[string]any{"aps": aps, "cg": rich.APNsCG},
	}
	data := map[string]string{messageIDField: message.ID}
	if push.DeepLink != "" {
		data["deep_link"] = push.DeepLink
	}
	out := map[string]any{"token": device, "data": data, "apns": apple}
	if rich.DataOnly {
		for key, value := range rich.Data {
			data[key] = value
		}
		aps["alert"] = map[string]string{"title": push.Title, "body": push.Body}
		out["android"] = map[string]any{"priority": "high", "ttl": seconds(ttl) + "s"}
	} else {
		notification := map[string]string{"title": push.Title, "body": push.Body}
		if push.ImageURL != "" {
			notification["image"] = push.ImageURL
		}
		out["notification"] = notification
		out["android"] = map[string]any{"priority": "high", "ttl": seconds(ttl) + "s", "notification": map[string]string{"tag": message.ID}}
	}
	body := encode(map[string]any{"message": out})
	return &ask{url: f.url, header: jsonHeader("Authorization", "Bearer "+bearer), body: body, timeout: f.timeout}
}

func (f *fcm) read(a *answer, bearer string) result {
	if a.taken() {
		return byStatus(a, nil)
	}
	problem := at(a.json(), "error")
	code := at(problem, "status")
	details, _ := at(problem, "details").([]any)
	for _, item := range details {
		if found, ok := at(item, "errorCode").(string); ok {
			code = found
			break
		}
	}
	if a.status == 401 {
		f.forget(bearer)
	}
	switch {
	case code == "UNREGISTERED":
		return deadToken(a, code)
	case a.status == 429 || code == "QUOTA_EXCEEDED":
		after := a.retryAfter()
		if after == 0 {
			after = time.Minute
		}
		return noted(limited(after), a.code(), code)
	case a.status == 503 || code == "UNAVAILABLE":
		return noted(clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, a.retryAfter()), a.code(), code)
	case code == "SENDER_ID_MISMATCH" || code == "THIRD_PARTY_AUTH_ERROR":
		return noted(notConfigured, a.code(), code)
	}
	return byStatus(a, code)
}
