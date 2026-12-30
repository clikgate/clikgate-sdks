package clikgate

import (
	"runtime"
	"strings"

	"github.com/clikgate/clikgate-go/internal/seam"
)

// sanitiseVersion makes a version fit the API's parser: a leading "go" or "v" is dropped, any character other
// than letters, digits, ".", "+" and "-" becomes "-", and it is cut to 40 characters (SPEC section 4).
func sanitiseVersion(v string) string {
	v = strings.TrimPrefix(strings.TrimPrefix(v, "go"), "v")
	b := []byte(v)
	for i, c := range b {
		ok := c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '.' || c == '+' || c == '-'
		if !ok {
			b[i] = '-'
		}
	}
	if len(b) > 40 {
		b = b[:40]
	}
	return string(b)
}

// archName maps Go's architecture names to the four the API knows; others pass through, lowercased.
func archName(arch string) string {
	switch arch {
	case "amd64":
		return "x64"
	case "arm64":
		return "arm64"
	case "386":
		return "x86"
	case "arm":
		return "arm"
	}
	return strings.ToLower(strings.ReplaceAll(arch, " ", ""))
}

// userAgent is "clikgate-go/<version> (go <go version>; <os> <arch>)", the only thing the SDK tells Clikgate about
// where it runs (no telemetry).
func userAgent() string {
	return buildUserAgent(runtime.Version(), runtime.GOOS, runtime.GOARCH)
}

// productName is what the client calls itself: "clikgate-go/<Version>", or the program named in seam.Product (the
// standalone Signing Service).
func productName() string {
	if seam.Product != "" {
		return seam.Product
	}
	return "clikgate-go/" + sanitiseVersion(Version)
}

func buildUserAgent(goVersion, goos, goarch string) string {
	return productName() + " (go " + sanitiseVersion(cleanGoVersion(goVersion)) + "; " + strings.ToLower(goos) + " " + archName(goarch) + ")"
}

// cleanGoVersion keeps the release number of a Go version: "go1.22.5" is "1.22.5", and a development build
// ("devel go1.28-abc123 …") is "1.28-abc123".
func cleanGoVersion(v string) string {
	if i := strings.Index(v, "go1"); i >= 0 {
		v = v[i+2:]
	}
	if i := strings.IndexAny(v, " \t"); i >= 0 {
		v = v[:i]
	}
	if v == "" || v[0] < '0' || v[0] > '9' {
		return "0"
	}
	return v
}
