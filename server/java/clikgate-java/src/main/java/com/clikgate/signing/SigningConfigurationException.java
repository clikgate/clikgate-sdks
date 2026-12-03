package com.clikgate.signing;

import com.clikgate.exception.ConfigurationException;

/**
 * A signing set-up that can't work, thrown when the client (or the signer) is made, never later. {@link #getCode()} is
 * one of {@code signing_key_invalid}, {@code signing_key_wrong_slot}, {@code signing_key_not_listed},
 * {@code signing_rules_invalid}, {@code signing_approval_not_set_up}, {@code signing_request_key_invalid},
 * {@code signing_allowed_ips_invalid}, {@code signing_vault_unavailable}, {@code signing_unavailable},
 * {@code signing_no_keys}. The message never holds a key.
 */
public final class SigningConfigurationException extends ConfigurationException {
  private static final long serialVersionUID = 1L;

  public SigningConfigurationException(String code, String message) {
    super(SigningRules.redact(message), code);
  }
}
