package seam

// Product names the program a client runs in when that program is Clikgate's own, not an application built on the
// SDK: the standalone Signing Service (cmd/clikgate-signing-service) sets it to "clikgate-signing-service-go/<its
// version>" before it makes its client. The client then names that program, instead of the SDK, in its
// User-Agent and as the signer.sdk of every signing answer, so Clikgate can tell a Signing Service from a server
// SDK. Empty (every application): the SDK's own name, "clikgate-go/<Version>". Code outside this module can't set
// it.
//
//	seam.Product = "clikgate-signing-service-go/1.0.0"
var Product string
