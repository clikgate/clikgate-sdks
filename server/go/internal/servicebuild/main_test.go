package main

// The release files: the same input gives the same bytes, the archives hold what they should with the right
// modes, and the checksums catch a changed, missing or unlisted archive.

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var sample = []file{
	{name: "clikgate-signing-service", data: []byte("\x7fELF program bytes"), executable: true},
	{name: "LICENSE", data: []byte("MIT License\n")},
	{name: "README.md", data: []byte("# Clikgate Signing Service\n")},
	{name: "clikgate-signing.yaml", data: []byte("version: 1\n")},
}

func archives(t *testing.T, dir string) {
	t.Helper()
	var tgz, zipped bytes.Buffer
	if err := writeTarGz(&tgz, "clikgate-signing-service-1.0.0-linux-amd64", sample); err != nil {
		t.Fatal(err)
	}
	if err := writeZip(&zipped, "clikgate-signing-service-1.0.0-windows-amd64", sample); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "clikgate-signing-service-1.0.0-linux-amd64.tar.gz"), tgz.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "clikgate-signing-service-1.0.0-windows-amd64.zip"), zipped.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writeSums(dir, "1.0.0"); err != nil {
		t.Fatal(err)
	}
}

func TestArchivesAreReproducible(t *testing.T) {
	one, two := t.TempDir(), t.TempDir()
	archives(t, one)
	archives(t, two)
	for _, n := range []string{"clikgate-signing-service-1.0.0-linux-amd64.tar.gz", "clikgate-signing-service-1.0.0-windows-amd64.zip", "SHA256SUMS"} {
		a, _ := os.ReadFile(filepath.Join(one, n))
		b, _ := os.ReadFile(filepath.Join(two, n))
		if len(a) == 0 || !bytes.Equal(a, b) {
			t.Errorf("%s differs between two builds of the same input", n)
		}
	}
	sums, _ := os.ReadFile(filepath.Join(one, "SHA256SUMS"))
	lines := strings.Split(strings.TrimSpace(string(sums)), "\n")
	if len(lines) != 2 || !strings.HasSuffix(lines[0], "  clikgate-signing-service-1.0.0-linux-amd64.tar.gz") || !strings.HasSuffix(lines[1], "  clikgate-signing-service-1.0.0-windows-amd64.zip") {
		t.Errorf("SHA256SUMS is %q", sums)
	}
}

func TestTarHoldsTheProgramAsExecutable(t *testing.T) {
	var tgz bytes.Buffer
	if err := writeTarGz(&tgz, "p", sample); err != nil {
		t.Fatal(err)
	}
	zr, err := gzip.NewReader(&tgz)
	if err != nil {
		t.Fatal(err)
	}
	if zr.Name != "" || !zr.ModTime.IsZero() {
		t.Error("the gzip header carries a name or a time")
	}
	tr := tar.NewReader(zr)
	seen := map[string]int64{}
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if !h.ModTime.Equal(stamp) || h.Uid != 0 || h.Gid != 0 || h.Uname != "" {
			t.Errorf("%s carries a time or an owner of the build machine", h.Name)
		}
		seen[h.Name] = h.Mode
	}
	want := map[string]int64{"p/": 0o755, "p/clikgate-signing-service": 0o755, "p/LICENSE": 0o644, "p/README.md": 0o644, "p/clikgate-signing.yaml": 0o644}
	for n, mode := range want {
		if seen[n] != mode {
			t.Errorf("%s has mode %o, want %o", n, seen[n], mode)
		}
	}
	if len(seen) != len(want) {
		t.Errorf("the archive holds %v", seen)
	}
}

func TestZipHoldsTheProgram(t *testing.T) {
	var zipped bytes.Buffer
	if err := writeZip(&zipped, "p", sample); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(zipped.Bytes()), int64(zipped.Len()))
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, f := range zr.File {
		names = append(names, f.Name)
		if !f.Modified.Equal(stamp) {
			t.Errorf("%s carries the build time", f.Name)
		}
	}
	if strings.Join(names, ",") != "p/,p/clikgate-signing-service,p/LICENSE,p/README.md,p/clikgate-signing.yaml" {
		t.Errorf("the zip holds %v", names)
	}
}

func TestVerifyCatchesChangedMissingAndUnlistedArchives(t *testing.T) {
	dir := t.TempDir()
	archives(t, dir)
	if err := verify(dir); err != nil {
		t.Fatalf("a fresh build doesn't verify: %v", err)
	}
	tgz := filepath.Join(dir, "clikgate-signing-service-1.0.0-linux-amd64.tar.gz")
	original, _ := os.ReadFile(tgz)

	changed := append([]byte{}, original...)
	changed[len(changed)/2] ^= 0x01
	_ = os.WriteFile(tgz, changed, 0o644)
	if err := verify(dir); err == nil || !strings.Contains(err.Error(), "doesn't match its SHA-256") {
		t.Errorf("a changed byte wasn't caught: %v", err)
	}

	_ = os.Remove(tgz)
	if err := verify(dir); err == nil || !strings.Contains(err.Error(), "is listed but missing") {
		t.Errorf("a missing archive wasn't caught: %v", err)
	}

	_ = os.WriteFile(tgz, original, 0o644)
	_ = os.WriteFile(filepath.Join(dir, "clikgate-signing-service-1.0.0-linux-arm64.tar.gz"), []byte("extra"), 0o644)
	if err := verify(dir); err == nil || !strings.Contains(err.Error(), "isn't listed in SHA256SUMS") {
		t.Errorf("an unlisted archive wasn't caught: %v", err)
	}

	_ = os.Remove(filepath.Join(dir, "clikgate-signing-service-1.0.0-linux-arm64.tar.gz"))
	_ = os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte("nonsense\n"), 0o644)
	if err := verify(dir); err == nil {
		t.Error("an unreadable SHA256SUMS passed")
	}
}

func TestVersionIsTheServiceVersion(t *testing.T) {
	if err := os.Chdir(filepath.Join("..", "..")); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chdir(filepath.Join("internal", "servicebuild")) }()
	v, err := version()
	if err != nil || !versionLine.MatchString(`const Version = "`+v+`"`) {
		t.Fatalf("version %q, %v", v, err)
	}
}
