<?php

declare(strict_types=1);

/** Your own storage (a database in real life). Clikgate knows the IDs only. */
final class Customers
{
    /** @var array<string, array{firstName: string, email: string, phone: string, deviceTokens: list<string>}> */
    public static array $all = ['user_8841' => ['firstName' => 'Ada', 'email' => 'ada@shop.example', 'phone' => '+2348030000000', 'deviceTokens' => ['a-device-token']]];
}

/** @return array{firstName: string, email: string, phone: string, deviceTokens: list<string>}|null */
function customer(string $id): ?array
{
    return Customers::$all[$id] ?? null;
}

function forgetDevice(string $id, string $token): void
{
    if (isset(Customers::$all[$id])) {
        Customers::$all[$id]['deviceTokens'] = array_values(array_diff(Customers::$all[$id]['deviceTokens'], [$token]));
    }
}
