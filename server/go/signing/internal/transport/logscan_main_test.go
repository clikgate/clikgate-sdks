package transport

import (
	"os"
	"testing"

	"github.com/clikgate/clikgate-go/internal/logscan"
)

// collected is everything this package's test loggers wrote. Once the tests ran, TestMain scans it for secrets
// and personal data (the log scanner's rules, and the secrets these tests use): a finding fails the package.
var collected logscan.Collector

func TestMain(m *testing.M) {
	os.Exit(logscan.Main(m.Run, &collected, "the transport tests", []string{"our-own-secret", "aws-secret-value", "aws-session-value", "azure-secret-value", "very-secret-key", "session-token-value", "test-secret",
		// the message texts of the test requests: signing never logs them (the publisher is named by ID on purpose)
		"Fund your wallet", "Enter your PIN now", "Bienvenue chez", "Enter your {campaign_name}", "Add money", "A wallet"}, os.Stderr))
}
