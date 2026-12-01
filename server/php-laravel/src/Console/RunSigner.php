<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Console;

use Clikgate\Clikgate as Client;
use Illuminate\Console\Command;

/**
 * `php artisan clikgate:signer`: the outgoing connection of message signing as a worker process, next to your
 * queue workers (Supervisor, Horizon's host, a container). It asks Clikgate for signing requests with your server
 * API key, signs them with the keys in your environment and sends the signatures back. Nothing is opened for
 * Clikgate to call in. Run it on as many servers as you like: each request is signed once.
 */
final class RunSigner extends Command
{
    protected $signature = 'clikgate:signer
        {--once : Poll once and exit, for the scheduler}
        {--wait=0 : How long each poll may wait for a request, 0 to 25 seconds}';

    protected $description = 'Sign Clikgate in-app messages on this server over an outgoing connection';

    public function handle(Client $client): int
    {
        if (!$client->signing->enabled()) {
            $this->error('Message signing is off: set CLIKGATE_SIGNING_KEY (and CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY).');

            return self::FAILURE;
        }
        $wait = $this->option('wait');
        if (!\is_string($wait) || 1 !== preg_match('/^[0-9]{1,2}$/D', $wait) || (int) $wait > 25) {
            $this->error('--wait takes 0 to 25 seconds.');

            return self::INVALID;
        }
        $worker = $client->signing->worker((int) $wait);
        if (true === $this->option('once')) {
            try {
                $worker->pollOnce();
            } catch (\Throwable $e) {
                $this->error($e->getMessage());

                return self::FAILURE;
            }

            return self::SUCCESS;
        }
        if (\extension_loaded('pcntl')) {
            $this->trap([\SIGTERM, \SIGINT], static fn() => $worker->stop());
        }
        $worker->run();

        return self::SUCCESS;
    }
}
