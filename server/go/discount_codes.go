package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// Discount code lists (SPEC section 36): lists of codes a flow step gives out, each once. The SDK never logs a
// code; the API's answers give row numbers, never codes.

// DiscountCodeListCreateParams are the fields of DiscountCodeLists.Create. Name is required.
type DiscountCodeListCreateParams struct {
	Name string
	// LowCodesAlert is how many available codes make the list "low" (nil: the API's default).
	LowCodesAlert *int
}

// DiscountCodeListUpdateParams are the fields of DiscountCodeLists.Update: only the fields set are sent.
type DiscountCodeListUpdateParams struct {
	Name          string
	LowCodesAlert *int
}

// codeListPath is /v1/discount-code-lists/<id> with the ID percent-encoded, or an error for an empty ID.
func codeListPath(listID string) (string, error) {
	if err := requireID(listID, "list_id"); err != nil {
		return "", err
	}
	return "/v1/discount-code-lists/" + pathSegment(listID), nil
}

// List fetches every discount code list (not paged).
//
//	lists, err := client.DiscountCodeLists.List(ctx)
//	if err == nil {
//		for _, l := range lists.Data {
//			fmt.Println(l.Name, l.Available, l.Status)
//		}
//	}
func (s *DiscountCodeListsService) List(ctx context.Context, reqOpts ...RequestOption) (*DiscountCodeListList, error) {
	return callModel[DiscountCodeListList](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/discount-code-lists"}, reqOpts)
}

// Get fetches a discount code list with its counts.
//
//	list, err := client.DiscountCodeLists.Get(ctx, "dcl_…")
func (s *DiscountCodeListsService) Get(ctx context.Context, listID string, reqOpts ...RequestOption) (*DiscountCodeList, error) {
	path, err := codeListPath(listID)
	if err != nil {
		return nil, err
	}
	return callModel[DiscountCodeList](ctx, s.c, &api.Call{Method: "GET", Path: path}, reqOpts)
}

// Create makes an empty discount code list; add codes with AddCodes.
//
//	list, err := client.DiscountCodeLists.Create(ctx, &clikgate.DiscountCodeListCreateParams{Name: "December 10% off", LowCodesAlert: clikgate.Int(50)})
func (s *DiscountCodeListsService) Create(ctx context.Context, params *DiscountCodeListCreateParams, reqOpts ...RequestOption) (*DiscountCodeList, error) {
	body := map[string]any{}
	if params != nil {
		setString(body, "name", params.Name)
		if params.LowCodesAlert != nil {
			body["low_codes_alert"] = *params.LowCodesAlert
		}
	}
	return callModel[DiscountCodeList](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/discount-code-lists", Body: body}, reqOpts)
}

// Update changes a list's name or alert level.
//
//	list, err := client.DiscountCodeLists.Update(ctx, "dcl_…", &clikgate.DiscountCodeListUpdateParams{LowCodesAlert: clikgate.Int(20)})
func (s *DiscountCodeListsService) Update(ctx context.Context, listID string, params *DiscountCodeListUpdateParams, reqOpts ...RequestOption) (*DiscountCodeList, error) {
	path, err := codeListPath(listID)
	if err != nil {
		return nil, err
	}
	body := map[string]any{}
	if params != nil {
		setString(body, "name", params.Name)
		if params.LowCodesAlert != nil {
			body["low_codes_alert"] = *params.LowCodesAlert
		}
	}
	return callModel[DiscountCodeList](ctx, s.c, &api.Call{Method: "PATCH", Path: path, Body: body}, reqOpts)
}

// Delete deletes a discount code list and its codes.
//
//	err := client.DiscountCodeLists.Delete(ctx, "dcl_…")
func (s *DiscountCodeListsService) Delete(ctx context.Context, listID string, reqOpts ...RequestOption) error {
	path, err := codeListPath(listID)
	if err != nil {
		return err
	}
	_, err = s.c.do(ctx, &api.Call{Method: "DELETE", Path: path}, reqOpts)
	return err
}

// AddCodes adds codes to a list: 1 to 10,000 per call, 1 to 64 characters each (letters, digits, -, _ and .).
// Duplicates are skipped and counted; codes that look like an email address or a phone number are refused
// (RefusedByReason["looks_personal"]). The answer gives row numbers, never codes, and the SDK never logs a code.
// More than the API takes is an InvalidRequestError (too_many_codes).
//
//	upload, err := client.DiscountCodeLists.AddCodes(ctx, "dcl_…", []string{"XMAS-7Q2A", "XMAS-9KD3"})
//	if err == nil {
//		fmt.Println(upload.Added, upload.Duplicates, upload.Refused)
//	}
func (s *DiscountCodeListsService) AddCodes(ctx context.Context, listID string, codes []string, reqOpts ...RequestOption) (*DiscountCodeUpload, error) {
	path, err := codeListPath(listID)
	if err != nil {
		return nil, err
	}
	if len(codes) == 0 {
		return nil, localError("invalid_argument", "codes must be a non-empty list of discount codes.", "codes")
	}
	return callModel[DiscountCodeUpload](ctx, s.c, &api.Call{Method: "POST", Path: path + "/codes", Body: map[string]any{"codes": codes}}, reqOpts)
}
