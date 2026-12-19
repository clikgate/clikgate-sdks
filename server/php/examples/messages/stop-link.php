<?php

declare(strict_types=1);

// The address where a person can stop these emails. Signed, so nobody can stop them for someone else

/** Whoever can guess it can stop the emails of any customer. */
function linkSecret(): string
{
    $secret = (string) getenv('LINK_SECRET');
    if (strlen($secret) < 32) {
        throw new RuntimeException('Set LINK_SECRET to a random text of at least 32 characters.');
    }

    return $secret;
}

function seal(string $customerId): string
{
    return hash_hmac('sha256', $customerId, linkSecret());
}

function stopLink(string $customerId): string
{
    return (getenv('SITE') ?: 'https://shop.example') . '/stop.php?' . http_build_query(['u' => $customerId, 's' => seal($customerId)]);
}
