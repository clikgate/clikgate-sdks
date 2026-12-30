// Command servicebuild makes the release files of the Signing Service (cmd/clikgate-signing-service): one archive
// per system with the program, its licence, its README and the starter rules file, the SHA256SUMS of the archives,
// and the two Linux programs again for the container image. Run it from server/go:
//
//	go run ./internal/servicebuild                     every system, into dist/signing-service
//	go run ./internal/servicebuild -only darwin-arm64  one system (a quick local check)
//	go run ./internal/servicebuild -verify dist/signing-service
//	go run ./internal/servicebuild -release-check dist/signing-service
//
// Builds are reproducible: the same source and the same Go release give the same bytes (no paths, no build ID, no
// VCS stamp, fixed times and owners in the archives, gzip without a name or time). -verify checks every archive
// against SHA256SUMS, and that SHA256SUMS lists every archive. -release-check checks a build against what a release
// publishes (cmd/clikgate-signing-service/release.json: the Go release, the image digest and each archive's SHA-256,
// which Clikgate also serves from its own API) and refuses while any of it is still a placeholder. It never uploads
// anything.
package main

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"bytes"
	"compress/flate"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

const (
	name    = "clikgate-signing-service"
	command = "./cmd/clikgate-signing-service"
)

// targets are the systems a release has, as <os>-<arch>.
var targets = []string{"linux-amd64", "linux-arm64", "darwin-amd64", "darwin-arm64", "windows-amd64", "windows-arm64"}

// stamp is the time every file in an archive carries.
var stamp = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

// file is one file of an archive.
type file struct {
	name       string
	data       []byte
	executable bool
}

func main() {
	out := flag.String("out", filepath.Join("dist", "signing-service"), "where the release files go")
	only := flag.String("only", "", "one system, as <os>-<arch>")
	check := flag.String("verify", "", "check the archives in this folder against its SHA256SUMS, and build nothing")
	release := flag.String("release-check", "", "check the build in this folder against release.json, and build nothing")
	flag.Parse()
	if *release != "" {
		problems := releaseProblems(".", *release, runtime.Version())
		if len(problems) > 0 {
			fmt.Fprintln(os.Stderr, "not ready to release:\n- "+strings.Join(problems, "\n- "))
			os.Exit(1)
		}
		fmt.Println("ready to release: release.json, the deploy files and the build agree")
		return
	}
	if *check != "" {
		if err := verify(*check); err != nil {
			fmt.Fprintln(os.Stderr, err.Error())
			os.Exit(1)
		}
		fmt.Println("every archive matches SHA256SUMS")
		return
	}
	if err := build(*out, *only); err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
}

var versionLine = regexp.MustCompile(`(?m)^const Version = "([0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?)"$`)

// version reads the Signing Service's Version constant.
func version() (string, error) { return versionIn(filepath.Join("cmd", name)) }

// versionIn reads the Version constant of the program in dir.
func versionIn(dir string) (string, error) {
	data, err := os.ReadFile(filepath.Join(dir, "version.go"))
	if err != nil {
		return "", errors.New("run servicebuild from server/go")
	}
	m := versionLine.FindSubmatch(data)
	if m == nil {
		return "", errors.New("cmd/clikgate-signing-service/version.go has no semantic Version constant")
	}
	return string(m[1]), nil
}

func build(out, only string) error {
	v, err := version()
	if err != nil {
		return err
	}
	chosen := targets
	if only != "" {
		chosen = nil
		for _, t := range targets {
			if t == only {
				chosen = []string{t}
			}
		}
		if chosen == nil {
			return fmt.Errorf("no system %s (have: %s)", only, strings.Join(targets, " "))
		}
	}
	extras := []file{}
	for _, extra := range [][2]string{{"LICENSE", "LICENSE"}, {"README.md", filepath.Join("cmd", name, "README.md")}, {"clikgate-signing.yaml", filepath.Join("cmd", name, "clikgate-signing.yaml")}} {
		data, err := os.ReadFile(extra[1])
		if err != nil {
			return fmt.Errorf("cannot read %s", extra[1])
		}
		extras = append(extras, file{name: extra[0], data: data})
	}
	// The set-up files (systemd unit, launchd plist, install scripts, container and Kubernetes files), as deploy/...,
	// in name order so the archives stay the same bytes
	deploy, err := os.ReadDir(filepath.Join("cmd", name, "deploy"))
	if err != nil {
		return errors.New("cannot read cmd/clikgate-signing-service/deploy")
	}
	for _, entry := range deploy {
		if !entry.Type().IsRegular() {
			continue
		}
		data, err := os.ReadFile(filepath.Join("cmd", name, "deploy", entry.Name()))
		if err != nil {
			return fmt.Errorf("cannot read deploy/%s", entry.Name())
		}
		extras = append(extras, file{name: "deploy/" + entry.Name(), data: data, executable: strings.HasSuffix(entry.Name(), ".sh")})
	}
	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	scratch, err := os.MkdirTemp("", "servicebuild")
	if err != nil {
		return err
	}
	defer os.RemoveAll(scratch)
	for _, target := range chosen {
		goos, goarch, _ := strings.Cut(target, "-")
		program := name
		if goos == "windows" {
			program += ".exe"
		}
		binary := filepath.Join(scratch, target, program)
		cmd := exec.Command("go", "build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w -buildid=", "-o", binary, command)
		cmd.Env = buildEnv(os.Environ(), goos, goarch)
		cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
		fmt.Fprintf(os.Stderr, "== %s %s (%s)\n", name, v, target)
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("go build for %s failed", target)
		}
		data, err := os.ReadFile(binary)
		if err != nil {
			return err
		}
		files := append([]file{{name: program, data: data, executable: true}}, extras...)
		prefix := fmt.Sprintf("%s-%s-%s", name, v, target)
		var archive bytes.Buffer
		archiveName := prefix + ".tar.gz"
		if goos == "windows" {
			archiveName = prefix + ".zip"
			err = writeZip(&archive, prefix, files)
		} else {
			err = writeTarGz(&archive, prefix, files)
		}
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(out, archiveName), archive.Bytes(), 0o644); err != nil {
			return err
		}
		if goos == "linux" {
			// The container image is made from these very programs (deploy/Dockerfile)
			dir := filepath.Join(out, "image", target)
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(filepath.Join(dir, name), data, 0o755); err != nil {
				return err
			}
		}
	}
	if err := writeSums(out, v); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "== done: %s (built with %s)\n", out, runtime.Version())
	return nil
}

// writeTarGz writes the files under prefix/ as a gzip-compressed tar with fixed times and owners.
func writeTarGz(w io.Writer, prefix string, files []file) error {
	zw, err := gzip.NewWriterLevel(w, gzip.BestCompression)
	if err != nil {
		return err
	}
	tw := tar.NewWriter(zw)
	if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: prefix + "/", Mode: 0o755, ModTime: stamp, Format: tar.FormatPAX}); err != nil {
		return err
	}
	for _, f := range files {
		mode := int64(0o644)
		if f.executable {
			mode = 0o755
		}
		if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: prefix + "/" + f.name, Mode: mode, Size: int64(len(f.data)), ModTime: stamp, Format: tar.FormatPAX}); err != nil {
			return err
		}
		if _, err := tw.Write(f.data); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return zw.Close()
}

// writeZip writes the files under prefix/ as a zip with fixed times.
func writeZip(w io.Writer, prefix string, files []file) error {
	zw := zip.NewWriter(w)
	zw.RegisterCompressor(zip.Deflate, func(out io.Writer) (io.WriteCloser, error) {
		return flate.NewWriter(out, flate.BestCompression)
	})
	dir := &zip.FileHeader{Name: prefix + "/", Modified: stamp}
	dir.SetMode(os.ModeDir | 0o755)
	if _, err := zw.CreateHeader(dir); err != nil {
		return err
	}
	for _, f := range files {
		header := &zip.FileHeader{Name: prefix + "/" + f.name, Method: zip.Deflate, Modified: stamp}
		if f.executable {
			header.SetMode(0o755)
		} else {
			header.SetMode(0o644)
		}
		entry, err := zw.CreateHeader(header)
		if err != nil {
			return err
		}
		if _, err := entry.Write(f.data); err != nil {
			return err
		}
	}
	return zw.Close()
}

// archiveName is the archive of one system, as <os>-<arch>.
func archiveName(v, target string) string {
	if strings.HasPrefix(target, "windows-") {
		return fmt.Sprintf("%s-%s-%s.zip", name, v, target)
	}
	return fmt.Sprintf("%s-%s-%s.tar.gz", name, v, target)
}

func isArchive(fileName, v string) bool {
	return strings.HasPrefix(fileName, name+"-"+v+"-") && (strings.HasSuffix(fileName, ".tar.gz") || strings.HasSuffix(fileName, ".zip"))
}

func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// writeSums writes SHA256SUMS (sha256sum's format) for every archive of this version in dir, in name order.
func writeSums(dir, v string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	names := []string{}
	for _, e := range entries {
		if e.Type().IsRegular() && isArchive(e.Name(), v) {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	var b strings.Builder
	for _, n := range names {
		sum, err := sha256File(filepath.Join(dir, n))
		if err != nil {
			return err
		}
		fmt.Fprintf(&b, "%s  %s\n", sum, n)
	}
	return os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte(b.String()), 0o644)
}

var sumLine = regexp.MustCompile(`^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$`)

// verify checks every file SHA256SUMS lists, and that it lists every archive in dir.
func verify(dir string) error {
	f, err := os.Open(filepath.Join(dir, "SHA256SUMS"))
	if err != nil {
		return errors.New("no SHA256SUMS in " + dir)
	}
	defer f.Close()
	listed := map[string]bool{}
	scanner := bufio.NewScanner(f)
	problems := []string{}
	for scanner.Scan() {
		m := sumLine.FindStringSubmatch(scanner.Text())
		if m == nil {
			problems = append(problems, "SHA256SUMS has a line that isn't <sha256>  <file name>")
			continue
		}
		listed[m[2]] = true
		got, err := sha256File(filepath.Join(dir, m[2]))
		switch {
		case err != nil:
			problems = append(problems, m[2]+" is listed but missing")
		case got != m[1]:
			problems = append(problems, m[2]+" doesn't match its SHA-256")
		}
	}
	if len(listed) == 0 {
		problems = append(problems, "SHA256SUMS lists nothing")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		n := e.Name()
		if e.Type().IsRegular() && strings.HasPrefix(n, name+"-") && (strings.HasSuffix(n, ".tar.gz") || strings.HasSuffix(n, ".zip")) && !listed[n] {
			problems = append(problems, n+" isn't listed in SHA256SUMS")
		}
	}
	if len(problems) > 0 {
		return errors.New(strings.Join(problems, "\n"))
	}
	return nil
}

// kept are the variables a build keeps from the caller's environment: where things are (PATH, HOME, caches, temp)
// and how modules are fetched. Every other GO* variable (GOAMD64, GOARM64, GOEXPERIMENT, GOFLAGS, ...), cgo and
// compiler settings are left out, so they can't change the bytes.
var kept = map[string]bool{
	"PATH": true, "HOME": true, "USERPROFILE": true, "TMPDIR": true, "TEMP": true, "TMP": true, "SYSTEMROOT": true,
	"LOCALAPPDATA": true, "APPDATA": true, "XDG_CACHE_HOME": true, "GOCACHE": true, "GOMODCACHE": true, "GOPATH": true,
	"GOROOT": true, "GOPROXY": true, "GONOSUMDB": true, "GOPRIVATE": true, "GONOPROXY": true, "GOSUMDB": true,
	"HTTPS_PROXY": true, "HTTP_PROXY": true, "NO_PROXY": true, "https_proxy": true, "http_proxy": true, "no_proxy": true,
}

// buildEnv is the environment of one go build: the kept variables, and fixed values for the rest.
func buildEnv(environ []string, goos, goarch string) []string {
	env := []string{}
	for _, entry := range environ {
		key, _, _ := strings.Cut(entry, "=")
		if kept[key] {
			env = append(env, entry)
		}
	}
	return append(env, "CGO_ENABLED=0", "GOOS="+goos, "GOARCH="+goarch, "GOFLAGS=", "GOTOOLCHAIN=local",
		"GOAMD64=v1", "GOARM64=v8.0", "GOEXPERIMENT=")
}

// placeholder stands for the image digest in the deploy files and the README until a release fills it in.
const placeholder = "RELEASE_IMAGE_DIGEST"

// releaseFile is cmd/clikgate-signing-service/release.json: what a release publishes, filled in on the machine that
// makes the release (see the README, "Releasing").
type releaseFile struct {
	Version     string            `json:"version"`
	Go          string            `json:"go"`
	ImageDigest string            `json:"image_digest"`
	Files       map[string]string `json:"files"`
}

var (
	digestShape = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
	sumShape    = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// imageFiles are the files that name the published image, relative to cmd/clikgate-signing-service.
var imageFiles = []string{"README.md", "deploy/kubernetes.yaml", "deploy/render.yaml", "deploy/digitalocean-app.yaml"}

// releaseProblems says what keeps the build in built (a -out folder; "" for none) from being released, read from
// root (server/go) with goVersion the Go release doing the build. None: ready.
func releaseProblems(root, built, goVersion string) []string {
	problems := []string{}
	dir := filepath.Join(root, "cmd", name)
	data, err := os.ReadFile(filepath.Join(dir, "release.json"))
	if err != nil {
		return []string{"no cmd/clikgate-signing-service/release.json"}
	}
	var r releaseFile
	if err := json.Unmarshal(data, &r); err != nil {
		return []string{"release.json isn't valid JSON"}
	}
	v, err := versionIn(dir)
	if err != nil {
		return []string{err.Error()}
	}
	if r.Version != v {
		problems = append(problems, "release.json is for "+r.Version+", version.go says "+v)
	}
	if r.Go == "" || r.Go != goVersion {
		problems = append(problems, "release.json names Go release "+quoteOrEmpty(r.Go)+", this build uses "+goVersion)
	}
	if !digestShape.MatchString(r.ImageDigest) {
		problems = append(problems, "release.json has no image digest (sha256:<64 hex>) yet")
	}
	for _, target := range targets {
		archive := archiveName(v, target)
		if !sumShape.MatchString(r.Files[archive]) {
			problems = append(problems, "release.json has no SHA-256 for "+archive)
		}
	}
	if len(r.Files) != len(targets) {
		problems = append(problems, fmt.Sprintf("release.json lists %d files, a release has %d", len(r.Files), len(targets)))
	}
	for _, f := range imageFiles {
		text, err := os.ReadFile(filepath.Join(dir, f))
		if err != nil {
			problems = append(problems, "cannot read "+f)
			continue
		}
		if bytes.Contains(text, []byte(placeholder)) {
			problems = append(problems, f+" still says "+placeholder)
		}
		if digestShape.MatchString(r.ImageDigest) && !bytes.Contains(text, []byte(":"+v+"@"+r.ImageDigest)) && !bytes.Contains(text, []byte(strings.TrimPrefix(r.ImageDigest, "sha256:"))) {
			problems = append(problems, f+" doesn't name the image "+v+"@"+r.ImageDigest)
		}
	}
	if built != "" {
		if err := verify(built); err != nil {
			problems = append(problems, "the build doesn't match its SHA256SUMS: "+err.Error())
		}
		for archive, want := range r.Files {
			got, err := sha256File(filepath.Join(built, archive))
			if err == nil && got != want {
				problems = append(problems, archive+" in the build isn't the SHA-256 in release.json")
			} else if err != nil {
				problems = append(problems, archive+" is missing from the build")
			}
		}
	}
	return problems
}

func quoteOrEmpty(s string) string {
	if s == "" {
		return "(none)"
	}
	return s
}
