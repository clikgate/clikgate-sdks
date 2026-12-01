<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * A problem with how signing is set up. Thrown when the signer is made, never later (except by `revoke()`). The
 * message never holds a key: whatever was put into which setting, it goes through {@see RulesFile::redact()}. Codes: `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`,
 * `signing_rules_invalid`, `signing_approval_not_set_up`, `signing_request_key_invalid`,
 * `signing_allowed_ips_invalid`, `signing_vault_unavailable`, `signing_unavailable`, `signing_no_keys`.
 */
final class SigningConfigurationException extends \RuntimeException
{
    public function __construct(public readonly string $errorCode, string $message, ?\Throwable $previous = null)
    {
        parent::__construct(RulesFile::redact($message), 0, $previous);
    }
}
