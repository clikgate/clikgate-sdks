// Package connectors has ready-made send functions for client.Messages.OnSend: your server sends through your own
// account at a provider. Clikgate never gets the credentials, the recipient or what the provider said.
//
//	send, err := connectors.SendGrid(connectors.SendGridOptions{
//		APIKey:    clikgate.SecretText(os.Getenv("SENDGRID_API_KEY")),
//		FromEmail: "hello@shop.example",
//		FromName:  "Shop",
//	})
//	if err == nil {
//		err = client.Messages.OnSend(clikgate.ChannelEmail, send)
//	}
//
// Email: SendGrid, Brevo, SES and SMTP. SMS: Termii, Infobip, AfricasTalking and Twilio. Push, when you don't want
// Clikgate to hold your push keys: FCM and APNs.
//
// What your OnContact function returns is who gets the message: an email address, a phone number with its country
// code, or one device token or a list of up to 20. An address, number or token that can't be used is "skipped",
// "no_contact"; none at all (no OnContact function) is "failed", "not_configured".
//
// One call is made for one message, on a connection of its own, and it is never made again: when the provider may have
// taken the message, the outcome is "failed". When the outcome isn't "accepted", the client's log has one line,
// messages_provider_answer, with the provider's status and code; never its text, an address, a number or a token.
//
// Wrong options are a ConfigurationError when the connector is made: code "invalid_option", with the option's name in
// Param ("from_email"). A connector is safe for use by several goroutines.
package connectors
