package main

// The mock server: started as a child process, and driven through its control API (/__control/…).

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// runnerCase is a case as the mock sends it (README, "RunnerCase"). Numbers stay json.Number, never float64.
type runnerCase struct {
	ID          string         `json:"id"`
	Description string         `json:"description"`
	Client      map[string]any `json:"client"`
	Random      []json.Number  `json:"random"`
	NowMS       json.Number    `json:"now_ms"`
	Steps       []runnerStep   `json:"steps"`
}

// runnerStep is one step: the call and its arguments.
type runnerStep struct {
	Call string         `json:"call"`
	Args map[string]any `json:"args"`
}

// verdict is the mock's answer to /finish.
type verdict struct {
	CaseID   string   `json:"case_id"`
	OK       bool     `json:"ok"`
	Failures []string `json:"failures"`
}

// mockServer is the running mock and the address of its control API.
type mockServer struct {
	cmd  *exec.Cmd
	base string
	http *http.Client
}

// findMock finds server/conformance/mock-server/server.mjs from the working directory or one of its parents.
func findMock() (string, error) {
	dir, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for {
		for _, rel := range []string{
			filepath.Join("conformance", "mock-server", "server.mjs"),
			filepath.Join("server", "conformance", "mock-server", "server.mjs"),
		} {
			p := filepath.Join(dir, rel)
			if _, err := os.Stat(p); err == nil {
				return p, nil
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("could not find server/conformance/mock-server/server.mjs; run from server/go or pass -mock")
		}
		dir = parent
	}
}

// startMock runs `node <path> --port 0` and waits for its CLIKGATE_MOCK_READY line.
func startMock(path string) (*mockServer, error) {
	cmd := exec.Command("node", path, "--port", "0")
	cmd.Stderr = os.Stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	ready := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(stdout)
		sent := false
		for scanner.Scan() {
			line := scanner.Text()
			if !sent && strings.HasPrefix(line, "CLIKGATE_MOCK_READY ") {
				ready <- strings.TrimPrefix(line, "CLIKGATE_MOCK_READY ")
				sent = true
			}
		}
		// Keep reading until the process ends, so its output never blocks it.
		_, _ = io.Copy(io.Discard, stdout)
		if !sent {
			close(ready)
		}
	}()
	select {
	case line, ok := <-ready:
		if !ok {
			_ = cmd.Wait()
			return nil, errors.New("the mock server ended before it was ready")
		}
		var info struct {
			Port int `json:"port"`
		}
		if err := json.Unmarshal([]byte(line), &info); err != nil || info.Port == 0 {
			_ = cmd.Process.Kill()
			return nil, errors.New("the mock server's ready line could not be read")
		}
		// The control client never uses a proxy (the environment's are cleared anyway).
		client := &http.Client{Timeout: 60 * time.Second, Transport: &http.Transport{Proxy: nil}}
		return &mockServer{cmd: cmd, base: fmt.Sprintf("http://127.0.0.1:%d", info.Port), http: client}, nil
	case <-time.After(30 * time.Second):
		_ = cmd.Process.Kill()
		return nil, errors.New("the mock server was not ready after 30 seconds")
	}
}

// stop asks the mock to shut down, then makes sure the process is gone.
func (m *mockServer) stop() {
	_, _ = m.http.Post(m.base+"/__control/shutdown", "application/json", strings.NewReader("{}"))
	done := make(chan struct{})
	go func() {
		_ = m.cmd.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		_ = m.cmd.Process.Kill()
		<-done
	}
}

// control calls a control route: GET when body is nil, else POST with body as JSON. The answer is decoded into
// into, with numbers kept as json.Number.
func (m *mockServer) control(path string, body any, into any) error {
	var res *http.Response
	var err error
	if body == nil {
		res, err = m.http.Get(m.base + "/__control" + path)
	} else {
		data, merr := json.Marshal(body)
		if merr != nil {
			return merr
		}
		res, err = m.http.Post(m.base+"/__control"+path, "application/json", bytes.NewReader(data))
	}
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		return err
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("control %s: HTTP %d", path, res.StatusCode)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	return dec.Decode(into)
}

// listCases is GET /__control/cases?language=go.
func (m *mockServer) listCases() ([]runnerCase, error) {
	var answer struct {
		Cases []runnerCase `json:"cases"`
	}
	if err := m.control("/cases?language=go", nil, &answer); err != nil {
		return nil, err
	}
	return answer.Cases, nil
}

// start is POST /__control/start: it resets the mock, loads the case and returns it again.
func (m *mockServer) start(id string) (runnerCase, error) {
	var c runnerCase
	err := m.control("/start", map[string]any{"case_id": id}, &c)
	return c, err
}

// finish is POST /__control/finish with the outcome; the mock judges the case.
func (m *mockServer) finish(outcome map[string]any) (verdict, error) {
	var v verdict
	err := m.control("/finish", outcome, &v)
	return v, err
}
