<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One problem `websiteMessages->checks()` found. */
final class WebsiteMessageProblem extends Model
{
    /** Where the problem is, e.g. `content.en.headline`. */
    public readonly ?string $path;
    public readonly string $code;
    public readonly ?string $message;
    /** `error` (blocks publishing) or `warning`. */
    public readonly string $severity;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->path = self::str($data, 'path');
        $this->code = self::string($data, 'code');
        $this->message = self::str($data, 'message');
        $this->severity = self::string($data, 'severity');
    }
}
