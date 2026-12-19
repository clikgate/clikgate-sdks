/**
 * Messages your own server sends for a flow ({@code clikgate.messages()}): a flow's email and SMS steps ask this
 * server to send, and its push step can too. The SDK takes the request in, fills your variables here, finds the contact here, calls your send
 * function and answers with a fixed word. An address, a phone number, a name or a filled value never goes to Clikgate.
 * Start at {@link com.clikgate.messages.Messages}.
 */
package com.clikgate.messages;
