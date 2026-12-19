package connectors

// Email through Amazon SES.

import (
	"context"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/seam"
	"github.com/clikgate/clikgate-go/internal/secret"
)

// SESCredentials are credentials of an AWS user or role that may call ses:SendEmail.
type SESCredentials struct {
	AccessKeyID     string
	SecretAccessKey clikgate.Secret
	// SessionToken is for temporary credentials.
	SessionToken clikgate.Secret
}

// SESOptions are the options of SES.
type SESOptions struct {
	// Region is the AWS region of your SES account: "eu-west-1". Required.
	Region string
	// FromEmail is the address your emails come from. SES must have verified it or its domain. Required.
	FromEmail string
	// FromName is the name next to it, unless your team wrote one in the message.
	FromName string
	// ReplyTo is where answers go.
	ReplyTo string
	// Credentials are fixed credentials. Without them, and without CredentialsFunc, they are found where the process
	// runs: the environment, a web identity token, the container or the instance.
	Credentials *SESCredentials
	// CredentialsFunc gives the credentials, and is asked for each email. An error means "not now": the message is
	// offered again.
	CredentialsFunc func(ctx context.Context) (SESCredentials, error)
	// ConfigurationSet is the configuration set to send with.
	ConfigurationSet string
	// Timeout is the longest one call may take: 10 seconds, at most 15.
	Timeout time.Duration
}

var (
	awsRegion  = regexp.MustCompile(`^[a-z]{2}(?:-[a-z]+)+-[0-9]{1,2}$`)
	awsSet     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	sesLimited = map[string]bool{"Throttling": true, "TooManyRequests": true}
	sesAccount = map[string]bool{"AccountSuspended": true, "SendingPaused": true, "MailFromDomainNotVerified": true, "LimitExceeded": true}
)

// SES sends email through Amazon SES. A provider template of your team's is the template's name. SES's events have the
// message's ID as the tag clikgate_message_id.
//
//	send, err := connectors.SES(connectors.SESOptions{Region: "eu-west-1", FromEmail: "hello@shop.example"})
func SES(options SESOptions) (clikgate.SendFunc, error) { return newSES(options, live()) }

func newSES(options SESOptions, with seams) (clikgate.SendFunc, error) {
	s := &settings{connector: "SES"}
	region := s.text("region", options.Region, awsRegion)
	from := s.sender(options.FromEmail, options.FromName, options.ReplyTo)
	set := s.optional("configuration_set", options.ConfigurationSet, awsSet)
	timeout := s.timeout(options.Timeout)
	find := options.CredentialsFunc
	switch fixed := options.Credentials; {
	case fixed != nil && find != nil:
		s.refuse("credentials", "give Credentials or CredentialsFunc, not both.")
	case fixed != nil:
		kept := *fixed
		if !kept.usable() {
			s.refuse("credentials", "credentials need an access key ID and its secret.")
		}
		find = func(context.Context) (SESCredentials, error) { return kept, nil }
	case find == nil:
		// As the key vaults of message signing find them
		found := seam.FindAWSCredentials(region)
		find = func(ctx context.Context) (SESCredentials, error) {
			c, err := found(ctx)
			return SESCredentials{AccessKeyID: c.AccessKeyID, SecretAccessKey: clikgate.SecretText(c.SecretAccessKey), SessionToken: clikgate.SecretText(c.SessionToken)}, err
		}
	}
	if s.err != nil {
		return nil, s.err
	}
	url := "https://email." + region + ".amazonaws.com"
	if strings.HasPrefix(region, "cn-") {
		url += ".cn"
	}
	url += "/v2/email/outbound-emails"

	return emailConnector("ses", from, with.post, func(ctx context.Context, l *letter) (*ask, *result) {
		stop := func(outcome clikgate.SendOutcome) (*ask, *result) {
			r := noted(outcome, "credentials", nil)
			return nil, &r
		}
		found, ok := askFor(ctx, find)
		if !ok {
			return stop(unavailable)
		}
		if !found.usable() {
			return stop(notConfigured)
		}
		body := encode(sesBody(l, from, set))
		headers, err := seam.SignAWS(seam.AWSRequest{URL: url, ContentType: "application/json", Body: body, Region: region, Service: "ses", Now: with.now(),
			Credentials: seam.AWSCredentials{AccessKeyID: found.AccessKeyID, SecretAccessKey: secret.Reveal(found.SecretAccessKey), SessionToken: secret.Reveal(found.SessionToken)}})
		if err != nil {
			return stop(notConfigured)
		}
		return &ask{url: url, header: headers, body: body, timeout: timeout}, nil
	}, readSES), nil
}

func (c SESCredentials) usable() bool { return c.AccessKeyID != "" && c.SecretAccessKey.IsSet() }

// askFor calls the application's function. Nothing is sent yet, so a panic is no more than an error.
func askFor(ctx context.Context, find func(context.Context) (SESCredentials, error)) (found SESCredentials, ok bool) {
	defer func() {
		if recover() != nil {
			ok = false
		}
	}()
	found, err := find(ctx)
	return found, err == nil
}

func sesBody(l *letter, from sender, set string) map[string]any {
	type pair struct{ Name, Value string }
	utf8 := func(text string) any { return map[string]string{"Data": text, "Charset": "UTF-8"} }
	content := map[string]any{}
	if len(l.headers) > 0 {
		headers := []pair{}
		for name, value := range l.headers {
			headers = append(headers, pair{name, value})
		}
		sort.Slice(headers, func(i, j int) bool { return headers[i].Name < headers[j].Name })
		content["Headers"] = headers
	}
	kind := "Simple"
	if l.template != "" {
		kind = "Template"
		content["TemplateName"], content["TemplateData"] = l.template, encode(l.data)
	} else {
		parts := map[string]any{}
		if l.text != "" {
			parts["Text"] = utf8(l.text)
		}
		if l.html != "" {
			parts["Html"] = utf8(l.html)
		}
		content["Subject"], content["Body"] = utf8(l.subject), parts
	}
	body := map[string]any{
		"FromEmailAddress": mailbox(l.fromName, from.email),
		"Destination":      map[string]any{"ToAddresses": []string{l.to}},
		"Content":          map[string]any{kind: content},
		"EmailTags":        []pair{{messageIDField, l.id}},
	}
	if from.replyTo != "" {
		body["ReplyToAddresses"] = []string{from.replyTo}
	}
	if set != "" {
		body["ConfigurationSetName"] = set
	}
	return body
}

func readSES(a *answer) result {
	name := a.header.Get("X-Amzn-Errortype")
	if name == "" {
		name, _ = at(a.json(), "__type").(string)
	}
	// "com.amazonaws.ses#ThrottlingException:http://…" is Throttling
	name = name[strings.LastIndex(name, "#")+1:]
	name, _, _ = strings.Cut(name, ":")
	name = strings.TrimSuffix(name, "Exception")
	if a.status >= 400 && sesLimited[name] {
		return noted(limited(a.retryAfter()), a.code(), name)
	}
	if a.status >= 400 && sesAccount[name] {
		return noted(notConfigured, a.code(), name)
	}
	return byStatus(a, name)
}
