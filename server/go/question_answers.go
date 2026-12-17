package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// Answers to the question blocks of your in-app messages (SPEC section 35): choices, ratings 1 to 5, short text
// (masked) and skips, by message or by your own customer ID, and the results per question. Groups of 1 to 9 people
// are never shown as numbers. Customer IDs go in request bodies only and are never logged.

// QuestionAnswerListOptions are the options of QuestionAnswers.List and ListPage.
type QuestionAnswerListOptions struct {
	// QuestionID keeps one question (its block ID).
	QuestionID string
	// Limit is 1 to 500 per page (0: the API's default, 100).
	Limit int
	// StartingAfter is the previous page's NextCursor. List starts from it when it is set.
	StartingAfter string
}

// QuestionAnswerLookupOptions are the options of QuestionAnswers.Lookup and LookupPage.
type QuestionAnswerLookupOptions struct {
	// MessageID keeps one message (iam_…).
	MessageID string
	// Limit is 1 to 500 per page (0: the API's default, 100).
	Limit int
	// StartingAfter is the previous page's NextCursor (sent in the body). Lookup starts from it when it is set.
	StartingAfter string
}

// messageQuery is message_id=<id>, or an error for an empty ID.
func messageQuery(messageID string) (query, error) {
	if err := requireID(messageID, "message_id"); err != nil {
		return nil, err
	}
	var q query
	q.add("message_id", messageID)
	return q, nil
}

// ListPage fetches one page of a message's answers, newest first. The next page: the same options with
// StartingAfter set to the page's NextCursor.
//
//	page, err := client.QuestionAnswers.ListPage(ctx, "iam_…", clikgate.QuestionAnswerListOptions{QuestionID: "q_size", Limit: 200})
func (s *QuestionAnswersService) ListPage(ctx context.Context, messageID string, opts QuestionAnswerListOptions, reqOpts ...RequestOption) (*QuestionAnswerPage, error) {
	q, err := messageQuery(messageID)
	if err != nil {
		return nil, err
	}
	if opts.QuestionID != "" {
		q.add("question_id", opts.QuestionID)
	}
	if opts.Limit != 0 {
		q.add("limit", opts.Limit)
	}
	if opts.StartingAfter != "" {
		q.add("starting_after", opts.StartingAfter)
	}
	return callModel[QuestionAnswerPage](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/question-answers", RawQuery: q.encode()}, reqOpts)
}

// List walks every answer to a message, newest first, fetching pages lazily as you call Next.
//
//	it := client.QuestionAnswers.List("iam_…", clikgate.QuestionAnswerListOptions{})
//	for it.Next(ctx) {
//		a := it.Current()
//		fmt.Println(a.QuestionID, a.OptionIDs, a.Rating, a.CustomerID)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *QuestionAnswersService) List(messageID string, opts QuestionAnswerListOptions, reqOpts ...RequestOption) *Iter[*QuestionAnswer] {
	if err := requireID(messageID, "message_id"); err != nil {
		return errIter[*QuestionAnswer](err)
	}
	return newIter(func(ctx context.Context, cursor string) ([]*QuestionAnswer, bool, string, error) {
		o := opts
		if cursor != "" {
			o.StartingAfter = cursor
		}
		page, err := s.ListPage(ctx, messageID, o, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// LookupPage fetches one page of a customer's answers by your own customer ID (sent in the body, never in a URL),
// newest first. The next page: the same options with StartingAfter set to the page's NextCursor. Private mode
// answers an InvalidRequestError (private_mode); a cursor the API can't read, invalid_cursor.
//
//	page, err := client.QuestionAnswers.LookupPage(ctx, user.ID, clikgate.QuestionAnswerLookupOptions{MessageID: "iam_…"})
func (s *QuestionAnswersService) LookupPage(ctx context.Context, customerID string, opts QuestionAnswerLookupOptions, reqOpts ...RequestOption) (*QuestionAnswerPage, error) {
	if err := requireID(customerID, "customer_id"); err != nil {
		return nil, err
	}
	body := map[string]any{"customer_id": customerID}
	setString(body, "message_id", opts.MessageID)
	if opts.Limit != 0 {
		body["limit"] = opts.Limit
	}
	setString(body, "starting_after", opts.StartingAfter)
	return callModel[QuestionAnswerPage](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/question-answers/lookup", Body: body}, reqOpts)
}

// Lookup walks every answer of one customer, newest first, fetching pages lazily as you call Next (each page is a
// POST with the previous page's cursor in the body).
//
//	it := client.QuestionAnswers.Lookup(user.ID, clikgate.QuestionAnswerLookupOptions{})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().MessageID, it.Current().OptionIDs)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *QuestionAnswersService) Lookup(customerID string, opts QuestionAnswerLookupOptions, reqOpts ...RequestOption) *Iter[*QuestionAnswer] {
	if err := requireID(customerID, "customer_id"); err != nil {
		return errIter[*QuestionAnswer](err)
	}
	return newIter(func(ctx context.Context, cursor string) ([]*QuestionAnswer, bool, string, error) {
		o := opts
		if cursor != "" {
			o.StartingAfter = cursor
		}
		page, err := s.LookupPage(ctx, customerID, o, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// Summary gives the results of a message's questions: responses, count and share per option, average rating,
// and the anonymous totals. Groups of 1 to 9 are nil ("Fewer than 10").
//
//	summary, err := client.QuestionAnswers.Summary(ctx, "iam_…")
//	if err == nil {
//		for _, q := range summary.Questions {
//			fmt.Println(q.QuestionID, q.ResponsesText)
//		}
//	}
func (s *QuestionAnswersService) Summary(ctx context.Context, messageID string, reqOpts ...RequestOption) (*QuestionSummary, error) {
	q, err := messageQuery(messageID)
	if err != nil {
		return nil, err
	}
	return callModel[QuestionSummary](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/question-answers/summary", RawQuery: q.encode()}, reqOpts)
}

// Export gives a message's answers as a CSV file and returns its text. The text column is filled only for Owners
// and Admins. Every export is recorded in your organisation's audit log.
//
//	csv, err := client.QuestionAnswers.Export(ctx, "iam_…")
func (s *QuestionAnswersService) Export(ctx context.Context, messageID string, reqOpts ...RequestOption) (string, error) {
	q, err := messageQuery(messageID)
	if err != nil {
		return "", err
	}
	return csvCall(ctx, s.c, &api.Call{Method: "GET", Path: "/v1/question-answers/export", RawQuery: q.encode()}, reqOpts)
}
