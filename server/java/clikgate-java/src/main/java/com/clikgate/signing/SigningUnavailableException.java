package com.clikgate.signing;

/**
 * The signer couldn't make a signature (its key vault is down, or refused). Not an answer to the request: nothing is
 * sent back, and Clikgate offers the request again.
 */
public final class SigningUnavailableException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  public SigningUnavailableException(String message) {
    super(SigningRules.redact(message));
  }
}
