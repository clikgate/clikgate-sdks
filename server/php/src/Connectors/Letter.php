<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Messages\EmailMessage;
use Clikgate\Messages\Message;
use Clikgate\Messages\SendOutcome;

/** @internal What one email is to say, and to whom. */
final class Letter
{
    /**
     * @param array<array-key, string> $data
     * @param array<array-key, string> $headers
     */
    private function __construct(
        public readonly string $id,
        public readonly string $to,
        public readonly ?string $fromName,
        public readonly string $subject,
        public readonly ?string $text,
        public readonly ?string $html,
        public readonly ?string $template,
        public readonly array $data,
        public readonly array $headers,
    ) {}

    /** The letter, or why there is none. */
    public static function of(#[\SensitiveParameter] Message $message, Sender $sender): self|Result
    {
        if (!$message instanceof EmailMessage || !\is_string($message->contact)) {
            return Result::of(SendOutcome::failed('not_configured'), 'contact_missing');
        }
        $to = Contact::emailAddress($message->contact);
        if (null === $to) {
            return Result::of(SendOutcome::skipped('no_contact'), 'contact_unusable');
        }
        $content = $message->email;
        $text = '' === $content->text ? null : $content->text;
        $html = '' === $content->html ? null : $content->html;
        if (null === $text && null === $html && null === $content->providerTemplateId) {
            return Result::of(SendOutcome::failed('not_configured'), 'content_empty');
        }

        return new self($message->id, $to, $content->fromName ?? $sender->name, $content->subject, $text, $html, $content->providerTemplateId, $content->templateData ?? [], $content->headers);
    }
}
