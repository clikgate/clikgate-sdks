// Package engine is the decision-maker of Clikgate message signing: the settings file, the checks a message goes
// through before it is signed, signing requests and answers, approval, and the Signer that puts them together.
// It does no networking of its own beyond what it is handed: the HTTP calls of approval go through a Fetcher, and a
// key in a key vault comes from a VaultLoader. The outgoing connection, the signing route, the review page and the
// vault adapters live in other packages and plug into the interfaces defined here.
//
// It is a port of the reference implementation in TypeScript (server/signing/src in this repository):
//
//	redact.go      signing/src/rules-file.ts: redact and redactKeys (taking keys out of error messages)
//	yaml.go        signing/src/rules-file.ts: the strict YAML subset reader
//	rules_file.go  signing/src/rules-file.ts: the schema of the settings, parseRules and loadRules
//	rules.go       signing/src/rules.ts: the checks of a message document (checkMessage)
//	request.go     signing/src/request.ts: requests, answers, the route's signature header and address lists
//	verify.go      signing/src/verify.ts: what an app does with a signed message (the reference check)
//	approval.go    signing/src/approval.ts: tokens, the approval step, chat text, webhook signatures
//	fetch.go       the one HTTP call approval needs (FetchLike in approval.ts), with a small default
//	engine.go      signing/src/engine.ts: the Signer, its options, its keys and every decision
//	errors.go      signing/src/engine.ts: SigningConfigurationError and SigningUnavailableError
//	logger.go      signing/src/engine.ts: the logger a signer writes to
//
// The specification is server/signing/SPEC.md; section numbers in comments refer to it. Every decision is the one
// the reference makes for the same input: the vector files in server/conformance/vectors/signing are run against
// this package in its tests.
//
// Nothing here prints a key: errors go through Redact, and the types that hold a key, a request key or a secret
// (KeyInput, Secret, Signer) show only key IDs in every printed and serialised form.
//
// The package is internal: only the signing packages of this module can import it.
package engine
