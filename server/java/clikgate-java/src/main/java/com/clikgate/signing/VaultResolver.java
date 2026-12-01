package com.clikgate.signing;

/** Turns a key vault reference ({@code gcp-kms://…}, {@code aws-kms://…}, {@code azure-kv://…}) into a key that signs inside the vault. */
@FunctionalInterface
public interface VaultResolver {
  SigningKey resolve(String reference, SigningKeyRole role) throws Exception;
}
