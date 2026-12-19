<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ConfigurationException;

/**
 * `vendor/bin/clikgate-messages`: the outgoing connection for the messages your server sends, as a worker process
 * (PHP-FPM has no long-lived process). Run it under your process manager (systemd, Supervisor, a container) next to your
 * app, with the same environment.
 *
 * It loads a file of yours that sets your functions and returns the client:
 *
 * ```php
 * <?php // clikgate-messages.php
 * require __DIR__ . '/vendor/autoload.php';
 * $clikgate = new \Clikgate\Clikgate();
 * $clikgate->messages->onContact(…)->onSend('email', …);
 *
 * return $clikgate;
 * ```
 *
 * @internal
 */
final class MessagesCommand
{
    private const DEFAULT_FILE = 'clikgate-messages.php';
    private const USAGE = <<<'TEXT'
        Usage: clikgate-messages [FILE] [--once] [--wait=SECONDS]

        Sends the messages of your Clikgate flows from this server, over an outgoing connection.

          FILE              a PHP file that sets your functions ($clikgate->messages->onSend(…), …) and returns
                            the Clikgate client (default: clikgate-messages.php)
          --once            poll once, send what came in and exit (for a scheduler)
          --wait=SECONDS    how long each poll may wait for a message, 0 to 25 (default 25)

        Reads CLIKGATE_API_KEY from the environment; the key needs the scope messages:send. One worker sends its
        messages one after another: run several for more at the same time.

        TEXT;

    /**
     * @param list<string>  $argv
     * @param resource|null $out
     * @param resource|null $err
     */
    public static function main(array $argv, $out = null, $err = null): int
    {
        $out ??= \STDOUT;
        $err ??= \STDERR;
        $once = false;
        $wait = '25';
        $files = [];
        foreach (\array_slice($argv, 1) as $arg) {
            if ('--help' === $arg || '-h' === $arg) {
                fwrite($out, self::USAGE);

                return 0;
            }
            if ('--once' === $arg) {
                $once = true;
            } elseif (str_starts_with($arg, '--wait=')) {
                $wait = substr($arg, 7);
            } elseif (str_starts_with($arg, '-')) {
                fwrite($err, self::USAGE);

                return 64;
            } else {
                $files[] = $arg;
            }
        }
        if (\count($files) > 1) {
            fwrite($err, self::USAGE);

            return 64;
        }
        if (1 !== preg_match('/\A[0-9]{1,2}\z/', $wait) || (int) $wait > 25) {
            fwrite($err, "clikgate-messages: --wait takes 0 to 25 seconds\n");

            return 64;
        }
        $file = realpath($files[0] ?? self::DEFAULT_FILE);
        if (false === $file || !is_file($file)) {
            fwrite($err, 'clikgate-messages: ' . ($files[0] ?? self::DEFAULT_FILE) . " wasn't found. It is a PHP file that sets your functions (\$clikgate->messages->onSend(…), …) and returns the Clikgate client\n");

            return 66;
        }
        try {
            $clikgate = (static fn(): mixed => require $file)();
            if (!$clikgate instanceof Clikgate) {
                fwrite($err, "clikgate-messages: {$file} must return the Clikgate client (return \$clikgate;)\n");

                return 78;
            }
            $worker = $clikgate->messages->worker((int) $wait);
        } catch (ConfigurationException $e) {
            fwrite($err, "clikgate-messages: {$e->getMessage()}\n");

            return 78;
        }
        // Told to stop, it finishes the message in hand and answers it
        if (\function_exists('pcntl_async_signals') && \function_exists('pcntl_signal')) {
            pcntl_async_signals(true);
            foreach ([\defined('SIGTERM') ? \SIGTERM : 15, \defined('SIGINT') ? \SIGINT : 2] as $signal) {
                pcntl_signal($signal, static fn() => $worker->stop());
            }
        }
        if ($once) {
            try {
                $worker->pollOnce();

                return 0;
            } catch (\Throwable $e) {
                fwrite($err, "clikgate-messages: {$e->getMessage()}\n");

                return 1;
            }
        }
        $worker->run();

        return 0;
    }
}
