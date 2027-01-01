package clikgate

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing"
)

// Client talks to Clikgate. Make one when your program starts, share it everywhere (it is safe to use from many
// goroutines at once), and Close it when the program stops, so goals still queued are sent.
//
//	client, err := clikgate.New() // reads CLIKGATE_API_KEY
//	if err != nil {
//		log.Fatal(err)
//	}
//	defer client.Close(context.Background())
type Client struct {
	// Goals sends goal events and reverses them (Send, SendBatch, Reverse). Most code uses Client.Goal instead.
	Goals *GoalsService
	// Conversions is the older conversions API (Create, Reverse).
	Conversions *ConversionsService
	// Payments confirms payments your server has verified with the gateway (Confirm, FromPaystack, …).
	Payments *PaymentsService
	// Links makes and manages short links (Create, Get, Update, List, QR, …).
	Links *LinksService
	// Clicks reads clicks (Get).
	Clicks *ClicksService
	// ClickIDs reads, keeps and checks click IDs in your web server.
	ClickIDs *ClickIDsService
	// KnownCustomers lists the customers you had before you added Clikgate (Import, Remove).
	KnownCustomers *KnownCustomersService
	// Referrals manages referrers, referrals and referral programmes.
	Referrals *ReferralsService
	// Privacy makes and reads privacy requests.
	Privacy *PrivacyService
	// People reads and labels people.
	People *PeopleService
	// Installs reads app installs.
	Installs *InstallsService
	// Codes redeems offline and referral codes.
	Codes *CodesService
	// Customers is the Customer Trail, by your own customer ID.
	Customers *CustomersService
	// Segments manages segments and manual groups of your customers.
	Segments *SegmentsService
	// QuestionAnswers reads the answers to the question blocks of your in-app messages.
	QuestionAnswers *QuestionAnswersService
	// Flows manages flows (journeys people move through), the people in them and their reports.
	Flows *FlowsService
	// WebsiteMessages manages the bars, pop-ups, corners and inline messages shown on your website.
	WebsiteMessages *WebsiteMessagesService
	// DiscountCodeLists manages the lists of discount codes flow steps give out.
	DiscountCodeLists *DiscountCodeListsService
	// CustomerImports imports your existing customers and their past payments.
	CustomerImports *CustomerImportsService
	// ReferralCodes manages custom referral codes: codes you make by hand for a person, a partner or a campaign.
	ReferralCodes *ReferralCodesService
	// CreatorProgramme reads earnings and creators, decides on earnings, confirms in-app rewards, links creators
	// to your users and adds statement adjustment notes.
	CreatorProgramme *CreatorProgrammeService
	// Installations reports what your own pushes say about app installations (uninstalls, still installed) and
	// reads uninstall check requests.
	Installations *InstallationsService
	// Carts sends cart events from your server.
	Carts *CartsService
	// Push lets Clikgate send the app's flow push messages: the sending switch and status, the app's push keys
	// and test sends.
	Push *PushService
	// Messages sends a flow's emails, SMS and push through your own server and provider: your functions fill in the
	// values and send, opt-outs and delivery news are reported.
	Messages *MessagesService
	// Webhooks verifies webhooks with this client's clock (the package-level VerifyWebhook needs no client).
	Webhooks *WebhooksService
	// API is every API-key operation, generated from Clikgate's OpenAPI document ("advanced").
	API *api.Client
	// Signing is message signing: on by itself when signing keys are set (WithSigning or the
	// CLIKGATE_SIGNING_* variables), off otherwise. Never nil.
	Signing *signing.Signing

	mode                 string
	req                  *requester
	log                  *logger
	clock                Clock
	privateMode          PrivateMode
	sendMode             SendMode
	explicitClickIDParam string
	onError              func(error)
	config               *configCache
	queue                *goalQueue
	identity             func() secretSource // a func, so no way of printing a Client value shows a secret
	batchSize            int
	flushInterval        time.Duration
	maxQueueSize         int
	leases               *lease.Loop
	closers              []func(ctx context.Context) // run at the same time by the first Close
	stillRunning         func() bool                 // reports work Close couldn't wait for (a function past the deadline)
	closersDone          chan struct{}               // closed when every closer returned; made by the first Close
	closeOnce            sync.Once
}

// defaultMaxQueueSize is how many goals the background queue holds when WithMaxQueueSize isn't given.
const defaultMaxQueueSize = 10_000

var (
	apiKeyPattern = regexp.MustCompile(`^cg_(live|test)_[A-Za-z0-9_]+$`)
	paramPattern  = regexp.MustCompile(`^[A-Za-z0-9_]{1,32}$`)
)

// keyType names what kind of key was given instead of a server API key, without repeating the key.
func keyType(k string) string {
	switch {
	case strings.HasPrefix(k, "cg_sdk_"):
		return "a mobile SDK key (cg_sdk_…)"
	case strings.HasPrefix(k, "cg_site_"):
		return "a web script site key (cg_site_…)"
	case strings.HasPrefix(k, "cg_cli_"):
		return "a setup command token (cg_cli_…)"
	}
	return "not a Clikgate server API key"
}

// New makes a client. With no options it reads CLIKGATE_API_KEY (and CLIKGATE_BASE_URL) from the environment.
// It returns a ConfigurationError (an *Error) when an option is wrong; it never fails later for that reason.
//
//	client, err := clikgate.New(
//		clikgate.WithTimeout(10*time.Second),
//		clikgate.WithSendMode(clikgate.Background),
//	)
func New(opts ...Option) (*Client, error) {
	s := &settings{}
	for _, o := range opts {
		if o != nil {
			o(s)
		}
	}

	apiKey := os.Getenv("CLIKGATE_API_KEY")
	if s.apiKey != nil {
		apiKey = *s.apiKey
	}
	if apiKey == "" {
		return nil, configError("missing_api_key", "No API key: pass clikgate.WithAPIKey or set CLIKGATE_API_KEY (cg_live_… or cg_test_…).", "api_key")
	}
	m := apiKeyPattern.FindStringSubmatch(apiKey)
	if m == nil {
		return nil, configError("invalid_api_key", "The API key is "+keyType(apiKey)+". Server SDKs need a cg_live_… or cg_test_… API key from Developers › API keys & clients.", "api_key")
	}

	baseURL := os.Getenv("CLIKGATE_BASE_URL")
	if s.baseURL != nil {
		baseURL = *s.baseURL
	}
	if baseURL == "" {
		baseURL = defaultBaseURL
	}
	baseURL = strings.TrimRight(baseURL, "/")
	if err := checkBaseURL(baseURL); err != nil {
		return nil, err
	}

	timeout := defaultTimeout
	if s.timeoutSet {
		if s.timeout <= 0 || s.timeout > 10*time.Minute {
			return nil, configError("invalid_option", "timeout must be above 0 and at most 10 minutes.", "timeout")
		}
		timeout = s.timeout
	}
	maxRetries := defaultRetries
	if s.maxRetriesSet {
		if s.maxRetries < 0 || s.maxRetries > 10 {
			return nil, configError("invalid_option", "max_retries must be from 0 to 10.", "max_retries")
		}
		maxRetries = s.maxRetries
	}
	batchSize := 100
	if s.batchSize != 0 {
		if s.batchSize < 1 || s.batchSize > 500 {
			return nil, configError("invalid_option", "batch_size must be from 1 to 500.", "batch_size")
		}
		batchSize = s.batchSize
	}
	flushInterval := time.Second
	if s.flushInterval != 0 {
		if s.flushInterval < time.Millisecond || s.flushInterval > time.Hour {
			return nil, configError("invalid_option", "flush_interval must be from 1 ms to 1 hour.", "flush_interval")
		}
		flushInterval = s.flushInterval
	}
	maxQueueSize := defaultMaxQueueSize
	if s.maxQueueSize != 0 {
		if s.maxQueueSize < 1 || s.maxQueueSize > 1_000_000 {
			return nil, configError("invalid_option", "max_queue_size must be from 1 to 1,000,000.", "max_queue_size")
		}
		maxQueueSize = s.maxQueueSize
	}
	if s.clickIDParam != nil && !paramPattern.MatchString(*s.clickIDParam) {
		return nil, configError("invalid_option", "click_id_param must be 1-32 letters, digits or underscores.", "click_id_param")
	}
	sendMode := Background
	if s.sendMode != "" {
		if s.sendMode != Background && s.sendMode != Sync {
			return nil, configError("invalid_option", "send_mode must be clikgate.Background or clikgate.Sync.", "send_mode")
		}
		sendMode = s.sendMode
	}
	privateMode := PrivateAuto
	if s.privateMode != "" {
		if s.privateMode != PrivateAuto && s.privateMode != PrivateOn && s.privateMode != PrivateOff {
			return nil, configError("invalid_option", "private_mode must be clikgate.PrivateAuto, PrivateOn or PrivateOff.", "private_mode")
		}
		privateMode = s.privateMode
	}

	httpClient, err := buildHTTPClient(s)
	if err != nil {
		return nil, err
	}
	clock := s.clock
	if clock == nil {
		clock = systemClock{}
	}
	random := s.random
	if random == nil {
		random = newLockedRandom().Float64
	}

	c := &Client{
		mode:          m[1],
		clock:         clock,
		privateMode:   privateMode,
		sendMode:      sendMode,
		onError:       s.onError,
		batchSize:     batchSize,
		flushInterval: flushInterval,
		maxQueueSize:  maxQueueSize,
	}
	if s.clickIDParam != nil {
		c.explicitClickIDParam = *s.clickIDParam
	}
	c.log = newLogger(s.logger)
	// The long poll of a connection (signing, messages) waits longer than an application's own client Timeout may allow, so
	// it uses a copy without one; every attempt still has its own deadline
	longPoll := *httpClient
	longPoll.Timeout = 0
	c.req = &requester{apiKey: func() string { return apiKey }, baseURL: baseURL, timeout: timeout, maxRetries: maxRetries, userAgent: userAgent(), http: httpClient, longPoll: &longPoll, clock: clock, random: random}
	c.config = &configCache{req: c.req, clock: clock, log: c.log, timeout: timeout}
	if err := c.loadIdentitySecrets(s); err != nil {
		return nil, err
	}

	c.Goals = &GoalsService{c: c}
	c.Conversions = &ConversionsService{c: c}
	c.Payments = &PaymentsService{c: c}
	c.Links = &LinksService{c: c}
	c.Clicks = &ClicksService{c: c}
	c.ClickIDs = &ClickIDsService{c: c}
	c.KnownCustomers = &KnownCustomersService{c: c}
	c.Referrals = &ReferralsService{c: c}
	c.Privacy = &PrivacyService{c: c}
	c.People = &PeopleService{c: c}
	c.Installs = &InstallsService{c: c}
	c.Codes = &CodesService{c: c}
	c.Customers = &CustomersService{c: c}
	c.Segments = &SegmentsService{c: c}
	c.QuestionAnswers = &QuestionAnswersService{c: c}
	c.Flows = &FlowsService{c: c}
	c.WebsiteMessages = &WebsiteMessagesService{c: c}
	c.DiscountCodeLists = &DiscountCodeListsService{c: c}
	c.CustomerImports = &CustomerImportsService{c: c}
	c.ReferralCodes = &ReferralCodesService{c: c}
	c.CreatorProgramme = &CreatorProgrammeService{c: c}
	c.Installations = &InstallationsService{c: c}
	c.Carts = &CartsService{c: c}
	c.Push = &PushService{c: c}
	c.Webhooks = &WebhooksService{c: c}
	c.API = api.NewClient(c.req)

	for _, f := range s.extra {
		if err := f(c); err != nil {
			return nil, err
		}
	}
	c.queue = newGoalQueue(c)
	// Leased work: every kind joins the one loop, then it starts
	c.setUpLeases(random)
	if err := c.setUpSigning(s, httpClient, random); err != nil {
		return nil, err
	}
	c.startLeases()
	if err := c.setUpMessages(s.messages); err != nil {
		return nil, err
	}
	return c, nil
}

// Mode is "live" or "test", from the API key's prefix.
func (c *Client) Mode() string { return c.mode }

// checkBaseURL allows https:// addresses, and http:// only for this machine.
func checkBaseURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return configError("invalid_option", "base_url is not a URL.", "base_url")
	}
	if u.Scheme == "https" {
		return nil
	}
	if u.Scheme == "http" {
		switch u.Hostname() {
		case "localhost", "127.0.0.1", "::1":
			return nil
		}
	}
	return configError("invalid_option", "base_url must use https:// (http:// only for localhost).", "base_url")
}

// noRedirects makes a client return a redirect as it is, instead of following it.
func noRedirects(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

// buildHTTPClient is the caller's client (a copy with redirects off), or a new one with the proxy settings.
func buildHTTPClient(s *settings) (*http.Client, error) {
	if s.httpClient != nil {
		if s.proxy != nil || s.noProxy {
			return nil, configError("invalid_option", "Set the proxy on your own http.Client, not with WithProxy, when you use WithHTTPClient.", "proxy")
		}
		copied := *s.httpClient
		copied.CheckRedirect = noRedirects
		return &copied, nil
	}
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: time.Second,
	}
	switch {
	case s.noProxy:
		transport.Proxy = nil
	case s.proxy != nil:
		p, err := url.Parse(*s.proxy)
		if err != nil || (p.Scheme != "http" && p.Scheme != "https") || p.Host == "" {
			return nil, configError("invalid_option", "proxy must be an http:// or https:// URL.", "proxy")
		}
		transport.Proxy = http.ProxyURL(p)
	}
	return &http.Client{Transport: transport, CheckRedirect: noRedirects}, nil
}
