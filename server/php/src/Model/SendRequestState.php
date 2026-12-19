<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The answer of `messages->start()` and `messages->result()`. */
final class SendRequestState extends Model
{
    public readonly string $id;
    public readonly string $status;
    /** With `start()`: the attempt that has the message. Give it to `result()`. */
    public readonly ?string $attemptId;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->status = self::string($data, 'status');
        $this->attemptId = self::str($data, 'attempt_id');
    }
}
