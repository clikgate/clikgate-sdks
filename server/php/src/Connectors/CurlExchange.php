<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/**
 * One call to a provider, with ext-curl. Each has a connection of its own: a kept one may be closed by the other side
 * just as a message is written to it, and then nobody can tell whether it was sent. Over HTTP/2 (Apple) the connection is
 * kept, as Apple asks, until it wasn't used for five minutes.
 *
 * @internal
 */
final class CurlExchange
{
    private const MAX_ANSWER_BYTES = 1_048_576;
    private const IDLE_MS = 300_000;
    /** curl would have had to send the body a second time, and can't: see {@see send()}. */
    private const CANT_SEND_AGAIN = 65;

    /** @var array<int, \CurlHandle> by process ID: after a fork, the two never write on one connection. The other's is left alone, not closed */
    private array $kept = [];
    private int $usedAt = 0;

    /** @param \Closure(): int $now milliseconds since 1970 */
    public function __construct(private readonly bool $http2, private readonly \Closure $now) {}

    /** @throws NoAnswer */
    public function send(#[\SensitiveParameter] Ask $ask): Answer
    {
        $now = ($this->now)();
        $process = (int) getmypid();
        $h = $this->http2 && $now - $this->usedAt < self::IDLE_MS ? ($this->kept[$process] ?? null) : null;
        unset($this->kept[$process]);
        // A handle of its own has no connection to use again: its first try is on a new one
        $new = null === $h;
        $h ??= curl_init() ?: throw new NoAnswer('not_connected');
        $secure = str_starts_with($ask->url, 'https:');
        $body = $ask->body;
        $lines = ['Expect:'];
        foreach ($ask->headers + ['content-type' => ''] as $name => $value) {
            $lines[] = '' === $value ? "{$name}:" : "{$name}: {$value}";
        }
        $handed = 0;
        $headers = [];
        $text = '';
        $ms = max(1, (int) round($ask->timeout * 1000));
        curl_reset($h);
        curl_setopt_array($h, [
            \CURLOPT_URL => '' === $ask->url ? 'https://' : $ask->url,
            \CURLOPT_UPLOAD => true,
            \CURLOPT_CUSTOMREQUEST => 'POST',
            \CURLOPT_INFILESIZE => \strlen($body),
            // The body is handed over piece by piece, for two things. Until curl asks for the first one, nothing can have been
            // sent. And curl can't begin again by itself, as it would when a kept connection turns out to be closed
            \CURLOPT_READFUNCTION => static function ($_ch, $_stream, int $size) use (&$handed, $body): string {
                $part = substr($body, $handed, $size);
                $handed += \strlen($part);

                return $part;
            },
            \CURLOPT_HTTPHEADER => $lines,
            \CURLOPT_FOLLOWLOCATION => false,
            \CURLOPT_TIMEOUT_MS => $ms,
            \CURLOPT_CONNECTTIMEOUT_MS => $ms,
            \CURLOPT_NOSIGNAL => true,
            \CURLOPT_FRESH_CONNECT => !$this->http2,
            \CURLOPT_FORBID_REUSE => !$this->http2,
            \CURLOPT_HTTP_VERSION => !$this->http2 ? \CURL_HTTP_VERSION_1_1 : ($secure ? \CURL_HTTP_VERSION_2TLS : \CURL_HTTP_VERSION_2_PRIOR_KNOWLEDGE),
            \CURLOPT_PROTOCOLS => \CURLPROTO_HTTP | \CURLPROTO_HTTPS,
            \CURLOPT_HEADERFUNCTION => static function ($_ch, string $line) use (&$headers): int {
                $parts = explode(':', $line, 2);
                if (2 === \count($parts)) {
                    $name = strtolower(trim($parts[0]));
                    $headers[$name] = (isset($headers[$name]) ? "{$headers[$name]}, " : '') . trim($parts[1]);
                } elseif (str_starts_with($line, 'HTTP/')) {
                    $headers = []; // a new answer, e.g. after a proxy's own
                }

                return \strlen($line);
            },
            // Fewer bytes taken than were handed over: curl stops
            \CURLOPT_WRITEFUNCTION => static function ($_ch, string $chunk) use (&$text): int {
                if (\strlen($text) + \strlen($chunk) > self::MAX_ANSWER_BYTES) {
                    return 0;
                }
                $text .= $chunk;

                return \strlen($chunk);
            },
        ]);
        if ($this->http2 || !$secure) {
            curl_setopt($h, \CURLOPT_PROXY, '');
        }
        $refused = false;
        if ($this->http2 && \defined('CURLOPT_DEBUGFUNCTION')) {
            // Newer PHP can be told why curl would begin again, and curl 8.19 and later says so on a kept connection too.
            // Without it, what isn't certain counts as lost
            $note = \constant('CURLINFO_TEXT');
            curl_setopt($h, \CURLOPT_VERBOSE, true);
            curl_setopt($h, (int) \constant('CURLOPT_DEBUGFUNCTION'), static function ($_ch, int $type, #[\SensitiveParameter] string $data) use (&$refused, $note): int {
                $refused = $refused || ($type === $note && 1 === preg_match('/refused by server|REFUSED_STREAM/', $data));

                return 0;
            });
        }
        curl_exec($h);
        $error = curl_errno($h);
        if (0 !== $error) {
            // Not worked on, says HTTP/2: on a connection that is new, the only reason to begin again. On a kept one curl
            // also begins again when the connection was lost, so there only its own word counts. (The number of
            // connections made can't tell the two apart: some curl versions count the new one made to begin again.)
            $never = self::CANT_SEND_AGAIN === $error && ($new || $refused);
            throw new NoAnswer(0 === $handed || $never ? 'not_connected' : (\CURLE_OPERATION_TIMEDOUT === $error ? 'timeout' : 'lost'));
        }
        if ($this->http2) {
            $this->kept[$process] = $h;
            $this->usedAt = $now;
        }

        /** @var array<string, string> $headers */
        return new Answer(curl_getinfo($h, \CURLINFO_RESPONSE_CODE), $headers, $text);
    }
}
