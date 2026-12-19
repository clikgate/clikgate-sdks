<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Connectors;

/** A server of the tests, run by Node on this machine; gone when this object is. Its first line is `NAME {json}`. */
final class Server
{
    /** @var resource */
    private $process;
    /** @var array<int, resource> */
    private array $pipes = [];
    /** @var array<string, mixed> */
    public readonly array $ready;

    public function __construct(string $script, string ...$arguments)
    {
        $process = proc_open(['node', $script, ...array_values($arguments)], [['pipe', 'r'], ['pipe', 'w'], \STDERR], $this->pipes);
        if (false === $process) {
            throw new \RuntimeException('These tests need Node.js.');
        }
        $this->process = $process;
        $line = (string) fgets($this->pipes[1]);
        $this->ready = Cases::map(json_decode(substr($line, (int) strpos($line, '{')), true, 8, \JSON_THROW_ON_ERROR));
    }

    /** @return array<string, mixed> */
    public static function ask(string $url, ?string $body = null): array
    {
        $context = stream_context_create(['http' => null === $body ? [] : ['method' => 'POST', 'content' => $body, 'header' => 'Content-Type: application/json']]);

        return Cases::map(json_decode((string) file_get_contents($url, false, $context), true, 64, \JSON_THROW_ON_ERROR));
    }

    public function __destruct()
    {
        foreach ($this->pipes as $pipe) {
            fclose($pipe);
        }
        proc_terminate($this->process);
        proc_close($this->process);
    }
}
