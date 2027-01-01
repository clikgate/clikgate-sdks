<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The creator's contact details in a reward event, sent only when no user of your app is linked, so your server can match the creator itself. */
final class CreatorContact extends Model
{
    public readonly ?string $id;
    public readonly ?string $code;
    public readonly ?string $displayName;
    public readonly ?string $email;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::str($data, 'id');
        $this->code = self::str($data, 'code');
        $this->displayName = self::str($data, 'display_name');
        $this->email = self::str($data, 'email');
    }
}
