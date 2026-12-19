<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The opt-outs of one customer: true where the person opted out. */
final class MessageOptOutStatus extends Model
{
    public readonly bool $email;
    public readonly bool $sms;
    public readonly bool $push;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->email = self::bool($data, 'email') ?? false;
        $this->sms = self::bool($data, 'sms') ?? false;
        $this->push = self::bool($data, 'push') ?? false;
    }
}
