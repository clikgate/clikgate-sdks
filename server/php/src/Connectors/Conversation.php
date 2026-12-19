<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/**
 * One conversation with a mail server. Every wait has the same time limit.
 *
 * @internal
 */
final class Conversation
{
    private const MAX_REPLY = 65_536;
    private const MAX_LINES = 1000;

    private string $buffer = '';
    private bool $encrypted = false;

    /** @param resource $socket */
    private function __construct(private $socket, private readonly float $timeout) {}

    /** @throws NoAnswer */
    public static function open(string $host, int $port, bool $secure, float $timeout): self
    {
        $isAddress = false !== filter_var($host, \FILTER_VALIDATE_IP);
        $context = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true, 'allow_self_signed' => false, 'peer_name' => $host, 'SNI_enabled' => !$isAddress]]);
        $name = str_contains($host, ':') ? "[{$host}]" : $host;
        $socket = @stream_socket_client("tcp://{$name}:{$port}", $errno, $error, $timeout, \STREAM_CLIENT_CONNECT, $context);
        if (false === $socket) {
            throw new NoAnswer('not_connected');
        }
        stream_set_blocking($socket, false);
        $conversation = new self($socket, $timeout);
        if ($secure) {
            $conversation->secure();
        }

        return $conversation;
    }

    private static function now(): float
    {
        return hrtime(true) / 1e9;
    }

    /** Waits until the socket can be read or written. False when the time is over. */
    private function wait(float $until, bool $write = false): bool
    {
        $left = $until - self::now();
        if ($left <= 0) {
            return false;
        }
        $read = $write ? [] : [$this->socket];
        $written = $write ? [$this->socket] : [];
        $except = [];

        // A signal can end the wait early: the caller asks again
        return 0 !== @stream_select($read, $written, $except, (int) $left, (int) (($left - (int) $left) * 1e6)) || self::now() < $until;
    }

    /** Makes the connection a secure one, with the server's certificate checked. */
    public function secure(): void
    {
        // Nothing that was said before the connection was secure counts after it
        $this->drain();
        $until = self::now() + $this->timeout;
        do {
            $done = @stream_socket_enable_crypto($this->socket, true, \STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | \STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT);
            if (false === $done || (true !== $done && !$this->wait($until))) {
                throw new NoAnswer('not_connected');
            }
        } while (true !== $done);
        $this->encrypted = true;
    }

    private function drain(): void
    {
        for ($i = 0; $i < 64; ++$i) {
            $chunk = @fread($this->socket, 8192);
            if (false === $chunk || '' === $chunk) {
                break;
            }
        }
        $this->buffer = '';
    }

    /**
     * The server's next answer.
     *
     * @return array{code: int, lines: list<string>}
     */
    public function reply(): array
    {
        $until = self::now() + $this->timeout;
        $lines = [];
        while (true) {
            $end = strpos($this->buffer, "\n");
            if (false === $end) {
                $this->more($until);
                continue;
            }
            $line = substr($this->buffer, 0, $end);
            $this->buffer = substr($this->buffer, $end + 1);
            if (1 !== preg_match('/\A([2-5][0-9]{2})(?:([ -])(.*))?\z/s', str_ends_with($line, "\r") ? substr($line, 0, -1) : $line, $m)) {
                throw new NoAnswer('lost');
            }
            $lines[] = $m[3] ?? '';
            if (\count($lines) > self::MAX_LINES) {
                throw new NoAnswer('lost');
            }
            if ('-' !== ($m[2] ?? '')) {
                return ['code' => (int) $m[1], 'lines' => $lines];
            }
        }
    }

    private function more(float $until): void
    {
        if (\strlen($this->buffer) > self::MAX_REPLY) {
            throw new NoAnswer('lost');
        }
        // Read first: what a secure connection has already decrypted can't be waited for
        $chunk = @fread($this->socket, 8192);
        if (false !== $chunk && '' !== $chunk) {
            $this->buffer .= $chunk;

            return;
        }
        if (false === $chunk || feof($this->socket)) {
            throw new NoAnswer('lost');
        }
        if (!$this->wait($until)) {
            throw new NoAnswer('timeout');
        }
    }

    /**
     * Says one line, and gives the answer to it.
     *
     * @return array{code: int, lines: list<string>}
     */
    public function say(#[\SensitiveParameter] string $line): array
    {
        // What came before it was asked for is an answer to nothing
        $this->drain();
        $this->write("{$line}\r\n");

        return $this->reply();
    }

    public function write(#[\SensitiveParameter] string $text): void
    {
        $until = self::now() + $this->timeout;
        if ($this->encrypted) {
            // PHP itself waits and goes on with a piece that the secure connection took in part
            stream_set_blocking($this->socket, true);
            stream_set_timeout($this->socket, (int) ceil($this->timeout));
        }
        try {
            for ($at = 0; $at < \strlen($text);) {
                $done = @fwrite($this->socket, substr($text, $at, 8192));
                if (false === $done) {
                    throw new NoAnswer('lost');
                }
                $at += $done;
                if (($at < \strlen($text) && self::now() >= $until) || (0 === $done && !$this->wait($until, true))) {
                    throw new NoAnswer('timeout');
                }
            }
        } finally {
            stream_set_blocking($this->socket, false);
        }
    }

    /** Said goodbye to, but not waited for: the message's outcome is known. */
    public function close(bool $quit): void
    {
        if ($quit) {
            @fwrite($this->socket, "QUIT\r\n");
        }
        @fclose($this->socket);
    }
}
