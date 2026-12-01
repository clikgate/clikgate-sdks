<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ConfigurationException;
use Clikgate\Signing\JsonObject;

/**
 * `vendor/bin/clikgate-signer`: the outgoing connection as a worker process (PHP-FPM has no long-lived process).
 * Run it under your process manager (systemd, Supervisor, a container) next to your app, with the same
 * environment: `CLIKGATE_API_KEY` and the signing keys.
 *
 * ```
 * vendor/bin/clikgate-signer                 # poll until stopped (SIGTERM, SIGINT)
 * vendor/bin/clikgate-signer --once          # one poll, for a scheduler
 * vendor/bin/clikgate-signer --wait=25       # long polls of up to 25 seconds
 * vendor/bin/clikgate-signer revoke live     # revoke the main key (needs the backup key); can't be undone
 * ```
 *
 * @internal
 */
final class SignerCommand
{
    private const USAGE = <<<'TEXT'
        Usage: clikgate-signer [--once] [--wait=SECONDS]
               clikgate-signer revoke live [--organization=ORG_ID]

        Signs Clikgate in-app messages on this server over an outgoing connection.
        Reads CLIKGATE_API_KEY and CLIKGATE_SIGNING_KEY, CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY
        (and CLIKGATE_SIGNING_RULES) from the environment.

          --once            poll once and exit (for a scheduler)
          --wait=SECONDS    how long each poll may wait for a request, 0 to 25 (default 0)

        TEXT;

    /**
     * @param list<string>                        $argv
     * @param (callable(): Clikgate)|null           $client
     * @param resource|null                         $out
     * @param resource|null                         $err
     */
    public static function main(array $argv, ?callable $client = null, $out = null, $err = null): int
    {
        $out ??= \STDOUT;
        $err ??= \STDERR;
        $args = \array_slice($argv, 1);
        $flags = [];
        $words = [];
        foreach ($args as $arg) {
            if (str_starts_with($arg, '--')) {
                $parts = explode('=', substr($arg, 2), 2);
                $flags[$parts[0]] = $parts[1] ?? true;
            } else {
                $words[] = $arg;
            }
        }
        if (isset($flags['help']) || isset($flags['h'])) {
            fwrite($out, self::USAGE);

            return 0;
        }
        try {
            $clikgate = null === $client ? new Clikgate() : $client();
        } catch (ConfigurationException $e) {
            fwrite($err, "clikgate-signer: {$e->getMessage()}\n");

            return 78;
        }
        if (!$clikgate->signing->enabled()) {
            fwrite($err, "clikgate-signer: message signing is off: set CLIKGATE_SIGNING_KEY (and the backup and test keys) in this environment\n");

            return 78;
        }
        if ('revoke' === ($words[0] ?? null)) {
            $organization = \is_string($flags['organization'] ?? null) ? $flags['organization'] : null;
            try {
                $notice = $clikgate->signing->revoke($words[1] ?? 'live', $organization);
            } catch (ConfigurationException $e) {
                fwrite($err, "clikgate-signer: {$e->getMessage()}\n");

                return 78;
            }
            fwrite($out, "Revoked key {$notice['revoked_kid']}. " . ($notice['sent'] ? 'Clikgate has the notice and delivers it to your apps.' : 'The notice could not be sent to Clikgate: run this again, or send it below.') . "\nPut the backup key in CLIKGATE_SIGNING_KEY on every signing server.\n" . JsonObject::encode(['signed' => $notice['signed'], 'signatures' => $notice['signatures']]) . "\n");

            return $notice['sent'] ? 0 : 1;
        }
        if ([] !== $words) {
            fwrite($err, self::USAGE);

            return 64;
        }
        $wait = $flags['wait'] ?? '0';
        if (!\is_string($wait) || 1 !== preg_match('/^[0-9]{1,2}$/D', $wait) || (int) $wait > 25) {
            fwrite($err, "clikgate-signer: --wait takes 0 to 25 seconds\n");

            return 64;
        }
        $worker = $clikgate->signing->worker((int) $wait);
        if (true === ($flags['once'] ?? false)) {
            try {
                $worker->pollOnce();

                return 0;
            } catch (\Throwable $e) {
                fwrite($err, "clikgate-signer: {$e->getMessage()}\n");

                return 1;
            }
        }
        if (\function_exists('pcntl_async_signals') && \function_exists('pcntl_signal')) {
            pcntl_async_signals(true);
            foreach ([\defined('SIGTERM') ? \SIGTERM : 15, \defined('SIGINT') ? \SIGINT : 2] as $signal) {
                pcntl_signal($signal, static fn() => $worker->stop());
            }
        }
        $worker->run();

        return 0;
    }
}
