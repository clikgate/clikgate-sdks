<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\SignerCommand;
use Clikgate\Signing\Keys;
use Clikgate\Signing\Signatures;
use PHPUnit\Framework\TestCase;

/**
 * Several signing servers at once, as separate processes: `vendor/bin/clikgate-signer` against a stand-in for
 * Clikgate's signing queue served over real HTTP. Each request is signed exactly once.
 */
final class MultiProcessTest extends TestCase
{
    /** @var resource|null */
    private $server = null;
    private string $state = '';

    protected function tearDown(): void
    {
        if (\is_resource($this->server)) {
            proc_terminate($this->server);
            proc_close($this->server);
        }
        if ('' !== $this->state && is_file($this->state)) {
            unlink($this->state);
        }
    }

    private static function freePort(): int
    {
        $socket = stream_socket_server('tcp://127.0.0.1:0');
        self::assertNotFalse($socket);
        $name = (string) stream_socket_get_name($socket, false);
        fclose($socket);

        return (int) substr($name, strrpos($name, ':') + 1);
    }

    public function testThreeWorkerProcessesSignEachRequestOnce(): void
    {
        if (!\function_exists('proc_open') || \PHP_OS_FAMILY === 'Windows') {
            self::markTestSkipped('needs proc_open and a POSIX shell');
        }
        // The worker processes sign by the real clock, so the requests and their documents are dated by it too
        $now = time();
        $requests = [];
        for ($i = 0; $i < 12; ++$i) {
            $requests[] = Fixtures::request(\sprintf('sgr_%026d', $i), 'live', [Fixtures::document('live', 1, \sprintf('iam_%026d', $i), now: $now)], $now);
        }
        $fake = new FakeClikgate(\array_map(Fixtures::publicText(...), ['ed25519 live key 1', 'ed25519 backup key 1']), $requests);
        $this->state = (string) tempnam(sys_get_temp_dir(), 'cgqueue');
        file_put_contents($this->state, serialize($fake->state));
        $port = self::freePort();
        $env = ['FAKE_CLIKGATE_STATE' => $this->state, 'PATH' => (string) getenv('PATH')];
        $this->server = proc_open([\PHP_BINARY, '-S', "127.0.0.1:{$port}", __DIR__ . '/fake-clikgate-server.php'], [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, null, $env);
        self::assertIsResource($this->server);
        for ($i = 0; $i < 100; ++$i) {
            $probe = @fsockopen('127.0.0.1', $port, $errno, $error, 0.1);
            if (false !== $probe) {
                fclose($probe);
                break;
            }
            usleep(50_000);
        }
        $bin = \dirname(__DIR__, 3) . '/bin/clikgate-signer';
        $workerEnv = [
            'PATH' => (string) getenv('PATH'),
            'CLIKGATE_API_KEY' => 'cg_live_multiprocess',
            'CLIKGATE_BASE_URL' => "http://127.0.0.1:{$port}",
            'CLIKGATE_SIGNING_KEY' => Fixtures::secret('ed25519 live key 1'),
            'CLIKGATE_SIGNING_BACKUP_KEY' => Fixtures::secret('ed25519 backup key 1'),
        ];
        // Three servers, each polling a few times, all at once
        $loop = 'for i in 1 2 3 4 5; do ' . escapeshellarg(\PHP_BINARY) . ' ' . escapeshellarg($bin) . ' --once || exit 1; done';
        $workers = [];
        for ($i = 0; $i < 3; ++$i) {
            $workers[] = proc_open(['/bin/sh', '-c', $loop], [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes[$i], null, $workerEnv);
        }
        $log = '';
        foreach ($workers as $i => $process) {
            self::assertIsResource($process);
            $log .= stream_get_contents($pipes[$i][2]);
            stream_get_contents($pipes[$i][1]);
            self::assertSame(0, proc_close($process), $log);
        }
        $handle = fopen($this->state, 'r');
        self::assertNotFalse($handle);
        flock($handle, \LOCK_SH);
        $state = unserialize((string) stream_get_contents($handle));
        fclose($handle);
        self::assertIsArray($state);
        self::assertSame(12, $state['leases'], 'each request was leased once');
        self::assertGreaterThanOrEqual(2, \count($state['presence']), 'several worker processes polled');
        $backup = Keys::parsePublicKey(Fixtures::publicText('ed25519 backup key 1'));
        foreach ($state['requests'] as $id => $item) {
            self::assertSame('signed', $item['status'], $id);
            self::assertCount(1, $item['leased_to'], $id);
            self::assertTrue(Signatures::verifyDocument($backup, 'inapp-message', $item['request']['documents'][0], $item['result']['signatures'][0][1]), $id);
        }
        // The start-up line, once per process, never a key
        self::assertStringContainsString('Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), no test key; keys from the environment; rules built-in; mode rules; outgoing connection', $log);
        self::assertStringNotContainsString(substr(Fixtures::secret('ed25519 live key 1'), 11, 30), $log);
    }

    public function testTheCommandSaysWhatIsMissing(): void
    {
        $out = fopen('php://memory', 'w+');
        $err = fopen('php://memory', 'w+');
        self::assertNotFalse($out);
        self::assertNotFalse($err);
        self::assertSame(0, SignerCommand::main(['clikgate-signer', '--help'], null, $out, $err));
        rewind($out);
        self::assertStringContainsString('Usage: clikgate-signer', (string) stream_get_contents($out));
        $off = static fn() => new \Clikgate\Clikgate(['apiKey' => 'cg_live_cmd', 'logger' => Fixtures::logger(), 'signing' => ['env' => []]]);
        self::assertSame(78, SignerCommand::main(['clikgate-signer'], $off, $out, $err));
        $on = static fn() => new \Clikgate\Clikgate(['apiKey' => 'cg_live_cmd', 'logger' => Fixtures::logger(), 'signing' => ['key' => Fixtures::secret('ed25519 live key 1'), 'env' => []]]);
        self::assertSame(64, SignerCommand::main(['clikgate-signer', '--wait=99'], $on, $out, $err));
        // Revoking needs the backup key
        self::assertSame(78, SignerCommand::main(['clikgate-signer', 'revoke', 'live', '--organization=' . Fixtures::ORG], $on, $out, $err));
        rewind($err);
        self::assertStringContainsString('Revoking needs the backup key', (string) stream_get_contents($err));
    }
}
