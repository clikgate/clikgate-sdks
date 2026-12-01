<?php

declare(strict_types=1);

namespace Clikgate\Http;

/** @internal An answer was larger than the bound of its call; it was not read past the bound. */
final class ResponseTooLargeException extends \RuntimeException
{
    public function __construct(public readonly int $status = 0)
    {
        parent::__construct('The answer is larger than this call accepts');
    }
}
