<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Console;

use Clikgate\Clikgate as Client;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Signing\JsonObject;
use Illuminate\Console\Command;

/**
 * `php artisan clikgate:signing-revoke live`: when the main signing key is lost or exposed. Makes a revocation
 * notice signed with the backup key (which must be in this environment) and sends it to Clikgate, which delivers
 * it to every app: apps stop trusting the main key, with no app release. It can't be undone. The organisation is
 * `--organization`, else `organization` of the signing settings, else the one Clikgate reports for the API key.
 */
final class RevokeSigningKey extends Command
{
    protected $signature = 'clikgate:signing-revoke
        {key=live : The key to revoke: only the main key (live) can be revoked}
        {--organization= : Your organisation ID (default: the settings file\'s, else the one Clikgate reports for your API key)}
        {--force : Don\'t ask for confirmation}';

    protected $description = 'Revoke the main Clikgate signing key with the backup key (cannot be undone)';

    public function handle(Client $client): int
    {
        if (!$client->signing->enabled()) {
            $this->error('Message signing is off: set CLIKGATE_SIGNING_KEY and CLIKGATE_SIGNING_BACKUP_KEY in this environment.');

            return self::FAILURE;
        }
        $key = $this->argument('key');
        $organization = $this->option('organization');
        if (true !== $this->option('force') && !$this->confirm('Revoke the main signing key? Apps will stop trusting it for good.')) {
            return self::FAILURE;
        }
        try {
            $notice = $client->signing->revoke(\is_string($key) ? $key : 'live', \is_string($organization) && '' !== $organization ? $organization : null);
        } catch (ConfigurationException $e) {
            $this->error($e->getMessage());

            return self::FAILURE;
        }
        $this->info("Revoked key {$notice['revoked_kid']}. Put the backup key in CLIKGATE_SIGNING_KEY on every signing server.");
        if (!$notice['sent']) {
            $this->warn('The notice could not be sent to Clikgate. Run this again, or send this notice:');
            $this->line(JsonObject::encode(['signed' => $notice['signed'], 'signatures' => $notice['signatures']]));

            return self::FAILURE;
        }

        return self::SUCCESS;
    }
}
