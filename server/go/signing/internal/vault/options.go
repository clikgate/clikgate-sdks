package vault

// Port of the options of signing/src/vault/index.ts (VaultOptions) and the seams of vault/shared.ts (VaultSeams):
// how the adapters are given the network, the environment, the clock and file reading, so tests can stand in for
// each of them.

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

// Doer sends one HTTP request and returns its answer. *http.Client is a Doer, so an application can pass its own
// client (with its own proxy or transport); tests pass a function (DoerFunc) or an httptest server's client.
//
//	opts := Options{HTTP: &http.Client{}}
type Doer interface {
	Do(request *http.Request) (*http.Response, error)
}

// DoerFunc lets a plain function act as a Doer.
//
//	fake := DoerFunc(func(r *http.Request) (*http.Response, error) { … })
type DoerFunc func(request *http.Request) (*http.Response, error)

// Do calls the function.
//
//	response, err := fake.Do(request)
func (f DoerFunc) Do(request *http.Request) (*http.Response, error) {
	return f(request)
}

// Options are what the adapters need from the world around them. Every field may be left empty: the defaults are
// the real network, the process's environment, the system clock and the file system.
//
//	resolver := NewResolver(Options{})                          // everything real
//	resolver := NewResolver(Options{HTTP: fake, Now: fixedTime}) // in a test
type Options struct {
	// HTTP sends the requests. Empty: an http.Client that does not follow redirects (the reference doesn't).
	HTTP Doer
	// LookupEnv reads an environment variable; the second result is false when it is not set at all (which is
	// not the same as set to ""). Empty: os.LookupEnv.
	LookupEnv func(name string) (string, bool)
	// Now gives the current time. Empty: time.Now.
	Now func() time.Time
	// ReadFile reads a file named by the environment (a credentials or token file). Empty: os.ReadFile.
	ReadFile func(path string) ([]byte, error)

	// GCPAccessToken is your own Google access token, instead of the service account file or the metadata server.
	GCPAccessToken func(ctx context.Context) (string, error)
	// AWSCredentials are your own AWS credentials, instead of the environment, the web identity, the container or
	// the instance.
	AWSCredentials func(ctx context.Context) (AWSCredentials, error)
	// AzureAccessToken is your own Azure access token for Key Vault, instead of the managed identity or the
	// environment.
	AzureAccessToken func(ctx context.Context) (string, error)
}

// seams is Options with every default filled in.
type seams struct {
	http     Doer
	env      func(name string) (string, bool)
	now      func() time.Time
	readFile func(path string) ([]byte, error)
}

func newSeams(opts Options) *seams {
	s := &seams{http: opts.HTTP, env: opts.LookupEnv, now: opts.Now, readFile: opts.ReadFile}
	if s.http == nil {
		s.http = &http.Client{
			// A redirect is an answer, as it is to the reference's client: a sign-in header never follows it
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	if s.env == nil {
		s.env = os.LookupEnv
	}
	if s.now == nil {
		s.now = time.Now
	}
	if s.readFile == nil {
		s.readFile = os.ReadFile
	}
	return s
}

// nowMillis is the time in milliseconds since 1970, as the reference counts it.
func (s *seams) nowMillis() int64 {
	return s.now().UnixMilli()
}

// readText reads a file the environment names. The error never says which file (a path can be private) or what
// it holds; what is the file's description, for the message.
func (s *seams) readText(path string, what string) (string, error) {
	data, err := s.readFile(path)
	if err != nil {
		return "", vaultError(what + " can't be read")
	}
	return string(data), nil
}

// AWSCredentials are what AWS signs requests with. The secret access key and the session token are never shown:
// String, GoString, Format and MarshalJSON show the access key ID only.
//
//	creds := AWSCredentials{AccessKeyID: id, SecretAccessKey: secret}
//	fmt.Println(creds) // AWSCredentials(AKID…)
type AWSCredentials struct {
	AccessKeyID     string
	SecretAccessKey string
	// SessionToken is set for temporary credentials (a role, a container, an instance); "" when there is none.
	SessionToken string
}

// String shows the access key ID only.
//
//	creds.String() // "AWSCredentials(AKIDEXAMPLE)"
func (c AWSCredentials) String() string {
	return "AWSCredentials(" + c.AccessKeyID + ")"
}

// GoString is what %#v shows: the same as String.
//
//	fmt.Sprintf("%#v", creds) // "AWSCredentials(AKIDEXAMPLE)"
func (c AWSCredentials) GoString() string { return c.String() }

// Format makes every fmt verb (%v, %+v, %#v, %s, …) show String.
//
//	fmt.Sprintf("%+v", creds) // "AWSCredentials(AKIDEXAMPLE)"
func (c AWSCredentials) Format(state fmt.State, _ rune) {
	_, _ = io.WriteString(state, c.String())
}

// MarshalJSON writes the access key ID only, so credentials put into JSON by mistake carry no secret.
//
//	data, _ := json.Marshal(creds) // {"access_key_id":"AKIDEXAMPLE"}
func (c AWSCredentials) MarshalJSON() ([]byte, error) {
	return []byte(`{"access_key_id":` + jsonString(c.AccessKeyID) + `}`), nil
}
