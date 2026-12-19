<?php

declare(strict_types=1);

// Your own storage (a database in real life). Clikgate knows the IDs only.

/** @return array{firstName: string, email: string, phone: string}|null */
function customer(string $id): ?array
{
    $customers = ['user_8841' => ['firstName' => 'Ada', 'email' => 'ada@shop.example', 'phone' => '+2348030000000']];

    return $customers[$id] ?? null;
}
