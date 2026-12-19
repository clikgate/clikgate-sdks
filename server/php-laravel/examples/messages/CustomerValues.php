<?php

declare(strict_types=1);

namespace App\Clikgate;

use App\Models\User;
use Clikgate\Messages\ValuesRequest;
use Illuminate\Support\Facades\URL;

/** config/clikgate.php: messages.values. The values of the variables your team used, read and filled in on this server. */
final class CustomerValues
{
    /** @return array<string, mixed> */
    public function __invoke(ValuesRequest $request): array
    {
        return [
            'first_name' => User::find($request->customerId)?->first_name,
            // Signed, so nobody can stop the emails of someone else (the route is in examples/routes/web.php)
            'unsubscribe_url' => URL::signedRoute('messages.stop', ['user' => $request->customerId, 'channel' => $request->channel]),
        ];
    }
}
