<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One problem `flows->check()` found. */
final class FlowProblem extends Model
{
    public readonly string $code;
    /** `error` (blocks publishing) or `warning`. */
    public readonly string $severity;
    public readonly ?string $stepId;
    public readonly ?string $field;
    public readonly ?string $message;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->code = self::string($data, 'code');
        $this->severity = self::string($data, 'severity');
        $this->stepId = self::str($data, 'step_id');
        $this->field = self::str($data, 'field');
        $this->message = self::str($data, 'message');
    }
}
