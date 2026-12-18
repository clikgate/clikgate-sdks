// Package vault signs with keys that stay inside a key vault: Google Cloud KMS, AWS KMS, and Azure Key Vault or
// Managed HSM (signing SPEC 16, "Key vaults").
//
// A key vault reference (gcp-kms://…, aws-kms://…, azure-kv://…) stands where a secret key would. The key never
// leaves the vault: for each signature this package sends the vault what it must sign (the signing input for
// Ed25519, its SHA-256 for P-256) and reads the vault's answer back. Every adapter:
//
//   - reads the key's public half from the vault once, when the key is loaded;
//   - takes ECDSA answers out of strict DER where the vault uses it, and writes the smaller S;
//   - leaves the check of every signature against the public half to sigcore.SignDocument, which runs it before
//     any signature is used;
//   - calls the vault over https only (plain http only for a local address the application chose itself, for
//     tests), with one deadline for the whole call and a limit on how much of an answer is read;
//   - sends sign-in tokens in headers or bodies, never in an address.
//
// Each vault is called through its REST API with the standard library only: no cloud client libraries. Signing in
// uses what the process runs as (a service account file or the metadata server for Google; the environment, a web
// identity token, the container credentials address or the instance metadata service for AWS; a managed identity,
// a workload identity token or a client secret for Azure), or a token the application passes itself.
//
// Whether a vault key is one of the settings file's public_keys is the engine's check: it reads the loaded key's
// PublicKey().
//
// Port of signing/src/vault/{index,shared,gcp,aws,azure}.ts (the Python port, clikgate/signing/_core/vault, is a
// second view). Reading references, SubjectPublicKeyInfo and DER lives in sigcore.
//
// The package is internal: only the signing packages of this module can import it.
package vault
