// Package signing is message signing in the Clikgate Go SDK: client.Signing.
//
// Your own server signs every in-app message before it can be published, and your app shows only messages your
// server signed. Signing turns on by itself when the signing keys are set (CLIKGATE_SIGNING_KEY,
// CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY, or clikgate.WithSigning): the client then connects out to
// Clikgate with its API key, receives signing requests, applies your rules, signs here, and sends the signatures
// back. It opens no port and adds no route. Without keys it stays off and does nothing.
//
//	client, err := clikgate.New(clikgate.WithSigning(signing.Options{Rules: "./clikgate-signing.yaml"}))
//	defer client.Close(ctx)                                        // stops the outgoing connection
//	http.Handle("/clikgate/sign", client.Signing.Handler())        // serverless: the signing route instead
//	notice, err := client.Signing.Revoke(ctx, "live", "")          // the main key is lost or exposed
//
// The formats, the rules and the checks are those of the signing specification (server/signing/SPEC.md in this
// repository); the code under signing/internal is a port of its reference implementation, and runs its vector
// files in its tests. A key never appears in an error, a log line, a status, or any printed or JSON form of the
// options or of Signing: what they show is key IDs.
//
// Files:
//
//	options.go  the options of clikgate.WithSigning and the types they use
//	signing.go  Signing: start and stop, the route, the review page, revocation, status (server/node/src/signing/index.ts)
//
// The outgoing connection, the route and the review page are in signing/internal/transport; the loop that asks
// Clikgate for work is the SDK's general leased-request loop, internal/lease.
package signing
