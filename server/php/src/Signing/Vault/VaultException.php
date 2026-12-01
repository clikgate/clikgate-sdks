<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

/** A key vault answered something that can't be used. The message says what, never a credential. */
final class VaultException extends \RuntimeException {}
