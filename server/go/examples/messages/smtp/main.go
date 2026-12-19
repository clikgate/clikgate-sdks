// Command smtp sends a flow's emails through your own mail server, with an unsubscribe page that tells Clikgate.
//
//	CLIKGATE_API_KEY=cg_test_… SMTP_HOST=mail.example SMTP_USER=… SMTP_PASSWORD=… LINK_SECRET=$(openssl rand -hex 32) go run ./examples/messages/smtp
//
// Keep one LINK_SECRET: with a new one, the links in the emails you already sent stop working.
//
// The API key needs the scope messages:send. Addresses and names never leave this server.
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/clikgate/clikgate-go"
)

// customer is a row of your own database. Clikgate knows its ID only.
type customer struct{ FirstName, Email string }

var customers = map[string]customer{"user_8841": {"Ada", "ada@shop.example"}}

// links makes and checks the addresses where a person stops these emails. Signed, so nobody can stop them for
// someone else.
type links struct{ site, secret string }

func (l links) seal(customerID string) string {
	mac := hmac.New(sha256.New, []byte(l.secret))
	mac.Write([]byte(customerID))
	return hex.EncodeToString(mac.Sum(nil))
}

func (l links) stop(customerID string) string {
	return l.site + "/stop?" + url.Values{"u": {customerID}, "s": {l.seal(customerID)}}.Encode()
}

// page is the unsubscribe page. A link in an email is opened by scanners too, so opening it changes nothing: the
// button does.
func (l links) page(optOut func(ctx context.Context, customerID string) error) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		customerID := r.URL.Query().Get("u")
		if customerID == "" || !hmac.Equal([]byte(r.URL.Query().Get("s")), []byte(l.seal(customerID))) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.Method != http.MethodPost {
			_, _ = io.WriteString(w, `<form method="post"><button>Stop these emails</button></form>`)
			return
		}
		if err := optOut(r.Context(), customerID); err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, "Please try again in a minute.")
			return
		}
		_, _ = io.WriteString(w, "You will get no more of these emails.")
	})
}

// setUp tells client.Messages what this server knows and does.
func setUp(client *clikgate.Client, l links, m mailer) error {
	messages := client.Messages
	if err := messages.SetVariables([]clikgate.MessageVariable{{Name: "first_name", Description: "The customer's first name"}}); err != nil {
		return err
	}
	messages.OnValues(func(_ context.Context, r clikgate.ValuesRequest) (map[string]any, error) {
		return map[string]any{"first_name": customers[r.CustomerID].FirstName, "unsubscribe_url": l.stop(r.CustomerID)}, nil
	})
	messages.OnContact(func(_ context.Context, r clikgate.ContactRequest) (any, error) {
		return customers[r.CustomerID].Email, nil
	})
	return messages.OnSend(clikgate.ChannelEmail, m.send)
}

func env(name, otherwise string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return otherwise
}

func main() {
	l := links{site: env("SITE", "https://shop.example"), secret: os.Getenv("LINK_SECRET")}
	if len(l.secret) < 32 {
		// Whoever can guess it can stop the emails of any customer
		log.Fatal("set LINK_SECRET to a random text of at least 32 characters")
	}
	client, err := clikgate.New() // reads CLIKGATE_API_KEY
	if err != nil {
		log.Fatal(err)
	}
	m := mailer{host: os.Getenv("SMTP_HOST"), user: os.Getenv("SMTP_USER"), password: os.Getenv("SMTP_PASSWORD"), from: "hello@shop.example", dial: dialTLS}
	if err := setUp(client, l, m); err != nil {
		log.Fatal(err)
	}
	if err := client.Messages.Connect(); err != nil {
		log.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.Handle("/stop", l.page(func(ctx context.Context, customerID string) error {
		return client.Messages.OptOut(ctx, customerID, clikgate.ChannelEmail, clikgate.OptOutParams{})
	}))
	server := &http.Server{Addr: "127.0.0.1:" + env("PORT", "3000"), Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	stop, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	go func() {
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Print(err)
			cancel()
		}
	}()
	<-stop.Done()

	ctx, done := context.WithTimeout(context.Background(), 20*time.Second)
	defer done()
	_ = server.Shutdown(ctx)
	// The messages in hand are sent and answered first
	if err := client.Close(ctx); err != nil {
		log.Print(err)
	}
}
