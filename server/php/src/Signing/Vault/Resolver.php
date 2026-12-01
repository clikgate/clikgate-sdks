<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

use Clikgate\Signing\Http;
use Clikgate\Signing\SigningKey;

/**
 * Turns `gcp-kms://…`, `aws-kms://…` and `azure-kv://…` references into keys that sign inside the vault. The key
 * never leaves the vault; every signature it returns is checked with the key's public half before it is used.
 * The adapters call the vaults' REST APIs and sign in with what the process runs as; pass your own token or
 * credentials with the `gcpAccessToken`, `awsCredentials` and `azureAccessToken` callables instead.
 */
final class Resolver
{
    private readonly Seams $seams;
    /** @var array<string, \Closure> */
    private array $signIns = [];

    /**
     * @param array<string, string>   $env
     * @param callable(): int         $now      milliseconds since 1970
     * @param callable(string): string $readFile
     * @param (callable(): string)|null                                                       $gcpAccessToken
     * @param (callable(): array{accessKeyId: string, secretAccessKey: string, sessionToken?: string})|null $awsCredentials
     * @param (callable(): string)|null                                                       $azureAccessToken
     */
    public function __construct(
        Http $http,
        array $env,
        callable $now,
        callable $readFile,
        private readonly mixed $gcpAccessToken = null,
        private readonly mixed $awsCredentials = null,
        private readonly mixed $azureAccessToken = null,
    ) {
        $this->seams = new Seams($http, $env, $now, $readFile);
    }

    /**
     * One sign-in per vault (and per AWS region, per Azure resource), shared by every key of this resolver.
     *
     * @param \Closure(): \Closure $make
     */
    private function shared(string $name, \Closure $make): \Closure
    {
        return $this->signIns[$name] ??= $make();
    }

    public function resolve(string $text, string $role): SigningKey
    {
        $reference = Reference::read($text);
        if (null === $reference) {
            throw new VaultException('the key vault reference is not written correctly (gcp-kms://projects/…/cryptoKeys/…, aws-kms://<key ARN>, azure-kv://<vault>/keys/<name>/<version>)');
        }
        if ('gcp-kms' === $reference['vault']) {
            /** @var \Closure(): string $token */
            $token = \is_callable($this->gcpAccessToken) ? \Closure::fromCallable($this->gcpAccessToken) : $this->shared('gcp', fn(): \Closure => Gcp::accessToken($this->seams));

            return Gcp::key((string) $reference['name'], $role, $this->seams, $token);
        }
        if ('aws-kms' === $reference['vault']) {
            $region = (string) $reference['region'];
            /** @var \Closure(): array{accessKeyId: string, secretAccessKey: string, sessionToken?: string} $credentials */
            $credentials = \is_callable($this->awsCredentials) ? \Closure::fromCallable($this->awsCredentials) : $this->shared("aws:{$region}", fn(): \Closure => Aws::credentials($this->seams, $region));

            return Aws::key($region, (string) $reference['keyId'], (string) $reference['partition'], $role, $this->seams, $credentials);
        }
        $resource = true === $reference['managedHsm'] ? 'https://managedhsm.azure.net' : 'https://vault.azure.net';
        /** @var \Closure(): string $token */
        $token = \is_callable($this->azureAccessToken) ? \Closure::fromCallable($this->azureAccessToken) : $this->shared("azure:{$resource}", fn(): \Closure => Azure::accessToken($this->seams, $resource));

        return Azure::key((string) $reference['vaultUrl'], (string) $reference['name'], (string) $reference['version'], $role, $this->seams, $token);
    }
}
