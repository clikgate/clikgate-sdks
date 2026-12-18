// Package textrules holds the text and address rules of Clikgate message signing: the fixed tables, folding a
// text, the order a screen shows it in, the words of a text, requests for secrets, blocked words, contact
// details, placeholders, the values a phone fills in, addresses, and the refusal sentences.
//
// It is a port of the reference implementation in TypeScript (server/signing/src in this repository):
//
//	data.go                 signing/src/data.ts (the tables, read from the embedded data.json and fold.json)
//	bytes.go                the few helpers of signing/src/bytes.ts that these rules need
//	fold.go                 signing/src/text.ts: folding, setting capitals apart, a text's direction
//	display.go              signing/src/text.ts: the order a screen shows
//	words.go                signing/src/text.ts: words, readings and list entries
//	blocked.go              signing/src/text.ts: blocked words and allowed phrases
//	requests.go             signing/src/text.ts: requests for secrets
//	contacts.go             signing/src/text.ts: contact details
//	placeholders.go         signing/src/text.ts: placeholders and the value word lists
//	values.go               signing/src/verify.ts: the values filled in on the phone
//	address.go              signing/src/address.ts
//	reasons.go              signing/src/reasons.ts
//
// Nothing here asks Go about Unicode (no package unicode, no strings.ToLower, no regular expression classes
// such as \s, \w or \d): every decision comes from the tables, so one text gets the same answer in every
// Clikgate SDK. Lengths are counted in code points. Texts must be valid UTF-8: the strict JSON reader of the
// signer makes sure of that before a text gets here.
package textrules
