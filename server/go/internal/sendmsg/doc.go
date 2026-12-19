// Package sendmsg is the part of client.Messages that needs no network and no client: reading a send request, and
// filling its variables (server SPEC 40.3 and 40.4). The root package calls the application's functions and Clikgate
// around it, and the signing package looks at a request's Content with its text rules.
//
// Nothing here logs, and no error here holds content or a value.
package sendmsg
