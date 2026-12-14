package clikgate

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// readVectors reads a vector file from the conformance folder into v.
func readVectors(t *testing.T, name string, v any) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "conformance", "vectors", name))
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatalf("parse %s: %v", name, err)
	}
}

func TestCustomerIDVectors(t *testing.T) {
	var file struct {
		MaxLength int `json:"max_length"`
		Vectors   []struct {
			Name      string  `json:"name"`
			Input     string  `json:"input"`
			Allow11   bool    `json:"allow_11_digit_ids"`
			Canonical string  `json:"canonical"`
			Warning   *string `json:"warning"`
		} `json:"vectors"`
	}
	readVectors(t, "customer-id-vectors.json", &file)
	if file.MaxLength != CustomerIDMaxLength {
		t.Errorf("max_length: the vectors say %d", file.MaxLength)
	}
	if len(file.Vectors) == 0 {
		t.Fatal("no vectors")
	}
	for _, v := range file.Vectors {
		if got := CanonicalCustomerID(v.Input); got != v.Canonical {
			t.Errorf("canonical mismatch in vector %s", v.Name)
		}
		want := ""
		if v.Warning != nil {
			want = *v.Warning
		}
		if got := CustomerIDWarning(v.Input, v.Allow11); got != want {
			t.Errorf("warning mismatch in vector %s: got %q want %q", v.Name, got, want)
		}
	}
}

func TestNFCKnownCases(t *testing.T) {
	cases := []struct{ in, want string }{
		{"abc", "abc"},
		{"café", "café"},
		{"café", "café"},
		// o + dot below + grave: ọ (U+1ECD) then the grave stays a mark.
		{"ọ̀", "ọ̀"},
		// The same marks in the other order are reordered first (dot below has the lower class).
		{"ọ̀", "ọ̀"},
		// Hangul jamo compose into a syllable; a syllable decomposes and recomposes to itself.
		{"각", "각"},
		{"각", "각"},
		// A composition exclusion (U+0958) stays decomposed.
		{"क़", "क़"},
		// A singleton (Ohm sign) becomes Omega.
		{"Ω", "Ω"},
		// A lone combining mark.
		{"́a", "́a"},
		{"", ""},
	}
	for i, c := range cases {
		if got := nfc(c.in); got != c.want {
			t.Errorf("case %d: got %+q want %+q", i, got, c.want)
		}
	}
}

// TestNFCNormalizationTest runs Unicode's own NormalizationTest.txt when CLIKGATE_UCD_DIR names a folder holding
// it (the file is 2.8 MB, so it isn't committed): for every line, NFC(c1) = NFC(c2) = NFC(c3) = c2 and
// NFC(c4) = NFC(c5) = c4.
func TestNFCNormalizationTest(t *testing.T) {
	dir := os.Getenv("CLIKGATE_UCD_DIR")
	if dir == "" {
		t.Skip("set CLIKGATE_UCD_DIR to a folder with NormalizationTest.txt to run the full Unicode test")
	}
	f, err := os.Open(filepath.Join(dir, "NormalizationTest.txt"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	parse := func(field string) string {
		var b strings.Builder
		for _, h := range strings.Fields(field) {
			n, err := strconv.ParseUint(h, 16, 32)
			if err != nil {
				t.Fatalf("bad code point %q", h)
			}
			b.WriteRune(rune(n))
		}
		return b.String()
	}
	sc := bufio.NewScanner(f)
	lines := 0
	for sc.Scan() {
		line := sc.Text()
		if line == "" || line[0] == '#' || line[0] == '@' {
			continue
		}
		fields := strings.Split(line, ";")
		if len(fields) < 5 {
			continue
		}
		c := make([]string, 5)
		for i := range c {
			c[i] = parse(fields[i])
		}
		lines++
		for i, want := range []string{c[1], c[1], c[1], c[3], c[3]} {
			if got := nfc(c[i]); got != want {
				t.Fatalf("line %q, column %d: got %+q want %+q", line, i+1, got, want)
			}
		}
	}
	if lines < 10000 {
		t.Fatalf("only %d test lines read", lines)
	}
}
