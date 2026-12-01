<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

use Clikgate\Signing\Bytes;
use Clikgate\Signing\JsonObject;
use Clikgate\Signing\SigningKey;

/**
 * Google Cloud KMS. The key stays in KMS; this sends it the signing input (Ed25519) or its SHA-256 (P-256) and
 * reads the signature back. REST calls only, no client library.
 *
 * @internal
 */
final class Gcp
{
    private const SCOPE = 'https://www.googleapis.com/auth/cloudkms';
    private const METADATA = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

    /**
     * An access token for Cloud KMS, from a service account file named by `GOOGLE_APPLICATION_CREDENTIALS`, or
     * the metadata server of Cloud Run, GKE and Compute Engine.
     *
     * @return \Closure(): string
     */
    public static function accessToken(Seams $seams): \Closure
    {
        return $seams->cached(static function () use ($seams): array {
            $file = $seams->env()['GOOGLE_APPLICATION_CREDENTIALS'] ?? '';
            if ('' !== $file) {
                try {
                    $account = JsonObject::decode(($seams->readFile)($file));
                } catch (\Throwable) {
                    throw new VaultException("the Google credentials file can't be read");
                }
                $privateKey = $account instanceof JsonObject ? $account->get('private_key') : null;
                if (!$account instanceof JsonObject || 'service_account' !== $account->get('type') || !\is_string($account->get('client_email')) || !\is_string($privateKey)) {
                    throw new VaultException('the Google credentials file is not a service account key; pass your own access token instead');
                }
                $issued = intdiv(($seams->now)(), 1000);
                $audience = \is_string($account->get('token_uri')) ? $account->get('token_uri') : 'https://oauth2.googleapis.com/token';
                $encode = static fn(array $value): string => Bytes::base64UrlEncode(JsonObject::encode($value));
                $unsigned = $encode(['alg' => 'RS256', 'typ' => 'JWT']) . '.' . $encode(['iss' => $account->get('client_email'), 'scope' => self::SCOPE, 'aud' => $audience, 'iat' => $issued, 'exp' => $issued + 3600]);
                $signature = '';
                if (!\function_exists('openssl_sign') || !openssl_sign($unsigned, $signature, $privateKey, \OPENSSL_ALGO_SHA256)) {
                    throw new VaultException("the Google service account key can't sign");
                }
                $assertion = $unsigned . '.' . Bytes::base64UrlEncode(\is_string($signature) ? $signature : '');
                $body = 'grant_type=' . rawurlencode('urn:ietf:params:oauth:grant-type:jwt-bearer') . "&assertion={$assertion}";
                $answer = Seams::json($seams->http->request('POST', $audience, ['Content-Type' => 'application/x-www-form-urlencoded'], $body), 'Google sign-in');
            } else {
                $answer = Seams::json($seams->http->request('GET', self::METADATA, ['Metadata-Flavor' => 'Google'], null, 5.0), 'the Google metadata server');
            }
            $token = $answer->get('access_token');
            if (!\is_string($token)) {
                throw new VaultException('' !== $file ? 'Google sign-in returned no access token' : 'the Google metadata server returned no access token');
            }
            $expires = $answer->get('expires_in');

            return ['value' => $token, 'expiresAt' => ($seams->now)() + (is_numeric($expires) ? (int) $expires : 3600) * 1000];
        });
    }

    /**
     * The signing key for `projects/…/cryptoKeyVersions/N`. Reads its public key once, now.
     *
     * @param callable(): string $accessToken
     */
    public static function key(string $name, string $role, Seams $seams, callable $accessToken): SigningKey
    {
        $base = "https://cloudkms.googleapis.com/v1/{$name}";
        $headers = static fn(): array => ['Authorization' => 'Bearer ' . $accessToken(), 'Content-Type' => 'application/json'];
        $info = Seams::json($seams->http->request('GET', "{$base}/publicKey", $headers()), 'Google Cloud KMS');
        $algorithm = match ($info->get('algorithm')) {
            'EC_SIGN_ED25519' => 'ed25519',
            'EC_SIGN_P256_SHA256' => 'p256',
            default => null,
        };
        $pem = $info->get('pem');
        if (null === $algorithm || !\is_string($pem)) {
            throw new VaultException('the Google Cloud KMS key must be an asymmetric signing key: EC_SIGN_ED25519 or EC_SIGN_P256_SHA256');
        }
        $key = Spki::read($pem, true);
        if ($key['algorithm'] !== $algorithm) {
            throw new VaultException("the Google Cloud KMS key's public key doesn't match its algorithm");
        }

        return new VaultKey('gcp-kms', $role, $algorithm, $key['bytes'], static function (string $message) use ($algorithm, $base, $headers, $seams): array {
            $body = 'ed25519' === $algorithm ? ['data' => base64_encode($message)] : ['digest' => ['sha256' => base64_encode($message)]];
            $answer = Seams::json($seams->http->request('POST', "{$base}:asymmetricSign", $headers(), JsonObject::encode($body)), 'Google Cloud KMS');
            $signature = $answer->get('signature');

            return ['signature' => (string) base64_decode(\is_string($signature) ? $signature : '', false), 'der' => 'p256' === $algorithm];
        });
    }
}
