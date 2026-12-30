// Command clikgate-signing-service is the standalone Clikgate Signing Service as one file: it signs your in-app and
// website messages on a server of your own, apart from your other servers. It connects out to Clikgate with your
// server API key, takes signing requests, checks each against your rules file, signs it with your key (in memory or
// in your key vault) and sends back only the signature. It opens no port unless you ask for one.
//
// It is the Go SDK's own signing code (package signing) behind a small program, so it signs exactly as every
// Clikgate server SDK does: the same rules, the same formats, the same answers, held to the same shared test
// vectors.
//
//	clikgate-signing-service              start (the same as "run")
//	clikgate-signing-service check        load the keys and the rules, print what is loaded, sign nothing
//	clikgate-signing-service rules-example print a starter rules file
//	clikgate-signing-service version      print the version
//
// Configuration is the environment (keys, the rules file's path, the API key) and the rules file; see README.md.
//
// Files:
//
//	main.go     the commands
//	config.go   what is read from the environment, and the environment the signing code is allowed to see
//	service.go  run: the client, the optional local address, and stopping
//	check.go    check: keys and rules loaded the same way, with no connection to Clikgate
package main

import (
	"context"
	_ "embed"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"syscall"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/seam"
)

//go:embed clikgate-signing.yaml
var rulesExample string

// product is what this program calls itself to Clikgate: in its User-Agent and as the signer.sdk of every answer.
// Clikgate tells a Signing Service from a server SDK by it.
const product = "clikgate-signing-service-go/" + Version

// Exit codes.
const (
	exitOK    = 0
	exitError = 1 // the configuration can't work, or the service couldn't start
	exitUsage = 2
)

const usage = `Clikgate Signing Service ` + Version + `

Usage:
  clikgate-signing-service [run]        connect out to Clikgate and sign requests until stopped
  clikgate-signing-service check        load the keys and the rules, print what is loaded, sign nothing
  clikgate-signing-service rules-example  print a starter rules file (save it as clikgate-signing.yaml)
  clikgate-signing-service version      print the version

Environment:
  CLIKGATE_API_KEY                 your server API key (cg_live_… or cg_test_…); the service connects out with it
  CLIKGATE_SIGNING_KEY             your live key: a secret key (cgsk_live_…) or a key vault reference
  CLIKGATE_SIGNING_BACKUP_KEY      your backup key, or its key vault reference
  CLIKGATE_SIGNING_TEST_KEY        your test key, or its key vault reference
  CLIKGATE_SIGNING_RULES           the path of your rules file (none: the built-in rules)
  CLIKGATE_SIGNING_LISTEN          optional: a local address (127.0.0.1:8080) for /healthz and the review page
  CLIKGATE_LOG_FORMAT              optional: text (default) or json

Two keys in CLIKGATE_SIGNING_KEY, separated by a comma, sign with both: that is how you change keys.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := cli(ctx, os.Args[1:], deps{stdout: os.Stdout, stderr: os.Stderr, env: os.LookupEnv})
	stop()
	os.Exit(code)
}

// deps is what a command uses from the outside world, so that tests can give their own.
type deps struct {
	stdout, stderr io.Writer
	env            func(name string) (string, bool)
	// clock is the client's clock (tests); nil: the real one.
	clock clikgate.Clock
	// listen opens the optional local address (tests count the calls); nil: net.Listen.
	listen listenFunc
	// httpClient makes every call: to Clikgate, key vaults and approval webhooks (tests); nil: the SDK's own.
	httpClient *http.Client
	// started is called once the service runs (tests); nil: nothing.
	started func(*clikgate.Client)
}

// cli runs one command and returns the exit code.
func cli(ctx context.Context, args []string, d deps) int {
	seam.Product = product
	command := "run"
	if len(args) > 0 {
		command = args[0]
	}
	if len(args) > 1 {
		fmt.Fprint(d.stderr, usage)
		return exitUsage
	}
	switch command {
	case "run":
		return run(ctx, d)
	case "check":
		return check(ctx, d)
	case "rules-example":
		fmt.Fprint(d.stdout, rulesExample)
		return exitOK
	case "version", "--version", "-v":
		fmt.Fprintf(d.stdout, "clikgate-signing-service %s (signing code of clikgate-go %s; %s; %s/%s)\n", Version, clikgate.Version, runtime.Version(), runtime.GOOS, runtime.GOARCH)
		return exitOK
	case "help", "--help", "-h":
		fmt.Fprint(d.stdout, usage)
		return exitOK
	default:
		fmt.Fprint(d.stderr, usage)
		return exitUsage
	}
}
