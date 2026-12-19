<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Messages;

use Clikgate\MessagesCommand;
use PHPUnit\Framework\TestCase;

/** `vendor/bin/clikgate-messages`. */
final class CommandTest extends TestCase
{
    /** @return array{0: int, 1: string, 2: string} */
    private static function command(string ...$arguments): array
    {
        $out = fopen('php://memory', 'w+');
        $err = fopen('php://memory', 'w+');
        self::assertIsResource($out);
        self::assertIsResource($err);
        $code = MessagesCommand::main(['clikgate-messages', ...array_values($arguments)], $out, $err);

        return [$code, (string) stream_get_contents($out, offset: 0), (string) stream_get_contents($err, offset: 0)];
    }

    public function testItSendsWhatCameInOnce(): void
    {
        $this->expectOutputString('Hi there');
        self::assertSame([0, '', ''], self::command(__DIR__ . '/files/sends.php', '--once', '--wait=0'));
    }

    public function testWhatIsWrongIsSaid(): void
    {
        self::assertStringContainsString('Usage', self::command('--help')[1]);
        foreach ([[64, '--now'], [64, '--wait=26'], [64, '--wait=-1'], [64, 'a.php', 'b.php'], [66, 'not-there.php'], [78, __DIR__ . '/files/no-sender.php'], [78, __DIR__ . '/files/no-client.php']] as [$code, $first]) {
            $arguments = 'a.php' === $first ? ['a.php', 'b.php'] : [$first];
            [$exit, , $said] = self::command(...$arguments);
            self::assertSame($code, $exit, $first);
            self::assertNotSame('', $said);
        }
    }

    public function testTheBinary(): void
    {
        exec(escapeshellarg(\PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/../../../bin/clikgate-messages') . ' --help', $lines, $code);
        self::assertSame(0, $code);
        self::assertStringContainsString('clikgate-messages [FILE]', implode("\n", $lines));
    }
}
