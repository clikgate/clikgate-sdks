package engine

// The one HTTP call approval needs (FetchLike in signing/src/approval.ts, nodeFetch in signing/src/api.ts): a
// call with a deadline for the whole call and a limit on the whole answer, that never follows a redirect. The
// signer's transports (the outgoing connection, the review page) may hand in their own Fetcher; without one the
// small standard-library Fetcher below is used.

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"time"
)

// FetchRequest is one HTTP call.
type FetchRequest struct {
	// Method is GET or POST.
	Method string
	URL    string
	// Headers are sent as they are.
	Headers map[string]string
	// Body is sent as it is; nil for none.
	Body []byte
	// Timeout covers the whole call, answer included; 0 for none beyond the context's.
	Timeout time.Duration
	// MaxBytes is the most the answer's body may hold; a longer answer is an error. 0 for no limit.
	MaxBytes int64
}

// FetchResponse is the answer to a call.
type FetchResponse struct {
	Status int
	// Headers holds the first value of each header, under its canonical name (Content-Type).
	Headers map[string]string
	Body    []byte
}

// Fetcher makes one HTTP call. It returns an error when the call can't be made, takes too long or answers with
// more than MaxBytes; a status that isn't 2xx is an answer, not an error. It never follows a redirect.
type Fetcher interface {
	Fetch(ctx context.Context, request FetchRequest) (FetchResponse, error)
}

// FetcherFunc lets a plain function be a Fetcher.
//
//	fetcher := FetcherFunc(func(ctx context.Context, r FetchRequest) (FetchResponse, error) { … })
type FetcherFunc func(ctx context.Context, request FetchRequest) (FetchResponse, error)

// Fetch calls the function.
//
//	response, err := fetcher.Fetch(ctx, FetchRequest{Method: "GET", URL: "https://example.com/"})
func (f FetcherFunc) Fetch(ctx context.Context, request FetchRequest) (FetchResponse, error) {
	return f(ctx, request)
}

// errAnswerTooLarge is the error for an answer over MaxBytes.
var errAnswerTooLarge = errors.New("the answer is larger than allowed")

// standardFetcher is the Fetcher used when none is given: net/http, without redirects.
type standardFetcher struct {
	client *http.Client
}

// NewStandardFetcher gives a Fetcher made with net/http that never follows a redirect.
//
//	fetcher := NewStandardFetcher()
func NewStandardFetcher() Fetcher {
	return &standardFetcher{client: &http.Client{
		// A redirect is answered as it is: nothing the signer calls may send it somewhere else
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (f *standardFetcher) Fetch(ctx context.Context, request FetchRequest) (FetchResponse, error) {
	if request.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, request.Timeout)
		defer cancel()
	}
	var body io.Reader
	if request.Body != nil {
		body = bytes.NewReader(request.Body)
	}
	httpRequest, err := http.NewRequestWithContext(ctx, request.Method, request.URL, body)
	if err != nil {
		return FetchResponse{}, err
	}
	for name, value := range request.Headers {
		httpRequest.Header.Set(name, value)
	}
	answer, err := f.client.Do(httpRequest)
	if err != nil {
		return FetchResponse{}, err
	}
	defer answer.Body.Close()
	reader := io.Reader(answer.Body)
	if request.MaxBytes > 0 {
		// One byte more than allowed tells a long answer from one that is exactly as long as allowed
		reader = io.LimitReader(answer.Body, request.MaxBytes+1)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return FetchResponse{}, err
	}
	if request.MaxBytes > 0 && int64(len(data)) > request.MaxBytes {
		return FetchResponse{}, errAnswerTooLarge
	}
	headers := map[string]string{}
	for name, values := range answer.Header {
		if len(values) > 0 {
			headers[name] = values[0]
		}
	}
	return FetchResponse{Status: answer.StatusCode, Headers: headers, Body: data}, nil
}
