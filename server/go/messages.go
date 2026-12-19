package clikgate

// Messages your own server sends (SPEC 40): client.Messages. A flow's email, SMS or push step asks this server to
// send; the SDK takes the request in, fills your variables here, finds the contact here, calls your send function
// and answers with a fixed word. An address, a phone number, a name or a filled value never goes to Clikgate.
//
// messages_types.go has the types, messages_outcome.go the outcomes, messages_handle.go what happens to one request,
// messages_connection.go the outgoing connection and messages_route.go the webhook route.

import (
	"container/list"
	"context"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/internal/seam"
	"github.com/clikgate/clikgate-go/internal/sendmsg"
)

// The defaults and limits of MessagesOptions, and what one call may hold.
const (
	defaultValuesTimeout = 2 * time.Second
	maxValuesTimeout     = 30 * time.Second
	defaultSendTimeout   = time.Minute
	maxSendTimeout       = 10 * time.Minute
	defaultConcurrency   = 5
	maxConcurrency       = 20

	maxVariables    = 200
	maxVariableName = 41 // one more than a name may have, so that a longer one is refused by name
	maxDescription  = 120
	maxReportItems  = 500
	maxShownRefused = 20
)

// MessagesService sends the messages of your flows through your own server (client.Messages; scope messages:send).
//
// Tell it which variables you fill, where a message goes and how to send it, then Connect:
//
//	m := client.Messages
//	m.OnValues(func(ctx context.Context, r clikgate.ValuesRequest) (map[string]any, error) {
//		user, err := db.User(ctx, r.CustomerID)
//		if err != nil {
//			return nil, err
//		}
//		return map[string]any{"first_name": user.FirstName}, nil
//	})
//	m.OnContact(func(ctx context.Context, r clikgate.ContactRequest) (any, error) { return db.Email(ctx, r.CustomerID) })
//	err := m.OnSend(clikgate.ChannelEmail, func(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
//		return clikgate.SendOutcome{}, mailer.Send(ctx, message.Contact.(string), message.Email)
//	})
//	if err == nil {
//		err = m.Connect()
//	}
//
// It is safe for use by several goroutines.
type MessagesService struct {
	c           *Client
	style       string
	concurrency int
	// workerID is a random name of this process, so Clikgate can tell servers apart. Not a secret.
	workerID string
	handler  *messageHandler
	counts   *tally

	mu         sync.Mutex
	variables  []declaredVariable
	connection *messagesConnection
	loop       *lease.Loop
	closed     bool
}

// declaredVariable is a variable as it goes to Clikgate: nothing but the two. A value next to them never leaves.
type declaredVariable struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
}

func init() {
	seam.PollMessages = func(ctx context.Context, messages any) error { return messages.(*MessagesService).pollOnce(ctx) }
}

// setUpMessages makes client.Messages. It opens nothing: Connect does.
func (c *Client) setUpMessages(given MessagesOptions) error {
	invalid := func(message string) error { return configError("invalid_option", message, "messages") }
	style := string(given.VariableStyle)
	if style == "" {
		style = sendmsg.DefaultStyle
	}
	if !sendmsg.IsStyle(style) {
		return invalid("messages: VariableStyle must be \"{{ }}\", \"{ }\", \"*| |*\" or \"% %\".")
	}
	values, send, concurrency := given.ValuesTimeout, given.SendTimeout, given.Concurrency
	if values == 0 {
		values = defaultValuesTimeout
	}
	if send == 0 {
		send = defaultSendTimeout
	}
	if concurrency == 0 {
		concurrency = defaultConcurrency
	}
	switch {
	case values < 0 || values > maxValuesTimeout:
		return invalid("messages: ValuesTimeout must be above 0 and at most 30 seconds.")
	case send < 0 || send > maxSendTimeout:
		return invalid("messages: SendTimeout must be above 0 and at most 10 minutes.")
	case concurrency < 1 || concurrency > maxConcurrency:
		return invalid("messages: Concurrency must be from 1 to 20.")
	}
	counts := &tally{}
	c.Messages = &MessagesService{
		c: c, style: style, concurrency: concurrency, counts: counts, variables: []declaredVariable{},
		workerID: strings.ReplaceAll(newIdempotencyKey(), "-", ""),
		handler: &messageHandler{c: c, counts: counts, valuesTimeout: values, contactTimeout: contactTimeout, sendTimeout: send,
			senders: map[MessageChannel]SendFunc{}, inHand: map[string]bool{}, started: map[string]*list.Element{}, order: list.New()},
	}
	c.closers = append(c.closers, c.Messages.close)
	return nil
}

// Your functions -----------------------------------------------------------------------------------------------

// SetVariables says which variables this server fills, so your team can use them in messages: names and what they are,
// never a value. At most 200; a second call replaces the first. Connect tells Clikgate; with the webhook route alone,
// call Declare once per deployment.
//
//	err := client.Messages.SetVariables([]clikgate.MessageVariable{{Name: "first_name", Description: "The customer's first name"}})
func (s *MessagesService) SetVariables(variables []MessageVariable) error {
	if len(variables) > maxVariables {
		return localError("invalid_argument", "Give at most 200 variables.", "variables")
	}
	list := make([]declaredVariable, len(variables))
	for i, item := range variables {
		if item.Name == "" {
			return localError("invalid_argument", "Each variable needs a name (item "+strconv.Itoa(i)+").", "variables")
		}
		list[i] = declaredVariable{Name: firstRunes(item.Name, maxVariableName), Description: firstRunes(item.Description, maxDescription)}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.variables = list
	s.changed()
	return nil
}

// changed has the connection say again what this server has. s.mu is held.
func (s *MessagesService) changed() {
	if s.connection != nil {
		s.connection.declareDue.Store(true)
	}
}

// OnValues sets the function that gives the values of the variables a message needs. It may take 2 seconds
// (MessagesOptions.ValuesTimeout). A name that is missing takes the fallback your team wrote; without one, the message
// isn't sent. nil removes the function.
//
//	client.Messages.OnValues(func(ctx context.Context, r clikgate.ValuesRequest) (map[string]any, error) {
//		return map[string]any{"first_name": names[r.CustomerID], "unsubscribe_url": stopLink(r.CustomerID)}, nil
//	})
func (s *MessagesService) OnValues(fn ValuesFunc) {
	s.handler.mu.Lock()
	defer s.handler.mu.Unlock()
	s.handler.values = fn
}

// OnContact sets the function that finds where a message goes: what it returns is Message.Contact in your send
// function. It may take 10 seconds. It is optional: your send function can look it up with Message.CustomerID. nil
// removes the function.
//
//	client.Messages.OnContact(func(ctx context.Context, r clikgate.ContactRequest) (any, error) {
//		return db.Email(ctx, r.CustomerID)
//	})
func (s *MessagesService) OnContact(fn ContactFunc) {
	s.handler.mu.Lock()
	defer s.handler.mu.Unlock()
	s.handler.contact = fn
}

// OnSend sets the function that sends the messages of one channel (see SendFunc). A second call for a channel
// replaces the first.
//
//	err := client.Messages.OnSend(clikgate.ChannelSMS, func(ctx context.Context, m *clikgate.Message) (clikgate.SendOutcome, error) {
//		return clikgate.SendOutcome{}, sms.Send(ctx, m.Contact.(string), m.SMS.Text)
//	})
func (s *MessagesService) OnSend(channel MessageChannel, fn SendFunc) error {
	if err := checkChannel(channel); err != nil {
		return err
	}
	if fn == nil {
		return localError("invalid_argument", "Give a send function.", "fn")
	}
	s.handler.mu.Lock()
	isNew := s.handler.senders[channel] == nil
	s.handler.senders[channel] = fn
	s.handler.mu.Unlock()
	if isNew {
		s.mu.Lock()
		s.changed()
		s.mu.Unlock()
	}
	return nil
}

func checkChannel(channel MessageChannel) error {
	switch channel {
	case ChannelEmail, ChannelSMS, ChannelPush:
		return nil
	}
	return localError("invalid_channel", "The channel must be \"email\", \"sms\" or \"push\".", "channel")
}

// The connection -----------------------------------------------------------------------------------------------

// Connect opens the outgoing connection: this server asks Clikgate for messages to send, with no route and no open
// port. Several servers can connect; each message goes to one of them. It returns at once and works in the
// background until Close. Calling it again does nothing. Without a send function it is a ConfigurationError
// (ErrNoSender). A refused API key is logged, not returned.
//
//	if err := client.Messages.Connect(); err != nil {
//		log.Fatal(err)
//	}
func (s *MessagesService) Connect() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return localError("client_closed", "This Clikgate client is closed.", "")
	}
	if s.loop != nil {
		return nil
	}
	if len(s.handler.channels()) == 0 {
		return configError("messages_no_sender", "Nothing to send with: set a send function first, with client.Messages.OnSend.", "messages")
	}
	// A loop of its own: a slow email provider must not hold up a signature, nor the other way round
	loop := lease.New(lease.Options{Logger: s.c.log.Slog(), Clock: s.c.clock, Random: s.c.req.random})
	if err := loop.Register(s.connectionLocked()); err != nil {
		return configError("messages_no_sender", "The messages connection could not start.", "messages")
	}
	s.loop = loop
	loop.Start()
	return nil
}

func (s *MessagesService) connectionLocked() *messagesConnection {
	if s.connection == nil {
		s.connection = &messagesConnection{s: s}
		s.connection.declareDue.Store(true)
	}
	return s.connection
}

// pollOnce is one turn of the connection, and the requests it brought handled (the conformance runner).
func (s *MessagesService) pollOnce(ctx context.Context) error {
	s.mu.Lock()
	connection := s.connectionLocked()
	s.mu.Unlock()
	items, err := connection.Lease(ctx)
	if err != nil {
		return err
	}
	for _, item := range items {
		connection.Handle(ctx, item)
	}
	_, err = s.counts.wait(ctx, func(c tallyCounts) bool { return c.inHand == 0 })
	return err
}

// close stops asking at once, then waits until the messages in hand are answered, or ctx ends. It never cuts a send
// off: a message that was sent should also be answered.
func (s *MessagesService) close(ctx context.Context) {
	s.mu.Lock()
	s.closed = true
	loop := s.loop
	s.mu.Unlock()
	if loop != nil {
		_ = loop.Stop(ctx)
	}
	_, _ = s.counts.wait(ctx, func(c tallyCounts) bool { return c.inHand == 0 })
}

// busy reports that something of messages still runs: a request in hand, or a function left running.
func (s *MessagesService) busy() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	loop := s.loop
	s.mu.Unlock()
	counts := s.counts.now()
	return counts.inHand > 0 || counts.hung > 0 || (loop != nil && loop.Busy())
}

// Declare tells Clikgate which variables this server fills, how they are written and which channels it sends, and with
// message signing on also the domains your signing settings allow in links. Connect does it by itself; a server that only uses the webhook route calls it once per deployment.
//
//	_, err := client.Messages.Declare(ctx)
func (s *MessagesService) Declare(ctx context.Context, reqOpts ...RequestOption) (*SendServer, error) {
	s.mu.Lock()
	variables := s.variables
	s.mu.Unlock()
	body := map[string]any{
		"protocol": sendmsg.Protocol, "worker_id": s.workerID, "sdk": map[string]string{"name": "go", "version": Version},
		"variable_style": s.style, "channels": s.handler.channels(), "variables": variables,
	}
	// The hosts this server sends links to, so that Clikgate refuses others when the flow is published
	if domains, linkDomains, ok := s.c.Signing.LinkRules(); ok {
		body["link_rules"] = map[string]any{"domains": domains, "link_domains": linkDomains}
	}
	answer, err := callModel[SendServer](ctx, s.c, &api.Call{Method: "POST", Path: sendRequestsPath + "server", Body: body}, reqOpts)
	if err != nil {
		return nil, err
	}
	if answer != nil && len(answer.Variables.Refused) > 0 {
		refused := answer.Variables.Refused
		shown := []string{}
		for _, item := range refused[:min(len(refused), maxShownRefused)] {
			// A name that isn't one can be anything, an address included
			name := "(not a name)"
			if sendmsg.IsName(item.Name) {
				name = item.Name
			}
			shown = append(shown, name+": "+shownCode(item.Code))
		}
		s.c.log.Warn(messagesVariableRefused, "Clikgate messages: "+strconv.Itoa(len(refused))+" of the variables weren't taken ("+strings.Join(shown, ", ")+")")
	}
	return answer, nil
}

// Filling ------------------------------------------------------------------------------------------------------

// Fill fills the variables of a content, as your messages are filled. It sends nothing. opts.Format says where the
// content goes and is required: FormatHTML escapes every value, FormatText and FormatLine don't. A text that calls
// itself safe (template.HTML) is escaped like any other. When a name has neither a value nor a fallback, the error is a
// MissingVariablesError (ErrMissingVariables) with every such name in Names.
//
//	text, err := client.Messages.Fill("Hi {{first_name}}", map[string]any{"first_name": "Ada"}, clikgate.FillOptions{Format: clikgate.FormatText})
func (s *MessagesService) Fill(content string, values map[string]any, opts FillOptions) (string, error) {
	if !sendmsg.IsFormat(string(opts.Format)) {
		return "", localError("invalid_argument", "Say where the content goes: FormatHTML, FormatText or FormatLine.", "format")
	}
	style := string(opts.Style)
	if style == "" {
		style = s.style
	}
	if !sendmsg.IsStyle(style) {
		return "", localError("invalid_argument", "The style must be \"{{ }}\", \"{ }\", \"*| |*\" or \"% %\".", "style")
	}
	given := opts.Variables
	if given == nil {
		s.mu.Lock()
		for _, item := range s.variables {
			given = append(given, FillVariable{Name: item.Name})
		}
		s.mu.Unlock()
		given = append(given, FillVariable{Name: sendmsg.UnsubscribeURL, Kind: sendmsg.KindLink})
	}
	variables := make([]sendmsg.Variable, len(given))
	for i, item := range given {
		v := sendmsg.Variable{Name: item.Name, Source: item.Source, Kind: item.Kind, Fallback: item.Fallback, Value: item.Value}
		if v.Source == "" {
			v.Source = sendmsg.SourceServer
		}
		if v.Kind == "" {
			v.Kind = sendmsg.KindText
		}
		if (v.Source != sendmsg.SourceServer && v.Source != sendmsg.SourceClikgate) || (v.Kind != sendmsg.KindText && v.Kind != sendmsg.KindLink) {
			return "", localError("invalid_argument", "A variable's Source is \"server\" or \"clikgate\", its Kind \"text\" or \"link\" (item "+strconv.Itoa(i)+").", "variables")
		}
		variables[i] = v
	}
	filler := sendmsg.NewFiller(variables, values, style)
	out := filler.Fill(content, string(opts.Format))
	if names := filler.Missing(); len(names) > 0 {
		return "", &Error{Kind: KindMissingVariables, Code: "missing_variable", Message: "No value and no fallback for " + strings.Join(names, ", ") + ".", Names: names}
	}
	return out, nil
}

// Opt-outs and reports -----------------------------------------------------------------------------------------

// OptOut records that a customer opted out of a channel (your unsubscribe page, a "STOP" text): flows stop sending to
// them there. An opt-out Clikgate refuses is an error, so none is lost without a word.
//
//	err := client.Messages.OptOut(ctx, user.ID, clikgate.ChannelEmail, clikgate.OptOutParams{})
func (s *MessagesService) OptOut(ctx context.Context, customerID string, channel MessageChannel, params OptOutParams, reqOpts ...RequestOption) error {
	return s.oneOptOut(ctx, OptOutItem{CustomerID: customerID, Channel: channel, OptedOut: Bool(true), At: params.At}, "opt-out", reqOpts)
}

// OptIn records that a customer wants messages on a channel again.
//
//	err := client.Messages.OptIn(ctx, user.ID, clikgate.ChannelEmail, clikgate.OptOutParams{})
func (s *MessagesService) OptIn(ctx context.Context, customerID string, channel MessageChannel, params OptOutParams, reqOpts ...RequestOption) error {
	return s.oneOptOut(ctx, OptOutItem{CustomerID: customerID, Channel: channel, OptedOut: Bool(false), At: params.At}, "opt-in", reqOpts)
}

func (s *MessagesService) oneOptOut(ctx context.Context, item OptOutItem, name string, reqOpts []RequestOption) error {
	wire, err := item.wire(s.c.wireDateTime(""))
	if err != nil {
		return err
	}
	answer, err := s.postOptOuts(ctx, []map[string]any{wire}, reqOpts)
	if err != nil || answer == nil || len(answer.Rejected) == 0 {
		return err
	}
	code := "refused"
	if answer.Rejected[0] != nil {
		code = shownCode(answer.Rejected[0].Code)
	}
	return &Error{Kind: KindInvalidRequest, Code: code, Message: "Clikgate refused the " + name + " (" + code + ")."}
}

// wire is the item as the API takes it. It always says when the person chose: a retry that arrives after a later
// choice must not undo that one.
func (it OptOutItem) wire(now string) (map[string]any, error) {
	if err := requireID(it.CustomerID, "customer_id"); err != nil {
		return nil, err
	}
	if err := checkChannel(it.Channel); err != nil {
		return nil, err
	}
	out := map[string]any{"customer_id": it.CustomerID, "channel": string(it.Channel), "opted_out": it.OptedOut == nil || *it.OptedOut, "at": now}
	setString(out, "at", string(it.At))
	return out, nil
}

// checkItems refuses an empty list and one that is too long.
func checkItems(count int, param string) error {
	if count == 0 {
		return localError("batch_empty", "Send at least one item.", param)
	}
	if count > maxReportItems {
		return localError("batch_too_large", "Send at most 500 items at a time.", param)
	}
	return nil
}

// ReportOptOuts reports 1 to 500 opt-outs and opt-ins, for example those you had before. The answer says which were
// refused, by position. An item that fails a local check is an error with its Index, and nothing is sent.
//
//	result, err := client.Messages.ReportOptOuts(ctx, []clikgate.OptOutItem{{CustomerID: "user_1", Channel: clikgate.ChannelSMS}})
func (s *MessagesService) ReportOptOuts(ctx context.Context, items []OptOutItem, reqOpts ...RequestOption) (*ReportResult, error) {
	if err := checkItems(len(items), "opt_outs"); err != nil {
		return nil, err
	}
	now := s.c.wireDateTime("")
	wire := make([]map[string]any, len(items))
	for i, item := range items {
		one, err := item.wire(now)
		if err != nil {
			return nil, withIndex(err, i)
		}
		wire[i] = one
	}
	return s.postOptOuts(ctx, wire, reqOpts)
}

func (s *MessagesService) postOptOuts(ctx context.Context, items []map[string]any, reqOpts []RequestOption) (*ReportResult, error) {
	return callModel[ReportResult](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/message-opt-outs", Body: map[string]any{"opt_outs": items}}, reqOpts)
}

// GetOptOuts says which channels a customer opted out of.
//
//	status, err := client.Messages.GetOptOuts(ctx, user.ID)
//	if err == nil && status.Email { … }
func (s *MessagesService) GetOptOuts(ctx context.Context, customerID string, reqOpts ...RequestOption) (*OptOutStatus, error) {
	if err := requireID(customerID, "customer_id"); err != nil {
		return nil, err
	}
	return callModel[OptOutStatus](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/message-opt-outs/lookup", Body: map[string]any{"customer_id": customerID}}, reqOpts)
}

// ReportDelivery reports what your provider said later (delivered, opened, bounced, …), by the message's ID: 1 to 500
// at a time. The answer says which were refused, by position.
//
//	result, err := client.Messages.ReportDelivery(ctx, []clikgate.DeliveryReport{
//		{ID: message.ID, Status: clikgate.DeliveryDelivered, At: clikgate.Time(time.Now())},
//	})
func (s *MessagesService) ReportDelivery(ctx context.Context, reports []DeliveryReport, reqOpts ...RequestOption) (*ReportResult, error) {
	if err := checkItems(len(reports), "reports"); err != nil {
		return nil, err
	}
	wire := make([]map[string]any, len(reports))
	for i, item := range reports {
		if err := requireID(item.ID, "id"); err != nil {
			return nil, withIndex(err, i)
		}
		if err := requireID(item.Status, "status"); err != nil {
			return nil, withIndex(err, i)
		}
		wire[i] = map[string]any{"id": item.ID, "status": item.Status}
		setString(wire[i], "at", string(item.At))
	}
	return callModel[ReportResult](ctx, s.c, &api.Call{Method: "POST", Path: sendRequestsPath + "reports", Body: map[string]any{"reports": wire}}, reqOpts)
}

// By hand ------------------------------------------------------------------------------------------------------

// Start says that a message is about to be sent. It is only for an application that takes send requests in without
// this SDK's connection or route. Send nothing when it returns an error: a ConflictError means someone else has the
// message.
//
// Each call is an attempt of its own, and one attempt only starts a lease (ErrAlreadyStarted for the others). The answer
// has its AttemptID: give it to Result. To ask again after an answer that never came, give both calls the same AttemptID.
//
//	started, err := client.Messages.Start(ctx, request.ID, leaseID, clikgate.StartParams{})
func (s *MessagesService) Start(ctx context.Context, id, leaseID string, params StartParams, reqOpts ...RequestOption) (*SendRequestState, error) {
	if err := requireID(id, "id"); err != nil {
		return nil, err
	}
	if err := requireID(leaseID, "lease_id"); err != nil {
		return nil, err
	}
	attemptID := params.AttemptID
	if attemptID == "" {
		made, err := newAttemptID()
		if err != nil {
			return nil, &Error{Kind: KindClikgate, Code: "no_random_source", Message: "This system gave no random numbers for an attempt ID; nothing was sent."}
		}
		attemptID = made
	} else if !attemptPattern.MatchString(attemptID) {
		return nil, badAttemptID()
	}
	state, err := callModel[SendRequestState](ctx, s.c, startCall(id, leaseID, attemptID), reqOpts)
	if state != nil {
		state.AttemptID = attemptID
	}
	return state, err
}

// Result says what became of a message: the counterpart of Start. Give it the AttemptID of Start's answer: without it,
// OutcomeRetry is refused, because it would open a message that another attempt may have started.
//
//	_, err := client.Messages.Result(ctx, request.ID, leaseID, clikgate.OutcomeAccepted(), clikgate.ResultParams{AttemptID: started.AttemptID})
func (s *MessagesService) Result(ctx context.Context, id, leaseID string, outcome SendOutcome, params ResultParams, reqOpts ...RequestOption) (*SendRequestState, error) {
	if err := requireID(id, "id"); err != nil {
		return nil, err
	}
	if err := requireID(leaseID, "lease_id"); err != nil {
		return nil, err
	}
	if params.AttemptID != "" && !attemptPattern.MatchString(params.AttemptID) {
		return nil, badAttemptID()
	}
	wire, ok := outcome.wire()
	if !ok {
		return nil, localError("invalid_code", "The outcome's status or code isn't one Clikgate knows. Make it with OutcomeAccepted, OutcomeSkipped, OutcomeFailed or OutcomeRetry.", "code")
	}
	return callModel[SendRequestState](ctx, s.c, resultCall(id, leaseID, params.AttemptID, wire), reqOpts)
}

func badAttemptID() error {
	return localError("invalid_argument", "AttemptID must be 32 lower-case hex digits.", "attempt_id")
}

// track counts a request as in hand until the returned function is called.
func (s *MessagesService) track(onConnection bool) func() {
	place := 0
	if onConnection {
		place = 1
	}
	s.counts.change(func(c *tallyCounts) { c.inHand++; c.places += place })
	return func() { s.counts.change(func(c *tallyCounts) { c.inHand--; c.places -= place }) }
}

// warnOtherEvent is the line for an event the messages route does nothing with.
func (s *MessagesService) warnOtherEvent() {
	s.c.log.Warn(messagesOtherEvent, "Clikgate messages: the messages route got an event of another type, and did nothing with it. Give the endpoint send_request.created only, or verify the event yourself and call HandleEvent for that type")
}

func codeAttr(code string) slog.Attr { return slog.String("code", code) }
