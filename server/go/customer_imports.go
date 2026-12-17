package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// Customer imports (SPEC section 36): your existing customers and their past payments, sent from your server. The
// import runs in the background; CustomerImports.Get gives its progress. Customer IDs, attributes and payment
// amounts go in the request body only and are never logged.

// ImportPayment is one past payment of an imported customer.
type ImportPayment struct {
	// AmountMinor is the amount in minor units (kobo, cents).
	AmountMinor int64
	// Currency is the ISO 4217 code (NGN, …).
	Currency string
	// PaidAt is when it was paid: clikgate.Time(t) or RFC 3339 text.
	PaidAt DateTime
}

// ImportRow is one customer to import: your customer ID (as IdentifyUser sends it), and optionally since when they
// are your customer, their attributes and their past payments. Attributes follow the Customer Trail rules: no
// names or contact details (the API refuses them with attribute_not_allowed).
type ImportRow struct {
	CustomerID string
	// CustomerSince is clikgate.Time(t) or RFC 3339 text ("": not sent).
	CustomerSince DateTime
	// Attributes are custom attributes (nil: not sent).
	Attributes map[string]any
	// Payments are past payments (nil: not sent).
	Payments []ImportPayment
}

// wire is the row as the API takes it.
func (r ImportRow) wire() map[string]any {
	row := map[string]any{"customer_id": r.CustomerID}
	setString(row, "customer_since", string(r.CustomerSince))
	if r.Attributes != nil {
		row["attributes"] = r.Attributes
	}
	if r.Payments != nil {
		payments := make([]map[string]any, len(r.Payments))
		for i, p := range r.Payments {
			payments[i] = map[string]any{"amount_minor": p.AmountMinor, "currency": p.Currency, "paid_at": string(p.PaidAt)}
		}
		row["payments"] = payments
	}
	return row
}

// ImportRows imports 1 to 10,000 customers (and their past payments) and returns the import, queued.
//
//	imp, err := client.CustomerImports.ImportRows(ctx, []clikgate.ImportRow{{
//		CustomerID:    user.ID,
//		CustomerSince: clikgate.Time(user.CreatedAt),
//		Attributes:    map[string]any{"plan": "gold"},
//		Payments:      []clikgate.ImportPayment{{AmountMinor: 250000, Currency: "NGN", PaidAt: clikgate.Time(order.PaidAt)}},
//	}})
func (s *CustomerImportsService) ImportRows(ctx context.Context, rows []ImportRow, reqOpts ...RequestOption) (*CustomerImport, error) {
	if len(rows) == 0 {
		return nil, localError("invalid_argument", "rows must be a non-empty list of customers to import.", "rows")
	}
	wire := make([]map[string]any, len(rows))
	for i, r := range rows {
		wire[i] = r.wire()
	}
	return callModel[CustomerImport](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/customer-imports/rows", Body: map[string]any{"rows": wire}}, reqOpts)
}

// List fetches the 20 newest customer imports (not paged).
//
//	imports, err := client.CustomerImports.List(ctx)
func (s *CustomerImportsService) List(ctx context.Context, reqOpts ...RequestOption) (*CustomerImportList, error) {
	return callModel[CustomerImportList](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/customer-imports"}, reqOpts)
}

// Get fetches an import with its progress.
//
//	imp, err := client.CustomerImports.Get(ctx, "cim_…")
//	if err == nil {
//		fmt.Println(imp.Status, imp.ProcessedRows, imp.TotalRows)
//	}
func (s *CustomerImportsService) Get(ctx context.Context, importID string, reqOpts ...RequestOption) (*CustomerImport, error) {
	if err := requireID(importID, "import_id"); err != nil {
		return nil, err
	}
	return callModel[CustomerImport](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/customer-imports/" + pathSegment(importID)}, reqOpts)
}
