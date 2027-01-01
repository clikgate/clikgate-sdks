package main

// The release check: it refuses while release.json or the deploy files still hold placeholders, and passes only
// when release.json, the deploy files, the Go release and the build agree. The build's environment can't change
// the bytes.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// placeholderRelease is a server/go copy as it is before a release: release.json empty and every file that names the
// image still saying the placeholder.
func placeholderRelease(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "cmd", name)
	if err := os.MkdirAll(filepath.Join(dir, "deploy"), 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(path, text string) {
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(dir, "version.go"), "package main\n\nconst Version = \"1.0.0\"\n")
	for _, f := range imageFiles {
		write(filepath.Join(dir, f), "image: ghcr.io/clikgate/clikgate-signing-service:1.0.0@sha256:"+placeholder+"\n")
	}
	write(filepath.Join(dir, "release.json"), `{"version": "1.0.0", "go": "", "image_digest": "", "files": {}}`)
	return root
}

func TestPlaceholdersAreNotReadyToRelease(t *testing.T) {
	problems := releaseProblems(placeholderRelease(t), "", "go1.27.5")
	text := strings.Join(problems, "\n")
	for _, want := range []string{"no image digest", "no SHA-256 for clikgate-signing-service-", "README.md still says " + placeholder, "deploy/kubernetes.yaml still says " + placeholder} {
		if !strings.Contains(text, want) {
			t.Errorf("the check doesn't refuse %q:\n%s", want, text)
		}
	}
}

// The repository carries the 1.0.0 release values: release.json, the README and the deploy files are filled in, so
// without a build folder the only thing the check misses is the build itself.
func TestTheRepositoryReleaseValuesAreFilledIn(t *testing.T) {
	for _, p := range releaseProblems(filepath.Join("..", ".."), "", "go1.27.5") {
		if strings.Contains(p, placeholder) || strings.Contains(p, "no image digest") || strings.Contains(p, "no SHA-256") {
			t.Errorf("still a placeholder in the repository: %s", p)
		}
	}
}

// fakeRelease is a server/go copy with the service's files that name the image, release.json filled in from a
// build in built, and the deploy files naming digest.
func fakeRelease(t *testing.T, digest string) (root, built string) {
	t.Helper()
	root, built = t.TempDir(), t.TempDir()
	dir := filepath.Join(root, "cmd", name)
	if err := os.MkdirAll(filepath.Join(dir, "deploy"), 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(path, text string) {
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(dir, "version.go"), "package main\n\nconst Version = \"1.0.0\"\n")
	for _, f := range imageFiles {
		write(filepath.Join(dir, f), "image: ghcr.io/clikgate/clikgate-signing-service:1.0.0@"+digest+"\n")
	}
	files := map[string]string{}
	var sums strings.Builder
	for _, target := range targets {
		archive := archiveName("1.0.0", target)
		data := []byte("archive for " + target)
		write(filepath.Join(built, archive), string(data))
		sum := sha256.Sum256(data)
		files[archive] = hex.EncodeToString(sum[:])
		sums.WriteString(files[archive] + "  " + archive + "\n")
	}
	write(filepath.Join(built, "SHA256SUMS"), sums.String())
	release, _ := json.Marshal(releaseFile{Version: "1.0.0", Go: "go1.27.5", ImageDigest: digest, Files: files})
	write(filepath.Join(dir, "release.json"), string(release))
	return root, built
}

func TestAFilledInReleaseIsReady(t *testing.T) {
	digest := "sha256:" + strings.Repeat("ab", 32)
	root, built := fakeRelease(t, digest)
	if problems := releaseProblems(root, built, "go1.27.5"); len(problems) > 0 {
		t.Fatalf("a filled-in release isn't ready: %v", problems)
	}
	if problems := releaseProblems(root, built, "go1.27.6"); len(problems) != 1 || !strings.Contains(problems[0], "Go release") {
		t.Errorf("another Go release isn't refused: %v", problems)
	}
	other := filepath.Join(built, archiveName("1.0.0", "linux-amd64"))
	if err := os.WriteFile(other, []byte("changed"), 0o644); err != nil {
		t.Fatal(err)
	}
	if problems := strings.Join(releaseProblems(root, built, "go1.27.5"), "\n"); !strings.Contains(problems, "isn't the SHA-256 in release.json") {
		t.Errorf("a build that differs from release.json isn't refused: %s", problems)
	}
	root, _ = fakeRelease(t, digest)
	deploy := filepath.Join(root, "cmd", name, "deploy", "render.yaml")
	if err := os.WriteFile(deploy, []byte("url: ghcr.io/clikgate/clikgate-signing-service:1.0.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if problems := strings.Join(releaseProblems(root, "", "go1.27.5"), "\n"); !strings.Contains(problems, "deploy/render.yaml doesn't name the image") {
		t.Errorf("a deploy file without the digest isn't refused: %s", problems)
	}
}

func TestBuildEnvLeavesOutWhatChangesTheBytes(t *testing.T) {
	env := buildEnv([]string{"PATH=/usr/bin", "HOME=/home/x", "GOCACHE=/c", "GOAMD64=v3", "GOEXPERIMENT=boringcrypto", "GOFLAGS=-tags=x", "CGO_ENABLED=1", "CC=clang", "GOARM64=v9.0", "GOTOOLCHAIN=go1.99.0", "SECRET=x"}, "linux", "amd64")
	got := map[string]string{}
	for _, entry := range env {
		key, value, _ := strings.Cut(entry, "=")
		got[key] = value
	}
	want := map[string]string{"PATH": "/usr/bin", "HOME": "/home/x", "GOCACHE": "/c", "GOAMD64": "v1", "GOEXPERIMENT": "", "GOFLAGS": "", "CGO_ENABLED": "0", "GOARM64": "v8.0", "GOTOOLCHAIN": "local", "GOOS": "linux", "GOARCH": "amd64"}
	for key, value := range want {
		if got[key] != value {
			t.Errorf("%s = %q, want %q", key, got[key], value)
		}
	}
	for _, key := range []string{"CC", "SECRET"} {
		if _, ok := got[key]; ok {
			t.Errorf("%s was passed to the build", key)
		}
	}
	if len(env) != len(want) {
		t.Errorf("the build gets %d variables, want %d: %v", len(env), len(want), env)
	}
}
