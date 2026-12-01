<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

use Clikgate\Signing\Bytes;
use Clikgate\Signing\JsonObject;
use Clikgate\Signing\SigningKey;

/**
 * Azure Key Vault and Managed HSM. P-256 keys only: the vault signs the SHA-256 of the signing input (ES256) and
 * returns R and S. REST calls only, no client library.
 *
 * @internal
 */
final class Azure
{
    private const API = 'api-version=7.4';

    private static function encode(string $text): string
    {
        return strtr(rawurlencode($text), ['%21' => '!', '%2A' => '*', '%27' => "'", '%28' => '(', '%29' => ')']);
    }

    /**
     * An access token for Key Vault from where the process runs: the managed identity of Functions and App
     * Service, a workload identity token (AKS), a client secret, then the managed identity of a virtual machine.
     *
     * @return \Closure(): string
     */
    public static function accessToken(Seams $seams, string $resource): \Closure
    {
        $env = $seams->env();
        $token = static function (JsonObject $answer) use ($seams): array {
            $value = $answer->get('access_token');
            if (!\is_string($value)) {
                throw new VaultException('Azure sign-in returned no access token');
            }
            $on = is_numeric($answer->get('expires_on')) ? (int) $answer->get('expires_on') : 0;
            $within = is_numeric($answer->get('expires_in')) ? (int) $answer->get('expires_in') : 0;

            return ['value' => $value, 'expiresAt' => $on > 0 ? $on * 1000 : ($seams->now)() + ($within > 0 ? $within : 3600) * 1000];
        };

        return $seams->cached(static function () use ($seams, $env, $resource, $token): array {
            $client = $env['AZURE_CLIENT_ID'] ?? null;
            $clientPart = null === $client ? '' : '&client_id=' . self::encode($client);
            if (isset($env['IDENTITY_ENDPOINT'], $env['IDENTITY_HEADER'])) {
                $url = "{$env['IDENTITY_ENDPOINT']}?api-version=2019-08-01&resource=" . self::encode($resource) . $clientPart;

                return $token(Seams::json($seams->http->request('GET', $url, ['X-IDENTITY-HEADER' => $env['IDENTITY_HEADER']], null, 5.0), 'the Azure managed identity'));
            }
            $tenant = $env['AZURE_TENANT_ID'] ?? null;
            if (null !== $tenant && null !== $client && (isset($env['AZURE_FEDERATED_TOKEN_FILE']) || isset($env['AZURE_CLIENT_SECRET']))) {
                $form = ['grant_type' => 'client_credentials', 'client_id' => $client, 'scope' => "{$resource}/.default"];
                if (isset($env['AZURE_FEDERATED_TOKEN_FILE'])) {
                    $form['client_assertion_type'] = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
                    $form['client_assertion'] = trim(($seams->readFile)($env['AZURE_FEDERATED_TOKEN_FILE']));
                } else {
                    $form['client_secret'] = $env['AZURE_CLIENT_SECRET'] ?? '';
                }
                $url = ($env['AZURE_AUTHORITY_HOST'] ?? 'https://login.microsoftonline.com') . '/' . self::encode($tenant) . '/oauth2/v2.0/token';

                return $token(Seams::json($seams->http->request('POST', $url, ['Content-Type' => 'application/x-www-form-urlencoded'], http_build_query($form, '', '&', \PHP_QUERY_RFC1738)), 'Azure sign-in'));
            }
            $url = 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=' . self::encode($resource) . $clientPart;

            return $token(Seams::json($seams->http->request('GET', $url, ['Metadata' => 'true'], null, 5.0), 'the Azure managed identity'));
        });
    }

    private static function coordinate(mixed $text): string
    {
        $bytes = \is_string($text) ? (string) base64_decode(strtr($text, '-_', '+/'), false) : '';
        if (\strlen($bytes) > 32) {
            throw new VaultException("the Azure key's public key can't be read");
        }

        return str_pad($bytes, 32, "\0", \STR_PAD_LEFT);
    }

    /**
     * The signing key for one version of an Azure Key Vault (or Managed HSM) key. Reads its public key once, now.
     *
     * @param callable(): string $accessToken
     */
    public static function key(string $vaultUrl, string $name, string $version, string $role, Seams $seams, callable $accessToken): SigningKey
    {
        $base = "{$vaultUrl}/keys/{$name}/{$version}";
        $headers = static fn(): array => ['Authorization' => 'Bearer ' . $accessToken(), 'Content-Type' => 'application/json'];
        $info = Seams::json($seams->http->request('GET', "{$base}?" . self::API, $headers()), 'Azure Key Vault');
        $key = $info->get('key');
        $key = $key instanceof JsonObject ? $key : new JsonObject();
        if (('EC' !== $key->get('kty') && 'EC-HSM' !== $key->get('kty')) || 'P-256' !== $key->get('crv')) {
            throw new VaultException('the Azure Key Vault key must be an EC key on the curve P-256');
        }
        $publicBytes = self::coordinate($key->get('x')) . self::coordinate($key->get('y'));

        return new VaultKey('azure-kv', $role, 'p256', $publicBytes, static function (string $digest) use ($base, $headers, $seams): array {
            $body = JsonObject::encode(['alg' => 'ES256', 'value' => Bytes::base64UrlEncode($digest)]);
            $answer = Seams::json($seams->http->request('POST', "{$base}/sign?" . self::API, $headers(), $body), 'Azure Key Vault');
            $value = $answer->get('value');

            return ['signature' => (string) base64_decode(strtr(\is_string($value) ? $value : '', '-_', '+/'), false), 'der' => false];
        });
    }
}
