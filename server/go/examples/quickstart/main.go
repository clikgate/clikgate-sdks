// Command quickstart sends one goal: the three-line quick start of the README.
//
//	CLIKGATE_API_KEY=cg_test_… go run ./examples/quickstart
package main

import (
	"context"
	"log"

	"github.com/clikgate/clikgate-go"
)

func main() {
	ctx := context.Background()
	clickID := "" // the click ID you saved with the application ("" when the person didn't come from a link)

	client, err := clikgate.New() // reads CLIKGATE_API_KEY from the environment
	if err != nil {
		log.Fatal(err)
	}
	defer client.Close(ctx) // sends anything still queued, then stops
	if err := client.Goal(ctx, "account_opened", clikgate.GoalOptions{ClickID: clickID, Reference: "APP-55231", Value: "2000000"}); err != nil {
		log.Print(err)
	}
}
