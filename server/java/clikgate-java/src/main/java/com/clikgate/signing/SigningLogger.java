package com.clikgate.signing;

/**
 * Where the signer logs. Every line carries a stable code ({@code signing_on}, {@code signing_automatic_mode},
 * {@code signing_key_revoked}, {@code signing_failed}, …). No line ever holds a key, the request key, a credential or
 * message text.
 */
public interface SigningLogger {
  void info(String code, String message);

  void warn(String code, String message);

  void error(String code, String message);

  default void debug(String code, String message) {}

  /** A logger that drops everything. */
  SigningLogger NONE =
      new SigningLogger() {
        @Override
        public void info(String code, String message) {}

        @Override
        public void warn(String code, String message) {}

        @Override
        public void error(String code, String message) {}
      };
}
