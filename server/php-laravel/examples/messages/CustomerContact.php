<?php

declare(strict_types=1);

namespace App\Clikgate;

use App\Models\User;
use Clikgate\Messages\ContactRequest;

/** config/clikgate.php: messages.contact. Where the message goes; it never leaves this server for Clikgate. */
final class CustomerContact
{
    /** Null: the customer has none, and the message is skipped. */
    public function __invoke(ContactRequest $request): ?string
    {
        $user = User::find($request->customerId);

        return 'email' === $request->channel ? $user?->email : $user?->phone;
    }
}
