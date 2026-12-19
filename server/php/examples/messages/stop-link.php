<?php

declare(strict_types=1);

// The address where a person can stop these emails. Signed, so nobody can stop them for someone else

function seal(string $customerId): string
{
    return hash_hmac('sha256', $customerId, (string) getenv('LINK_SECRET'));
}

function stopLink(string $customerId): string
{
    return (getenv('SITE') ?: 'https://shop.example') . '/stop.php?' . http_build_query(['u' => $customerId, 's' => seal($customerId)]);
}
