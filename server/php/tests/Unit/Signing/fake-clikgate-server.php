<?php

declare(strict_types=1);

// The router of `php -S` for the stand-in Clikgate signing queue (MultiProcessTest).

require __DIR__ . '/../../../vendor/autoload.php';

\Clikgate\Tests\Unit\Signing\FakeClikgate::serve((string) getenv('FAKE_CLIKGATE_STATE'));
