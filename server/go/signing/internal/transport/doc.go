// Package transport is how signing requests reach the signer and how its answers leave: the outgoing connection,
// the signing route and the review page of approval links, plus what the SDK hands the signer from the client.
//
// It is a port of the reference implementation in TypeScript (server/signing/src in this repository):
//
//	api.go     signing/src/api.ts: the calls to Clikgate's signing API, over the SDK's own request function
//	worker.go  signing/src/worker.ts: the outgoing connection as one kind of leased work (internal/lease runs it)
//	route.go   signing/src/handler.ts: the signing route
//	page.go    signing/src/approval-page.ts: the review page
//	sdk.go     server/node/src/signing/index.ts: the client's logger and HTTP client, and the start-up line
//
// The specification is server/signing/SPEC.md (sections 12, 14 and 15); the vector files transport.json and the
// `route` section of requests.json are run against this package in its tests.
//
// Nothing here logs or echoes a body, a document, a key or a request key.
//
// The package is internal: only the signing packages of this module can import it.
package transport
