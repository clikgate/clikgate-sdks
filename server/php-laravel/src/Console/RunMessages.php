<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Console;

use Clikgate\Clikgate as Client;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Laravel\Messages\Functions;
use Illuminate\Console\Command;

/**
 * `php artisan clikgate:messages`: the outgoing connection for the messages your flows send from this server, as a worker
 * process next to your queue workers (Supervisor, a container). It asks Clikgate for messages with your server API key,
 * and hands each to your functions (`clikgate.messages` in the config). Nothing is opened for Clikgate to call in. One
 * worker sends its messages one after another: run as many as you like, each message goes to one of them.
 */
final class RunMessages extends Command
{
    protected $signature = 'clikgate:messages
        {--once : Poll once, send what came in and exit, for the scheduler}
        {--wait=25 : How long each poll may wait for a message, 0 to 25 seconds}';

    protected $description = 'Send the messages of your Clikgate flows from this server over an outgoing connection';

    public function handle(Client $client, Functions $functions): int
    {
        $wait = $this->option('wait');
        if (!\is_string($wait) || 1 !== preg_match('/\A[0-9]{1,2}\z/', $wait) || (int) $wait > 25) {
            $this->error('--wait takes 0 to 25 seconds.');

            return self::INVALID;
        }
        $problem = $functions->problem();
        if (null !== $problem) {
            $this->error($problem);

            return self::FAILURE;
        }
        try {
            $worker = $client->messages->worker((int) $wait);
        } catch (ConfigurationException) {
            $this->error("Nothing to send with: set clikgate.messages.send in config/clikgate.php, e.g. ['email' => \\Clikgate\\Laravel\\Messages\\MailSender::class].");

            return self::FAILURE;
        }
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
            // Told to stop, it finishes the message in hand and answers it
            $this->trap([\SIGTERM, \SIGINT], static fn() => $worker->stop());
        }
        $worker->run();

        return self::SUCCESS;
    }
}
