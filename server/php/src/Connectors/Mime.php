<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/** @internal An email as it goes over SMTP: 7-bit, CRLF, and no header that a value brought with it. */
final class Mime
{
    private const MAX_WORD_BYTES = 45;
    private const PLAIN = '/\A[ -~]*\z/';

    /** A header's value on one line. */
    private static function line(string $value): string
    {
        return trim((string) preg_replace('/[\x00-\x1F\x7F]++/', ' ', $value));
    }

    /**
     * RFC 2047: the text in words of at most 45 bytes of UTF-8, none of which ends inside a character.
     *
     * @return list<string>
     */
    private static function encodedWords(string $value): array
    {
        $words = [];
        $word = '';
        foreach (preg_split('//u', $value, -1, \PREG_SPLIT_NO_EMPTY) ?: [] as $char) {
            if (\strlen($word) + \strlen($char) > self::MAX_WORD_BYTES) {
                $words[] = $word;
                $word = '';
            }
            $word .= $char;
        }
        $words[] = $word;

        return \array_map(static fn(string $item): string => '=?UTF-8?B?' . base64_encode($item) . '?=', $words);
    }

    /** `"Shop" <hello@shop.example>`, or the address alone. */
    public static function mailbox(?string $name, string $address): string
    {
        $shown = self::line($name ?? '');
        if ('' === $shown) {
            return $address;
        }

        return (1 === preg_match(self::PLAIN, $shown) ? '"' . addcslashes($shown, '"\\') . '"' : implode(' ', self::encodedWords($shown))) . " <{$address}>";
    }

    /**
     * A header; a long one is folded where it has a space (a word without one stays whole).
     *
     * @param list<string> $parts
     */
    private static function header(string $name, array $parts): string
    {
        $out = "{$name}:";
        $length = \strlen($out);
        foreach ($parts as $part) {
            if ($length + 1 + \strlen($part) > 76 && $length > \strlen($name) + 1) {
                $out .= "\r\n";
                $length = 0;
            }
            $out .= " {$part}";
            $length += 1 + \strlen($part);
        }

        return $out;
    }

    private static function textHeader(string $name, string $value): string
    {
        $shown = self::line($value);

        // What looks like an encoded word, or is too long for one line, is encoded as well
        return self::header($name, 1 === preg_match(self::PLAIN, $shown) && !str_contains($shown, '=?') && \strlen($shown) < 900 ? explode(' ', $shown) : self::encodedWords($shown));
    }

    /** @return list<string> */
    private static function part(string $type, string $content): array
    {
        $body = base64_encode(str_replace("\n", "\r\n", str_replace(["\r\n", "\r"], "\n", $content)));

        return ["Content-Type: text/{$type}; charset=utf-8", 'Content-Transfer-Encoding: base64', '', ...str_split($body, 76)];
    }

    /** The whole email, with CRLF line ends and one at its end. */
    public static function write(Letter $letter, Sender $from, string $messageId, int $nowMs): string
    {
        $boundary = '=_clikgate_' . substr((string) preg_replace('/[^A-Za-z0-9]/', '', $messageId), 0, 40);
        $parts = [];
        if (null !== $letter->text) {
            $parts[] = self::part('plain', $letter->text);
        }
        if (null !== $letter->html) {
            $parts[] = self::part('html', $letter->html);
        }
        $lines = [self::header('From', [self::mailbox($letter->fromName, $from->email)]), "To: {$letter->to}"];
        if (null !== $from->replyTo) {
            $lines[] = "Reply-To: {$from->replyTo}";
        }
        $lines[] = self::textHeader('Subject', $letter->subject);
        $lines[] = 'Date: ' . gmdate('D, d M Y H:i:s', intdiv($nowMs, 1000)) . ' +0000';
        $lines[] = "Message-ID: <{$messageId}>";
        $lines[] = 'MIME-Version: 1.0';
        foreach ($letter->headers as $name => $value) {
            if (1 === preg_match('/\A[A-Za-z][A-Za-z0-9-]{0,75}\z/', (string) $name)) {
                // Whole, never folded: mail programs read the address in List-Unsubscribe as it stands
                $shown = self::line($value);
                $lines[] = 1 === preg_match(self::PLAIN, $shown) ? "{$name}: {$shown}" : self::header((string) $name, self::encodedWords($shown));
            }
        }
        if (1 === \count($parts)) {
            $lines = [...$lines, ...$parts[0]];
        } else {
            $lines[] = "Content-Type: multipart/alternative; boundary=\"{$boundary}\"";
            $lines[] = '';
            foreach ($parts as $item) {
                $lines = [...$lines, "--{$boundary}", ...$item];
            }
            $lines[] = "--{$boundary}--";
        }

        return implode("\r\n", $lines) . "\r\n";
    }
}
