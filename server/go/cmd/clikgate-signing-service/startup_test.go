package main

// What a process shows once: the start-up line. Each test here runs the service in a process of its own (this test
// binary, started again), with only the environment it is given.

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	if os.Getenv("CLIKGATE_SERVICE_TEST_CHILD") == "1" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		code := cli(ctx, strings.Fields(os.Getenv("CLIKGATE_SERVICE_TEST_ARGS")), deps{stdout: os.Stdout, stderr: os.Stdout, env: os.LookupEnv})
		stop()
		os.Exit(code)
	}
	os.Exit(m.Run())
}

// child runs the command in a process of its own and returns its output and exit code. With until, the process is
// interrupted once until returns (a run that must be stopped).
func child(t *testing.T, args string, env map[string]string, until func()) (string, int) {
	t.Helper()
	if until != nil && runtime.GOOS == "windows" {
		t.Skip("a process can't be interrupted this way on Windows")
	}
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = []string{"CLIKGATE_SERVICE_TEST_CHILD=1", "CLIKGATE_SERVICE_TEST_ARGS=" + args}
	for name, value := range env {
		cmd.Env = append(cmd.Env, name+"="+value)
	}
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Start(); err != nil {
		t.Fatal("cannot start the child process")
	}
	if until != nil {
		until()
		_ = cmd.Process.Signal(os.Interrupt)
	}
	finished := make(chan error, 1)
	go func() { finished <- cmd.Wait() }()
	select {
	case <-finished:
	case <-time.After(30 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatalf("the child process didn't end: %s", out.String())
	}
	return out.String(), cmd.ProcessState.ExitCode()
}

func TestStartupLineSaysOutgoingConnectionOnly(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	request, _ := requestObject(c.Request)
	h.offer(request)
	env := caseEnv(t, keys, c, h.server.URL)
	env["CLIKGATE_SIGNING_REQUEST_KEY"] = "cgrk_" + strings.Repeat("a", 52)
	var result map[string]any
	text, code := child(t, "run", env, func() {
		select {
		case result = <-h.results:
		case <-time.After(20 * time.Second):
		}
	})
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, text)
	}
	if result == nil {
		t.Fatalf("no answer: %s", text)
	}
	line := "Clikgate signing is on: live key " + keys["ed25519 live key 1"].KeyID + " (secret key), no backup key, no test key; keys from the environment; rules " + env["CLIKGATE_SIGNING_RULES"] + "; mode rules; outgoing connection\""
	if !strings.Contains(text, line) {
		t.Errorf("no start-up line %q in: %s", line, text)
	}
	if strings.Contains(text, "outgoing connection and signing route") {
		t.Error("the start-up line claims a signing route")
	}
	if strings.Contains(text, "cgrk_") || strings.Contains(text, keys["ed25519 live key 1"].secret()) || strings.Contains(text, testAPIKey) {
		t.Fatal("a secret appears in the output")
	}
}

func TestCheckNamesTheKeyVault(t *testing.T) {
	keys := readVectorKeys(t)
	kms := fakeKMS(t, keys["ed25519 live key 1"])
	env := map[string]string{
		"CLIKGATE_API_KEY":      testAPIKey,
		"CLIKGATE_SIGNING_KEY":  "aws-kms://eu-west-1/alias/clikgate-live",
		"AWS_ENDPOINT_URL_KMS":  kms.URL,
		"AWS_ACCESS_KEY_ID":     "AKIASERVICETEST0000",
		"AWS_SECRET_ACCESS_KEY": "service-test-secret-access-key",
	}
	text, code := child(t, "check", env, nil)
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, text)
	}
	if !strings.Contains(text, "live key "+keys["ed25519 live key 1"].KeyID+" (aws-kms)") {
		t.Errorf("the start-up line doesn't name the key vault key: %s", text)
	}
	if strings.Contains(text, "service-test-secret-access-key") {
		t.Fatal("the vault credentials appear in the output")
	}
}
