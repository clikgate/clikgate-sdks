<?php

declare(strict_types=1);

namespace Clikgate\Messages;

/** The filled content of an email. */
final class EmailContent
{
    /**
     * @param string|null                $fromName           the sender's name your team wrote; the address is your own
     * @param string|null                $html               the filled HTML, its values escaped
     * @param string|null                $providerTemplateId the ID of a template at your provider, instead of `html`
     * @param array<string, string>|null $templateData       with a `providerTemplateId`: every variable by name, for the template
     * @param array<string, string>      $headers            headers to set on the email: `List-Unsubscribe`, when the message has an unsubscribe link
     */
    public function __construct(
        public readonly string $subject,
        public readonly ?string $fromName,
        public readonly ?string $html,
        public readonly ?string $text,
        public readonly ?string $providerTemplateId,
        public readonly ?array $templateData,
        public readonly array $headers,
    ) {}

    /**
     * Dumped, it shows none of its texts: they hold your customer's values.
     *
     * @return array{}
     */
    public function __debugInfo(): array
    {
        return [];
    }
}
