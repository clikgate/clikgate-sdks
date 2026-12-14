package clikgate

import (
	"os"
	"testing"

	"github.com/clikgate/clikgate-go/internal/logscan"
)

// collected is everything the signing tests of this package logged (signingLogs). Once the tests ran, TestMain
// scans it for secrets and personal data: a finding fails the package. The conformance harness scans the rest.
var collected logscan.Collector

func TestMain(m *testing.M) {
	os.Exit(logscan.Main(m.Run, &collected, "the client's signing tests", []string{"cgis_PRINTSECRETPRINTSECRETPRINT00"}, os.Stderr))
}
