package connectors

import (
	"os"
	"testing"

	"github.com/clikgate/clikgate-go/internal/logscan"
)

// collected is every note and every error of this package's tests, and what a whole client logged. Once the tests ran,
// TestMain scans it for secrets and personal data: a finding fails the package.
var collected logscan.Collector

func TestMain(m *testing.M) {
	os.Exit(logscan.Main(m.Run, &collected, "the connector tests", []string{"made-up", "madeup", "PRIVATE KEY", "2348030000000", "ada@shop.example", "Hi Ada", "user_8841", "a1a1a1a1", "tok:1"}, os.Stderr))
}
