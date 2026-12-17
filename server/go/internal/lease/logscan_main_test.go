package lease

import (
	"os"
	"testing"

	"github.com/clikgate/clikgate-go/internal/logscan"
)

// collected is everything this package's test loggers wrote. Once the tests ran, TestMain scans it for secrets
// and personal data (the log scanner's rules, and the secrets these tests use): a finding fails the package.
var collected logscan.Collector

func TestMain(m *testing.M) {
	os.Exit(logscan.Main(m.Run, &collected, "the lease tests", []string{"lse_1", "lse_2"}, os.Stderr))
}
