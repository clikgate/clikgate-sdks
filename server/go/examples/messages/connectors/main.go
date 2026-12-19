// Command connectors sends a flow's messages through ready-made provider connectors: email with SendGrid, SMS with
// Termii. No send function of your own to write.
//
//	CLIKGATE_API_KEY=cg_test_… SENDGRID_API_KEY=… TERMII_API_KEY=… TERMII_BASE_URL=… go run ./examples/messages/connectors
//
// Push can go through your server too, with FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)": for when you don't
// want Clikgate to hold your push keys. Otherwise upload them to Clikgate, and it sends your push messages itself.
//
// The API key needs the scope messages:send. The provider keys stay on this server: Clikgate never gets them.
package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"slices"
	"sync"
	"syscall"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/connectors"
)

// database stands in for your own. Clikgate knows a customer's ID only.
type database struct {
	mu        sync.Mutex
	customers map[string]customer
}

type customer struct {
	FirstName, Email, Phone string
	DeviceTokens            []string
}

func (d *database) customer(id string) customer {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.customers[id]
}

func (d *database) forgetDevice(id, token string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	c, ok := d.customers[id]
	if !ok {
		return
	}
	// A new list: a message in hand may still read the old one
	c.DeviceTokens = slices.DeleteFunc(slices.Clone(c.DeviceTokens), func(t string) bool { return t == token })
	d.customers[id] = c
}

// setUp tells client.Messages what this server knows and which providers it sends through. Wrong options are an error
// here, when your server starts, and not with the first message.
func setUp(client *clikgate.Client, db *database, env func(string) string) error {
	m := client.Messages
	if err := m.SetVariables([]clikgate.MessageVariable{{Name: "first_name", Description: "The customer's first name"}}); err != nil {
		return err
	}
	m.OnValues(func(_ context.Context, r clikgate.ValuesRequest) (map[string]any, error) {
		return map[string]any{"first_name": db.customer(r.CustomerID).FirstName}, nil
	})
	// An email address, a phone number with its country code, or the tokens of the customer's devices. None: the message
	// is skipped
	m.OnContact(func(_ context.Context, r clikgate.ContactRequest) (any, error) {
		c := db.customer(r.CustomerID)
		switch r.Channel {
		case clikgate.ChannelEmail:
			return c.Email, nil
		case clikgate.ChannelSMS:
			return c.Phone, nil
		default:
			return c.DeviceTokens, nil
		}
	})
	email, err := connectors.SendGrid(connectors.SendGridOptions{
		APIKey: clikgate.SecretText(env("SENDGRID_API_KEY")), FromEmail: "hello@shop.example", FromName: "Shop",
	})
	if err != nil {
		return err
	}
	sms, err := connectors.Termii(connectors.TermiiOptions{
		APIKey: clikgate.SecretText(env("TERMII_API_KEY")), Sender: "Shop", BaseURL: env("TERMII_BASE_URL"),
	})
	if err != nil {
		return err
	}
	// A marketing email also needs an unsubscribe_url from OnValues: ../smtp has one, with its page
	if err := m.OnSend(clikgate.ChannelEmail, email); err != nil {
		return err
	}
	if err := m.OnSend(clikgate.ChannelSMS, sms); err != nil {
		return err
	}
	account := env("FIREBASE_SERVICE_ACCOUNT")
	if account == "" {
		return nil
	}
	push, err := connectors.FCM(connectors.FCMOptions{
		ServiceAccount: clikgate.SecretText(account),
		// The app was removed from that device: don't try it again
		OnInvalidToken: func(_ context.Context, gone connectors.InvalidToken) { db.forgetDevice(gone.CustomerID, gone.Token) },
	})
	if err != nil {
		return err
	}
	return m.OnSend(clikgate.ChannelPush, push)
}

func main() {
	client, err := clikgate.New() // reads CLIKGATE_API_KEY
	if err != nil {
		log.Fatal(err)
	}
	db := &database{customers: map[string]customer{"user_8841": {FirstName: "Ada", Email: "ada@shop.example", Phone: "+2348030000000"}}}
	if err := setUp(client, db, os.Getenv); err != nil {
		log.Fatal(err)
	}
	if err := client.Messages.Connect(); err != nil {
		log.Fatal(err)
	}
	stop, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	<-stop.Done()
	// The messages in hand are sent and answered first
	ctx, done := context.WithTimeout(context.Background(), 20*time.Second)
	defer done()
	if err := client.Close(ctx); err != nil {
		log.Print(err)
	}
}
