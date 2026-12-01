/**
 * Message signing: your own server signs every in-app message before it can be published, and your app shows only
 * messages signed with your keys. {@link com.clikgate.signing.ClikgateSigning} is what the client offers
 * ({@code clikgate.signing()}); the rest is the signing core, a port of the reference that passes every file of the
 * shared signing vectors: canonical JSON, key text, signatures, documents, the settings file, the rules, the request
 * checks, approval, the outgoing connection, the signing route and the key vault adapters.
 */
package com.clikgate.signing;
