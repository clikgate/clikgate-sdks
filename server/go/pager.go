package clikgate

import (
	"context"
	"encoding/json"
)

// Paging (SPEC section 11). A list call answers one page at a time: {object: "list", data, has_more,
// next_cursor}. The auto-paging methods (Links.List, Referrals.List, People.Search, Customers.List,
// Segments.Members) return an *Iter that asks for the next page only when the items of the page it holds are used
// up, one request at a time.

// pageFetcher asks for one page. cursor is "" for the first page, else the previous page's next_cursor. It returns
// the page's items, whether there are more, and the cursor of the next page.
type pageFetcher[T any] func(ctx context.Context, cursor string) (items []T, hasMore bool, next string, err error)

// Iter walks every item of a list, fetching pages lazily: a request is made only when the items already fetched
// are used up. Go 1.22 has no range-over-function loops, so you call Next until it returns false, then check Err.
//
//	it := client.Links.List(clikgate.Params{"status": "active", "limit": 100})
//	for it.Next(ctx) {
//		link := it.Current()
//		fmt.Println(link.ShortURL)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
//
// An Iter is meant for one goroutine at a time.
type Iter[T any] struct {
	fetch   pageFetcher[T]
	cursor  string
	items   []T
	pos     int
	current T
	done    bool
	err     error
}

// newIter makes an iterator over the pages that fetch returns.
func newIter[T any](fetch pageFetcher[T]) *Iter[T] {
	return &Iter[T]{fetch: fetch}
}

// errIter is an iterator that fails at once with err (a local check that failed before any request).
func errIter[T any](err error) *Iter[T] {
	return &Iter[T]{done: true, err: err}
}

// Next moves to the next item, fetching the next page when needed (with ctx). It returns false at the end of the
// list or on an error: then look at Err.
//
//	for it.Next(ctx) {
//		use(it.Current())
//	}
func (it *Iter[T]) Next(ctx context.Context) bool {
	if ctx == nil {
		ctx = context.Background()
	}
	for {
		if it.pos < len(it.items) {
			it.current = it.items[it.pos]
			it.pos++
			return true
		}
		if it.done || it.err != nil {
			var zero T
			it.current = zero
			return false
		}
		items, hasMore, next, err := it.fetch(ctx, it.cursor)
		if err != nil {
			it.err = err
			it.done = true
			continue
		}
		it.items, it.pos = items, 0
		// Stop after this page when the API says there is no more, or gives no cursor to go on with.
		if !hasMore || next == "" {
			it.done = true
		} else {
			it.cursor = next
		}
	}
}

// Current is the item Next moved to (the zero value before the first Next and after the end).
//
//	link := it.Current()
func (it *Iter[T]) Current() T { return it.current }

// Err is the error that stopped the iteration, or nil when it reached the end of the list.
//
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (it *Iter[T]) Err() error { return it.err }

// Collect gathers up to limit items (limit <= 0 means every item) into a slice, fetching pages as needed.
//
//	links, err := client.Links.List(nil).Collect(ctx, 500)
func (it *Iter[T]) Collect(ctx context.Context, limit int) ([]T, error) {
	var out []T
	for (limit <= 0 || len(out) < limit) && it.Next(ctx) {
		out = append(out, it.Current())
	}
	return out, it.Err()
}

// All returns a function that yields every item (and, at the end, an error if one stopped the iteration). With Go
// 1.23 or newer you can range over it; with Go 1.22 call it with your own yield function.
//
//	// Go 1.23 and newer:
//	for link, err := range client.Links.List(nil).All(ctx) {
//		if err != nil {
//			return err
//		}
//		fmt.Println(link.ShortURL)
//	}
func (it *Iter[T]) All(ctx context.Context) func(yield func(T, error) bool) {
	return func(yield func(T, error) bool) {
		for it.Next(ctx) {
			if !yield(it.Current(), nil) {
				return
			}
		}
		if err := it.Err(); err != nil {
			var zero T
			yield(zero, err)
		}
	}
}

// ListPage is one page of a list: {object: "list", data, has_more, next_cursor}. Ask for the next page with the
// list call's cursor parameter set to NextCursor (starting_after for links and referrals, cursor for people).
//
//	page, err := client.Links.ListPage(ctx, clikgate.Params{"limit": 100})
//	if err == nil && page.HasMore {
//		next, err := client.Links.ListPage(ctx, clikgate.Params{"limit": 100, "starting_after": page.NextCursor})
//	}
type ListPage[T any] struct {
	rawObject
	// Object is "list".
	Object string `json:"object"`
	// Data holds the page's items.
	Data []T `json:"data"`
	// HasMore is true when another page follows.
	HasMore bool `json:"has_more"`
	// NextCursor is the cursor of the next page, or "" when there is none.
	NextCursor string `json:"next_cursor"`
}

// listPageFields is ListPage without its methods, so decoding it doesn't call UnmarshalJSON again.
type listPageFields[T any] struct {
	Object     string `json:"object"`
	Data       []T    `json:"data"`
	HasMore    bool   `json:"has_more"`
	NextCursor string `json:"next_cursor"`
}

// UnmarshalJSON reads a page and keeps its JSON as it was sent.
func (p *ListPage[T]) UnmarshalJSON(b []byte) error {
	var f listPageFields[T]
	if err := decodeJSON(b, &f); err != nil {
		return err
	}
	p.Object, p.Data, p.HasMore, p.NextCursor = f.Object, f.Data, f.HasMore, f.NextCursor
	p.keep(b)
	return nil
}

// MarshalJSON gives the page back as the API sent it, with each item written by its own MarshalJSON (so derived
// fields such as reward amounts are included).
func (p ListPage[T]) MarshalJSON() ([]byte, error) {
	if p.raw == nil {
		return encodeJSON(listPageFields[T]{Object: p.Object, Data: p.Data, HasMore: p.HasMore, NextCursor: p.NextCursor})
	}
	return withItems(p.raw, "data", p.Data)
}

// withItems is the kept JSON with one list field replaced by the given items, each written by its own
// MarshalJSON. Unknown fields stay as they were.
func withItems[T any](raw json.RawMessage, key string, items []T) ([]byte, error) {
	return patchRaw(raw, func(m map[string]any) error {
		if _, present := m[key]; !present {
			return nil
		}
		encoded, err := json.Marshal(items)
		if err != nil {
			return err
		}
		m[key] = json.RawMessage(encoded)
		return nil
	})
}

// patchRaw decodes kept JSON into a map, lets patch change it, and writes it again. Numbers stay exact
// (json.Number). JSON that isn't an object is returned unchanged.
func patchRaw(raw json.RawMessage, patch func(m map[string]any) error) ([]byte, error) {
	var m map[string]any
	if err := decodeJSON(raw, &m); err != nil || m == nil {
		return raw, nil
	}
	if err := patch(m); err != nil {
		return nil, err
	}
	return encodeJSON(m)
}
