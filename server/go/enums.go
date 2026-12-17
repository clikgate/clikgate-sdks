package clikgate

// GoalKind is a goal's kind: standard or payment. The constants (GoalKindStandard, GoalKindPayment) are generated
// from Clikgate's OpenAPI document into enums_gen.go. A value this SDK release doesn't know is kept as is.
type GoalKind string

// GoalStatus is a goal result's status: counted, waiting, refused or received (constants in enums_gen.go).
type GoalStatus string

// Provider is a payment gateway or platform (ProviderPaystack, …; constants in enums_gen.go). Any provider key
// works, so a gateway added after this release can be named with Provider("newgateway").
type Provider string

// ExportColumn is a Customer Trail export column (ExportColumnCustomerId, …; constants in enums_gen.go, generated
// from the API's column list). ExportColumn("…") sends any other wire value as given.
type ExportColumn string
