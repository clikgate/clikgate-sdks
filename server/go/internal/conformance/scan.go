package main

// The secret scan: everything the SDK wrote during the run (log lines, OnError reports and the messages of the
// errors the steps returned) must hold no secret and none of the personal values the cases sent.

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"

	"github.com/clikgate/clikgate-go/internal/logscan"
)

// scanItem is one piece of text to scan, with the case's personal values to look for too.
type scanItem struct {
	source string
	text   string
	values []string
}

// personalKeys are the argument names whose values must never be written: customer IDs, contact details,
// hashed identifiers and secrets.
var personalKeys = map[string]bool{
	"customer_id": true, "customer_user_id": true, "referee_customer_id": true,
	"email": true, "phone": true, "hashed_email": true, "hashed_phone_e164": true, "hashed_phone_digits": true,
	"secret": true, "secrets": true,
}

// personalValues collects the strings under personalKeys anywhere in the case's step arguments.
func personalValues(c runnerCase) []string {
	seen := map[string]bool{}
	var walk func(key string, v any)
	walk = func(key string, v any) {
		switch x := v.(type) {
		case string:
			if personalKeys[key] {
				seen[x] = true
			}
		case []any:
			for _, item := range x {
				walk(key, item)
			}
		case map[string]any:
			for k, item := range x {
				walk(k, item)
			}
		}
	}
	for _, s := range c.Steps {
		walk("", s.Args)
	}
	out := make([]string, 0, len(seen))
	for v := range seen {
		out = append(out, v)
	}
	sort.Strings(out)
	return out
}

// scanItems is the text of this case to scan.
func (r *caseRun) scanItems() []scanItem {
	values := personalValues(r.c)
	r.captured.mu.Lock()
	defer r.captured.mu.Unlock()
	var out []scanItem
	for _, line := range r.captured.lines {
		out = append(out, scanItem{source: r.c.ID + " (log)", text: line, values: values})
	}
	if len(r.captured.onError) > 0 {
		data, _ := json.Marshal(r.captured.onError)
		out = append(out, scanItem{source: r.c.ID + " (on_error)", text: string(data), values: values})
	}
	for _, msg := range r.stepErrors {
		out = append(out, scanItem{source: r.c.ID + " (error message)", text: msg, values: values})
	}
	return out
}

// scanAll scans every item.
func scanAll(items []scanItem) []logscan.Finding {
	var out []logscan.Finding
	for _, it := range items {
		out = append(out, logscan.Scan(it.source, it.text, it.values)...)
	}
	return out
}

// scanOutputFile scans saved test output (`go test -v ./... > out.txt`) for secrets and returns the exit code: 1
// when anything is found. Findings name the line, never the value.
func scanOutputFile(path string, out io.Writer) int {
	data, err := os.ReadFile(path)
	if err != nil {
		fmt.Fprintln(out, "could not read the file to scan:", err)
		return 1
	}
	findings := logscan.Scan(path, string(data), nil)
	for _, f := range findings {
		fmt.Fprintf(out, "SECRET %s line %d: %s (the value is not shown)\n", f.Source, f.Line, f.Rule)
	}
	fmt.Fprintf(out, "log scan (go): %s checked, %d finding(s)\n", path, len(findings))
	if len(findings) > 0 {
		return 1
	}
	return 0
}
