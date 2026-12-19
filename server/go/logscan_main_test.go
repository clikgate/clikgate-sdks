package clikgate

import (
	"os"
	"testing"

	"github.com/clikgate/clikgate-go/internal/logscan"
)

// collected is everything the signing and messages tests of this package logged (signingLogs). Once the tests ran, TestMain
// scans it for secrets and personal data: a finding fails the package. The conformance harness scans the rest.
var collected logscan.Collector

func TestMain(m *testing.M) {
	os.Exit(logscan.Main(m.Run, &collected, "the client's signing and messages tests", []string{
		"cgis_PRINTSECRETPRINTSECRETPRINT00", "cgis_APPSECRETAPPSECRETAPPSECRET00", "cg_test_printkey0000000000000",
		// the message text and message ID of signingRequestBody: signing never logs them
		"Fund your wallet", "iam_1",
		// the customer, contact, values, content and error texts of the messages tests: none is ever logged
		"user_8841", "ada@example.com", "Ada Lovelace", "Your order is on its way", "lse_message", "password=1234",
	}, os.Stderr))
}
