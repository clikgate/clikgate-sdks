package vault

// Port of vaultResolver in signing/src/vault/index.ts: turns gcp-kms://…, aws-kms://… and azure-kv://… references
// into keys that sign inside the vault, with one sign-in per vault (and per AWS region, per Azure resource) shared
// by every key of the resolver.

import (
	"context"
	"fmt"
	"io"
	"sync"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// Resolver loads vault keys. Make one with NewResolver and keep it: keys it loads share their sign-ins. It is safe
// for use by several goroutines.
type Resolver struct {
	seams *seams
	own   Options
	mu    sync.Mutex
	// tokens are the shared sign-ins for Google ("gcp") and Azure ("azure:<resource>")
	tokens map[string]func(ctx context.Context) (string, error)
	// aws are the shared AWS sign-ins, one per region ("aws:<region>")
	aws map[string]func(ctx context.Context) (AWSCredentials, error)
}

// NewResolver makes a Resolver. Options left empty are the real network, environment, clock and file system.
//
//	resolver := NewResolver(Options{})
//	key, err := resolver.Resolve(ctx, "gcp-kms://projects/p/locations/l/keyRings/r/cryptoKeys/k", sigcore.KeyRoleLive)
func NewResolver(opts Options) *Resolver {
	return &Resolver{
		seams:  newSeams(opts),
		own:    opts,
		tokens: map[string]func(ctx context.Context) (string, error){},
		aws:    map[string]func(ctx context.Context) (AWSCredentials, error){},
	}
}

// Load loads one vault key with a resolver of its own (so with a sign-in of its own). To load several keys, make
// one Resolver and call its Load.
//
//	ref, _ := sigcore.ReadVaultReference(text)
//	key, err := vault.Load(ctx, ref, sigcore.KeyRoleLive, vault.Options{})
func Load(ctx context.Context, reference sigcore.VaultReference, role sigcore.KeyRole, opts Options) (sigcore.SigningKey, error) {
	return NewResolver(opts).Load(ctx, reference, role)
}

// errBadReference is what a text that isn't a vault reference gets.
const errBadReference = "the key vault reference is not written correctly (gcp-kms://projects/…/cryptoKeys/…, aws-kms://<key ARN>, azure-kv://<vault>/keys/<name>/<version>)"

// Resolve reads a key vault reference and loads its key, for the given role. The key's public half is read from
// the vault now; the error is a *sigcore.VaultError that says what went wrong and never holds a credential.
//
//	key, err := resolver.Resolve(ctx, "aws-kms://eu-west-1/alias/clikgate-live", sigcore.KeyRoleLive)
//	if err != nil { … } // a configuration problem: the signer can't start with this key
//	fmt.Println(key.PublicKey().KeyID, key.Source()) // "…", "aws-kms"
func (r *Resolver) Resolve(ctx context.Context, text string, role sigcore.KeyRole) (sigcore.SigningKey, error) {
	reference, ok := sigcore.ReadVaultReference(text)
	if !ok {
		return nil, vaultError(errBadReference)
	}
	return r.Load(ctx, reference, role)
}

// Load loads the key of a reference already read with sigcore.ReadVaultReference.
//
//	ref, _ := sigcore.ReadVaultReference("azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef")
//	key, err := resolver.Load(ctx, ref, sigcore.KeyRoleBackup)
func (r *Resolver) Load(ctx context.Context, reference sigcore.VaultReference, role sigcore.KeyRole) (sigcore.SigningKey, error) {
	switch reference.Vault {
	case sigcore.VaultGCP:
		token := r.own.GCPAccessToken
		if token == nil {
			token = r.sharedToken("gcp", func() func(ctx context.Context) (string, error) { return gcpAccessToken(r.seams) })
		}
		return gcpKMSKey(ctx, reference.Name, role, r.seams, token)
	case sigcore.VaultAWS:
		credentials := r.own.AWSCredentials
		if credentials == nil {
			credentials = r.sharedAWS(reference.Region)
		}
		return awsKMSKey(ctx, reference, role, r.seams, credentials)
	case sigcore.VaultAzure:
		token := r.own.AzureAccessToken
		if token == nil {
			resource := azureResource(reference)
			token = r.sharedToken("azure:"+resource, func() func(ctx context.Context) (string, error) { return azureAccessToken(r.seams, resource) })
		}
		return azureKeyVaultKey(ctx, reference, role, r.seams, token)
	}
	return nil, vaultError(errBadReference)
}

// sharedToken gives the sign-in kept under name, making it the first time.
func (r *Resolver) sharedToken(name string, create func() func(ctx context.Context) (string, error)) func(ctx context.Context) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	found, ok := r.tokens[name]
	if !ok {
		found = create()
		r.tokens[name] = found
	}
	return found
}

// sharedAWS gives the AWS sign-in of a region, making it the first time.
func (r *Resolver) sharedAWS(region string) func(ctx context.Context) (AWSCredentials, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	found, ok := r.aws["aws:"+region]
	if !ok {
		found = awsCredentials(r.seams, region)
		r.aws["aws:"+region] = found
	}
	return found
}

// String shows no sign-in: a Resolver holds tokens and credentials.
//
//	fmt.Println(resolver) // "vault.Resolver"
func (r *Resolver) String() string { return "vault.Resolver" }

// GoString is what %#v shows: the same as String.
//
//	fmt.Sprintf("%#v", resolver) // "vault.Resolver"
func (r *Resolver) GoString() string { return r.String() }

// Format makes every fmt verb show String.
//
//	fmt.Sprintf("%+v", resolver) // "vault.Resolver"
func (r *Resolver) Format(state fmt.State, _ rune) {
	_, _ = io.WriteString(state, r.String())
}
