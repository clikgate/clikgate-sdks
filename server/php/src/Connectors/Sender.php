<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/** @internal Who the emails of a connector come from. */
final class Sender
{
    private function __construct(public readonly string $email, public readonly ?string $name, public readonly ?string $replyTo) {}

    public static function read(Options $options): self
    {
        $address = static fn(string $name, string $given): string => Contact::emailAddress($given) ?? $options->refuse($name, "{$name} must be one email address, without a name.");
        $email = $address('fromEmail', $options->text('fromEmail'));
        $name = $options->optional('fromName');
        $replyTo = $options->optional('replyTo');

        return new self($email, $name, null === $replyTo ? null : $address('replyTo', $replyTo));
    }
}
