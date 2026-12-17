// Command conformance is the Go runner of the shared server SDK conformance suite (server/conformance/README.md,
// "Runner protocol"). It starts the suite's mock server, runs every case for language "go" with a real client,
// and lets the mock judge each one. Run it from server/go:
//
//	go run ./internal/conformance                  # every case
//	go run ./internal/conformance -filter goals.   # only the cases whose ID contains "goals."
//	go run ./internal/conformance -verbose         # also print the cases that pass
//	go run ./internal/conformance -scan-file out.txt  # only scan saved test output for secrets
//
// Node 18 or later must be on the PATH (the mock server is a Node script). The runner also scans everything the
// SDK logged or reported for secrets (internal/logscan) and fails when it finds one.
package main

import (
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout))
}

// envToClear are the variables the protocol says to unset before any client is made: a key or base URL from the
// environment, or a proxy, would change what the cases see.
var envToClear = []string{
	"CLIKGATE_API_KEY", "CLIKGATE_BASE_URL",
	"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy",
}

// run runs the suite and returns the exit code: 0 when every case passed and nothing secret was found.
func run(args []string, out io.Writer) int {
	flags := flag.NewFlagSet("conformance", flag.ContinueOnError)
	flags.SetOutput(out)
	filter := flags.String("filter", "", "run only the cases whose ID contains this text")
	verbose := flags.Bool("verbose", false, "print the cases that pass too")
	mockPath := flags.String("mock", "", "path to server/conformance/mock-server/server.mjs (found automatically)")
	scanFile := flags.String("scan-file", "", "only scan this file (saved test output) for secrets, then exit")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *scanFile != "" {
		return scanOutputFile(*scanFile, out)
	}

	for _, name := range envToClear {
		_ = os.Unsetenv(name)
	}

	if *mockPath == "" {
		found, err := findMock()
		if err != nil {
			fmt.Fprintln(out, err)
			return 1
		}
		*mockPath = found
	}
	mock, err := startMock(*mockPath)
	if err != nil {
		fmt.Fprintln(out, "could not start the mock server:", err)
		return 1
	}
	defer mock.stop()

	cases, err := mock.listCases()
	if err != nil {
		fmt.Fprintln(out, "could not list the cases:", err)
		return 1
	}

	passed, failed := 0, 0
	var scanned []scanItem
	for _, c := range cases {
		if *filter != "" && !strings.Contains(c.ID, *filter) {
			continue
		}
		ok, items, err := runOne(mock, c, out, *verbose)
		if err != nil {
			fmt.Fprintf(out, "FAIL %s: the runner could not finish the case: %v\n", c.ID, err)
			failed++
			continue
		}
		scanned = append(scanned, items...)
		if ok {
			passed++
		} else {
			failed++
		}
	}

	findings := scanAll(scanned)
	for _, f := range findings {
		fmt.Fprintf(out, "SECRET %s line %d: %s (the value is not shown)\n", f.Source, f.Line, f.Rule)
	}

	fmt.Fprintf(out, "\nconformance (go): %d passed, %d failed, %d total\n", passed, failed, passed+failed)
	fmt.Fprintf(out, "log scan (go): %d texts checked, %d finding(s)\n", len(scanned), len(findings))
	if failed > 0 || passed == 0 || len(findings) > 0 {
		return 1
	}
	return 0
}

// runOne starts, runs, judges and closes one case. It prints the case's failures, and returns whether it passed
// and the text to scan for secrets.
func runOne(mock *mockServer, c runnerCase, out io.Writer, verbose bool) (bool, []scanItem, error) {
	started, err := mock.start(c.ID)
	if err != nil {
		return false, nil, err
	}
	r := runCase(started)
	verdict, err := mock.finish(r.outcome)
	// The protocol closes the client after finish, with a flush timeout of at most one second.
	r.close()
	if err != nil {
		return false, nil, err
	}
	if verdict.OK {
		if verbose {
			fmt.Fprintf(out, "ok   %s\n", c.ID)
		}
	} else {
		fmt.Fprintf(out, "FAIL %s: %s\n", c.ID, c.Description)
		for _, f := range verdict.Failures {
			fmt.Fprintf(out, "  - %s\n", f)
		}
	}
	return verdict.OK, r.scanItems(), nil
}
