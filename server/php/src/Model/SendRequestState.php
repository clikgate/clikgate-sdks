<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The answer of `messages->start()` and `messages->result()`. */
final class SendRequestState extends Model
{
    public readonly string $id;
    public readonly string $status;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->status = self::string($data, 'status');
    }
}
