<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The signer couldn't make a signature (its key vault is down, or refused). Not an answer to the request: nothing
 * is sent back, and Clikgate offers the request again.
 */
final class SigningUnavailableException extends \RuntimeException {}
