package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// requireID refuses an empty ID, and an ID of "." or ".." (it would change the path), before anything is sent: an InvalidRequestError invalid_argument whose param is
// the argument's name. The message names the argument, never a value.
func requireID(id, name string) error {
	if id == "" {
		return localError("invalid_argument", name+" must be a non-empty string.", name)
	}
	if id == "." || id == ".." {
		return localError("invalid_argument", name+` can't be "." or "..".`, name)
	}
	return nil
}

// paramsQuery writes Params as a query string, keys in alphabetical order. A map value becomes key[sub]=value
// (the metadata filter), a list repeats the key, and nil values are left out.
func paramsQuery(params Params) string {
	var q query
	for _, k := range sortedKeys(params) {
		q.add(k, params[k])
	}
	return q.encode()
}

// do sends a call with the caller's request options and returns the answer.
func (c *Client) do(ctx context.Context, call *api.Call, reqOpts []RequestOption) (*api.Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	api.Apply(call, reqOpts)
	return c.req.Do(ctx, call)
}

// callModel sends a call and reads the JSON answer into a model (nil for an empty answer).
func callModel[T any](ctx context.Context, c *Client, call *api.Call, reqOpts []RequestOption) (*T, error) {
	res, err := c.do(ctx, call, reqOpts)
	if err != nil {
		return nil, err
	}
	return decodeResult[T](res)
}

// linkPath is /v1/links/<id> with the ID percent-encoded, or an error for an empty ID.
func linkPath(id string) (string, error) {
	if err := requireID(id, "id"); err != nil {
		return "", err
	}
	return "/v1/links/" + pathSegment(id), nil
}

// Create makes a short link (POST /v1/links). Params uses the API's field names (destination_url, slug, domain,
// og_title, tags, metadata, external_reference, expires_at, …). The link's Warnings include no_preview when it has
// no preview title and image.
//
// With a test key (cg_test_…) the domain is always dev.ciz.to, and the destination may be a full URL or a test
// page: clikgate-test:inspect, clikgate-test:checkout, clikgate-test:app-open or clikgate-test:store.
//
//	link, err := client.Links.Create(ctx, clikgate.Params{
//		"destination_url": "https://example.com/spring",
//		"og_title":        "Spring sale",
//		"metadata":        map[string]any{"seller_id": "sel_ada"},
//	})
func (s *LinksService) Create(ctx context.Context, params Params, reqOpts ...RequestOption) (*Link, error) {
	body := params
	if body == nil {
		body = Params{}
	}
	return callModel[Link](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/links", Body: map[string]any(body)}, reqOpts)
}

// Get fetches a link by its ID.
//
//	link, err := client.Links.Get(ctx, "lnk_…")
func (s *LinksService) Get(ctx context.Context, id string, reqOpts ...RequestOption) (*Link, error) {
	path, err := linkPath(id)
	if err != nil {
		return nil, err
	}
	return callModel[Link](ctx, s.c, &api.Call{Method: "GET", Path: path}, reqOpts)
}

// Update changes a link (PATCH /v1/links/{id}). Params uses the API's field names; a nil value is sent as JSON
// null and clears that field.
//
// When two-person approval is on, a destination change waits for a second person: the result then has Applied
// false and a ChangeRequest. A locked link fails with a LinkLockedError (errors.Is(err, clikgate.ErrLinkLocked));
// it is never retried, and unlocking needs the org:manage permission in the dashboard.
//
//	result, err := client.Links.Update(ctx, "lnk_…", clikgate.Params{"destination_url": "https://example.com/summer", "expires_at": nil})
//	if errors.Is(err, clikgate.ErrLinkLocked) {
//		log.Print("the link is locked")
//	}
func (s *LinksService) Update(ctx context.Context, id string, params Params, reqOpts ...RequestOption) (*LinkUpdateResult, error) {
	path, err := linkPath(id)
	if err != nil {
		return nil, err
	}
	body := params
	if body == nil {
		body = Params{}
	}
	res, err := s.c.do(ctx, &api.Call{Method: "PATCH", Path: path, Body: map[string]any(body)}, reqOpts)
	if err != nil {
		return nil, err
	}
	// 202 Accepted: the change waits for approval, and the body is the change request.
	if res.Status == 202 {
		change, err := decodeResult[LinkChangeRequest](res)
		if err != nil {
			return nil, err
		}
		return &LinkUpdateResult{Applied: false, ChangeRequest: change, Warnings: []LinkWarning{}}, nil
	}
	link, err := decodeResult[Link](res)
	if err != nil {
		return nil, err
	}
	warnings := []LinkWarning{}
	if link != nil && link.Warnings != nil {
		warnings = link.Warnings
	}
	return &LinkUpdateResult{Applied: true, Link: link, Warnings: warnings}, nil
}

// ListPage fetches one page of links (GET /v1/links). Params are query parameters: limit (1 to 100, default 25),
// starting_after, ending_before, and filters such as status, tag and campaign_id. A "metadata" map filters by your
// link metadata, sent as metadata[key]=value.
//
//	page, err := client.Links.ListPage(ctx, clikgate.Params{
//		"limit":    100,
//		"metadata": map[string]string{"seller_id": "sel_ada"},
//	})
func (s *LinksService) ListPage(ctx context.Context, params Params, reqOpts ...RequestOption) (*LinkPage, error) {
	return callModel[LinkPage](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/links", RawQuery: paramsQuery(params)}, reqOpts)
}

// List walks every link, fetching pages lazily as you call Next: the next page is asked for with starting_after
// set to the previous page's next_cursor, keeping your other params.
//
//	it := client.Links.List(clikgate.Params{"status": "active", "limit": 100})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().ShortURL)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *LinksService) List(params Params, reqOpts ...RequestOption) *Iter[*Link] {
	return newIter(func(ctx context.Context, cursor string) ([]*Link, bool, string, error) {
		page, err := s.ListPage(ctx, withCursor(params, "starting_after", cursor), reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// withCursor is a copy of params with key set to cursor, or params itself for the first page (cursor "").
func withCursor(params Params, key, cursor string) Params {
	if cursor == "" {
		return params
	}
	out := make(Params, len(params)+1)
	for k, v := range params {
		out[k] = v
	}
	out[key] = cursor
	return out
}

// Archive archives a link (DELETE /v1/links/{id}): it stops redirecting. It returns the archived link.
//
//	link, err := client.Links.Archive(ctx, "lnk_…")
func (s *LinksService) Archive(ctx context.Context, id string, reqOpts ...RequestOption) (*Link, error) {
	path, err := linkPath(id)
	if err != nil {
		return nil, err
	}
	return callModel[Link](ctx, s.c, &api.Call{Method: "DELETE", Path: path}, reqOpts)
}

// GetByReference fetches a link by your own external reference (its external_reference field).
//
//	link, err := client.Links.GetByReference(ctx, "order-1001")
func (s *LinksService) GetByReference(ctx context.Context, reference string, reqOpts ...RequestOption) (*Link, error) {
	if err := requireID(reference, "reference"); err != nil {
		return nil, err
	}
	return callModel[Link](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/links/by-reference/" + pathSegment(reference)}, reqOpts)
}

// Pause pauses a link: visitors see the paused page until you resume it.
//
//	link, err := client.Links.Pause(ctx, "lnk_…")
func (s *LinksService) Pause(ctx context.Context, id string, reqOpts ...RequestOption) (*Link, error) {
	path, err := linkPath(id)
	if err != nil {
		return nil, err
	}
	return callModel[Link](ctx, s.c, &api.Call{Method: "POST", Path: path + "/pause"}, reqOpts)
}

// Resume resumes a paused link.
//
//	link, err := client.Links.Resume(ctx, "lnk_…")
func (s *LinksService) Resume(ctx context.Context, id string, reqOpts ...RequestOption) (*Link, error) {
	path, err := linkPath(id)
	if err != nil {
		return nil, err
	}
	return callModel[Link](ctx, s.c, &api.Call{Method: "POST", Path: path + "/resume"}, reqOpts)
}

// QROptions are the options of Links.QR. Zero values are not sent (the API's defaults apply).
type QROptions struct {
	// Format is "png" or "svg".
	Format string
	// Size is the image size in pixels, 256 to 2048.
	Size int
	// Margin is the quiet zone around the code, in modules.
	Margin int
	// Dark and Light are hex colours without "#", e.g. "000000".
	Dark  string
	Light string
}

// QR downloads a link's QR code image.
//
//	qr, err := client.Links.QR(ctx, "lnk_…", clikgate.QROptions{Format: "png", Size: 1024})
//	if err == nil {
//		os.WriteFile("qr.png", qr.Data, 0o644)
//	}
func (s *LinksService) QR(ctx context.Context, id string, opts QROptions, reqOpts ...RequestOption) (*QRCode, error) {
	path, err := linkPath(id)
	if err != nil {
		return nil, err
	}
	var q query
	if opts.Format != "" {
		q.add("format", opts.Format)
	}
	if opts.Size != 0 {
		q.add("size", opts.Size)
	}
	if opts.Margin != 0 {
		q.add("margin", opts.Margin)
	}
	if opts.Dark != "" {
		q.add("dark", opts.Dark)
	}
	if opts.Light != "" {
		q.add("light", opts.Light)
	}
	res, err := s.c.do(ctx, &api.Call{Method: "GET", Path: path + "/qr", RawQuery: q.encode()}, reqOpts)
	if err != nil {
		return nil, err
	}
	contentType := res.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	return &QRCode{ContentType: contentType, Data: res.Body}, nil
}

// Get fetches a click by its click ID (clk_…): where it came from, the device, and whether it looks like a bot.
//
//	click, err := client.Clicks.Get(ctx, clickID)
//	if err == nil {
//		fmt.Println(click.Country, click.IsSuspectedBot)
//	}
func (s *ClicksService) Get(ctx context.Context, clickID string, reqOpts ...RequestOption) (*Click, error) {
	if err := requireID(clickID, "click_id"); err != nil {
		return nil, err
	}
	return callModel[Click](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/clicks/" + pathSegment(clickID)}, reqOpts)
}
