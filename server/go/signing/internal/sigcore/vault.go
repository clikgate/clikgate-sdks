package sigcore

// Port of the parts of signing/src/vault/ that need no network (SPEC 16):
//
//   - vault/reference.ts: reading a key vault reference (gcp-kms://…, aws-kms://…, azure-kv://…);
//   - vault/spki.ts: a public key as key vaults return it (SubjectPublicKeyInfo, in DER or PEM) to raw key bytes;
//   - vault/shared.ts: VaultError, and vaultKey, which turns a vault's signing call into a SigningKey (the vault's
//     ECDSA answer is read as strict DER with ECDSADERToRaw and written with the smaller S).
//
// The adapters that call each vault's REST API are not here.

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// The names of the three vaults, as references start and as VaultReference.Vault holds them.
const (
	VaultGCP   = "gcp-kms"
	VaultAWS   = "aws-kms"
	VaultAzure = "azure-kv"
)

// VaultReference is a key vault reference, read (SPEC 16). Which fields are set depends on Vault:
//
//	gcp-kms   Name ("projects/…/cryptoKeyVersions/N")
//	aws-kms   Region, KeyID (a key ID, a key ARN, "alias/…" or an alias ARN), Partition
//	azure-kv  VaultURL ("https://<host>"), Name, Version, ManagedHSM
type VaultReference struct {
	Vault      string
	Name       string
	Region     string
	KeyID      string
	Partition  string
	VaultURL   string
	Version    string
	ManagedHSM bool
}

// The shapes of SPEC 16. Go's regexp picks the same submatches as the reference's (leftmost first, as a
// backtracking engine would), and its $ matches only at the very end of the text.
const vaultPart = `[A-Za-z0-9_-]+`

var (
	vaultAny        = regexp.MustCompile(`^(gcp-kms|aws-kms|azure-kv)://`)
	vaultGCP        = regexp.MustCompile(`^gcp-kms://(projects/` + vaultPart + `/locations/` + vaultPart + `/keyRings/` + vaultPart + `/cryptoKeys/` + vaultPart + `)(?:/cryptoKeyVersions/([1-9][0-9]*))?$`)
	vaultAWSARN     = regexp.MustCompile(`^aws-kms://(arn:(aws|aws-cn|aws-us-gov):kms:([a-z0-9-]+):[0-9]{12}:(?:key|alias)/[A-Za-z0-9/_-]+)$`)
	vaultAWSShort   = regexp.MustCompile(`^aws-kms://([a-z]{2}(?:-[a-z]+)+-[0-9])/((?:alias/)?[A-Za-z0-9/_-]+)$`)
	vaultAzureFull  = regexp.MustCompile(`^azure-kv://([a-z0-9-]+(?:\.[a-z0-9-]+)+)/keys/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})$`)
	vaultAzureShort = regexp.MustCompile(`^azure-kv://([a-z0-9-]{3,24})/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})$`)
	vaultAzureHosts = []string{".vault.azure.net", ".managedhsm.azure.net", ".vault.azure.cn", ".vault.usgovcloudapi.net", ".vault.microsoftazure.de"}
)

// IsVaultReference reports whether a text starts like a key vault reference (it may still not read as one).
//
//	IsVaultReference("gcp-kms://projects/p/…") // true
func IsVaultReference(text string) bool {
	return vaultAny.MatchString(text)
}

// ReadVaultReference reads a key vault reference (SPEC 16). The second result is false when the text isn't one of:
//
//	gcp-kms://projects/P/locations/L/keyRings/R/cryptoKeys/K[/cryptoKeyVersions/N]   (version 1 when left out)
//	aws-kms://<key or alias ARN>, aws-kms://REGION/KEY-ID, aws-kms://REGION/alias/NAME
//	azure-kv://VAULT.vault.azure.net/keys/NAME/VERSION, azure-kv://VAULT/NAME/VERSION
//
// For example:
//
//	ref, ok := ReadVaultReference("aws-kms://eu-west-1/alias/clikgate-live")
//	// ref.Vault == "aws-kms", ref.Region == "eu-west-1", ref.KeyID == "alias/clikgate-live", ref.Partition == "aws"
func ReadVaultReference(text string) (VaultReference, bool) {
	if gcp := vaultGCP.FindStringSubmatch(text); gcp != nil {
		version := gcp[2]
		if version == "" {
			version = "1"
		}
		return VaultReference{Vault: VaultGCP, Name: gcp[1] + "/cryptoKeyVersions/" + version}, true
	}
	if arn := vaultAWSARN.FindStringSubmatch(text); arn != nil {
		return VaultReference{Vault: VaultAWS, Region: arn[3], KeyID: arn[1], Partition: arn[2]}, true
	}
	if short := vaultAWSShort.FindStringSubmatch(text); short != nil {
		region := short[1]
		partition := "aws"
		if strings.HasPrefix(region, "cn-") {
			partition = "aws-cn"
		} else if strings.HasPrefix(region, "us-gov-") {
			partition = "aws-us-gov"
		}
		return VaultReference{Vault: VaultAWS, Region: region, KeyID: short[2], Partition: partition}, true
	}
	if full := vaultAzureFull.FindStringSubmatch(text); full != nil {
		host := full[1]
		known := false
		for _, suffix := range vaultAzureHosts {
			if strings.HasSuffix(host, suffix) {
				known = true
			}
		}
		if !known {
			return VaultReference{}, false
		}
		return VaultReference{Vault: VaultAzure, VaultURL: "https://" + host, Name: full[2], Version: full[3], ManagedHSM: strings.Contains(host, ".managedhsm.")}, true
	}
	if brief := vaultAzureShort.FindStringSubmatch(text); brief != nil {
		return VaultReference{Vault: VaultAzure, VaultURL: "https://" + brief[1] + ".vault.azure.net", Name: brief[2], Version: brief[3]}, true
	}
	return VaultReference{}, false
}

// RawPublicKey is a public key's algorithm and raw bytes (SPEC 2.1): what a vault's public key becomes.
type RawPublicKey struct {
	Algorithm KeyAlgorithm
	Bytes     []byte
}

var errNotSigningKey = errors.New("the key vault key is not an Ed25519 or P-256 signing key")

// ReadSPKI reads an Ed25519 or P-256 public key from a SubjectPublicKeyInfo in DER, as key vaults return it. It
// fails for any other key, and for DER that isn't strict.
//
//	raw, err := ReadSPKI(der) // raw.Algorithm == P256, len(raw.Bytes) == 64
func ReadSPKI(der []byte) (RawPublicKey, error) {
	parsed, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return RawPublicKey{}, errNotSigningKey
	}
	switch key := parsed.(type) {
	case ed25519.PublicKey:
		return RawPublicKey{Algorithm: Ed25519, Bytes: append([]byte(nil), key...)}, nil
	case *ecdsa.PublicKey:
		exchange, err := key.ECDH()
		if err != nil || key.Params().Name != "P-256" {
			return RawPublicKey{}, errNotSigningKey
		}
		// The uncompressed point is 0x04, X, Y (32 bytes each): the key bytes leave out the 0x04
		point := exchange.Bytes()
		if len(point) != 65 {
			return RawPublicKey{}, errNotSigningKey
		}
		return RawPublicKey{Algorithm: P256, Bytes: append([]byte(nil), point[1:]...)}, nil
	}
	return RawPublicKey{}, errNotSigningKey
}

// ReadSPKIPEM reads an Ed25519 or P-256 public key from PEM text ("-----BEGIN PUBLIC KEY-----"), as some key
// vaults return it.
//
//	raw, err := ReadSPKIPEM(answer.PEM)
func ReadSPKIPEM(text string) (RawPublicKey, error) {
	block, _ := pem.Decode([]byte(text))
	if block == nil || block.Type != "PUBLIC KEY" {
		return RawPublicKey{}, errNotSigningKey
	}
	return ReadSPKI(block.Bytes)
}

// VaultError is a key vault that answered something that can't be used. The message says what, never a
// credential.
//
//	var verr *VaultError
//	if errors.As(err, &verr) { … }
type VaultError struct {
	Message string
}

// Error gives the message.
//
//	err.Error() // "gcp-kms returned a signature that can't be read"
func (e *VaultError) Error() string {
	return e.Message
}

// VaultAnswer is what a vault answered to a signing call: the signature bytes as they came, and whether they are
// ECDSA in DER (Google and AWS) rather than R ‖ S (Azure, and every Ed25519 answer).
type VaultAnswer struct {
	Signature []byte
	DER       bool
}

// VaultSignFunc asks a vault to sign. message is what the vault must sign: the signing input for Ed25519, its
// SHA-256 for P-256.
type VaultSignFunc func(ctx context.Context, message []byte) (VaultAnswer, error)

// vaultKey is the SigningKey for a key that stays in a vault.
type vaultKey struct {
	publicKey PublicKey
	source    string
	signRaw   VaultSignFunc
}

// NewVaultSigningKey makes the SigningKey for a vault key: source names the vault ("gcp-kms", "aws-kms",
// "azure-kv"), publicBytes is the key's public half as read from the vault, and signRaw makes the call. ECDSA
// answers are taken out of DER where the vault uses it and written with the smaller S. (SignDocument then checks
// every signature with the public key before it is used.)
//
//	key, err := NewVaultSigningKey("gcp-kms", KeyRoleLive, P256, raw.Bytes, callGoogle)
func NewVaultSigningKey(source string, role KeyRole, algorithm KeyAlgorithm, publicBytes []byte, signRaw VaultSignFunc) (SigningKey, error) {
	public, err := MakePublicKey(role, algorithm, publicBytes)
	if err != nil {
		return nil, err
	}
	return &vaultKey{publicKey: public, source: source, signRaw: signRaw}, nil
}

func (k *vaultKey) PublicKey() PublicKey { return k.publicKey }

func (k *vaultKey) Source() string { return k.source }

func (k *vaultKey) Sign(ctx context.Context, input []byte) ([]byte, error) {
	message := input
	if k.publicKey.Algorithm != Ed25519 {
		message = SHA256(input)
	}
	answer, err := k.signRaw(ctx, message)
	if err != nil {
		return nil, err
	}
	if k.publicKey.Algorithm == Ed25519 {
		return answer.Signature, nil
	}
	raw := answer.Signature
	if answer.DER {
		raw = ECDSADERToRaw(answer.Signature)
	}
	if len(raw) != 64 {
		return nil, &VaultError{Message: k.source + " returned a signature that can't be read"}
	}
	return LowS(raw)
}

// String shows the vault and the key ID only.
func (k *vaultKey) String() string {
	return fmt.Sprintf("SigningKey(%s, %s)", k.source, k.publicKey.KeyID)
}

// GoString is what %#v shows: the same as String.
func (k *vaultKey) GoString() string { return k.String() }

// Format makes every fmt verb show String.
func (k *vaultKey) Format(state fmt.State, _ rune) {
	_, _ = io.WriteString(state, k.String())
}
