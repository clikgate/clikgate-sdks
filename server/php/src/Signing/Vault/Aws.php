<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

use Clikgate\Signing\JsonObject;
use Clikgate\Signing\SigningKey;

/**
 * AWS KMS. The key stays in KMS; this sends it the signing input (Ed25519) or its SHA-256 (P-256) and reads the
 * signature back. Plain HTTPS calls with AWS Signature Version 4, no client library.
 *
 * @phpstan-type Credentials array{accessKeyId: string, secretAccessKey: string, sessionToken?: string}
 */
final class Aws
{
    /** `encodeURIComponent()`. */
    private static function encode(string $text): string
    {
        return strtr(rawurlencode($text), ['%21' => '!', '%2A' => '*', '%27' => "'", '%28' => '(', '%29' => ')']);
    }

    /**
     * AWS Signature Version 4 for one request. Returns the headers to send: the given ones plus `x-amz-date`,
     * `x-amz-security-token` (with a session token) and `authorization`. The host header is signed but left for
     * the HTTP client to send.
     *
     * @param array<string, string> $headers
     * @param Credentials           $credentials
     * @param int                   $now         milliseconds since 1970
     *
     * @return array<string, string>
     */
    public static function sign(string $method, string $url, array $headers, string $body, string $region, string $service, array $credentials, int $now): array
    {
        $parts = parse_url($url);
        if (!\is_array($parts) || !isset($parts['host'])) {
            throw new VaultException('the AWS address is not valid');
        }
        $host = $parts['host'] . (isset($parts['port']) ? ':' . $parts['port'] : '');
        $stamp = gmdate('Ymd\THis\Z', intdiv($now, 1000));
        $day = substr($stamp, 0, 8);
        $headers['x-amz-date'] = $stamp;
        if (isset($credentials['sessionToken'])) {
            $headers['x-amz-security-token'] = $credentials['sessionToken'];
        }
        $signed = ['host' => $host];
        foreach ($headers as $name => $value) {
            $signed[strtolower($name)] = (string) preg_replace('/\s+/', ' ', trim($value));
        }
        $names = array_keys($signed);
        sort($names, \SORT_STRING);
        $pairs = [];
        foreach (explode('&', $parts['query'] ?? '') as $pair) {
            if ('' === $pair) {
                continue;
            }
            $equals = strpos($pair, '=');
            $name = urldecode(false === $equals ? $pair : substr($pair, 0, $equals));
            $value = urldecode(false === $equals ? '' : substr($pair, $equals + 1));
            $pairs[] = self::encode($name) . '=' . self::encode($value);
        }
        sort($pairs, \SORT_STRING);
        $lines = [$method, $parts['path'] ?? '/', implode('&', $pairs)];
        foreach ($names as $name) {
            $lines[] = "{$name}:{$signed[$name]}";
        }
        $lines[] = '';
        $lines[] = implode(';', $names);
        $lines[] = hash('sha256', $body);
        $canonical = implode("\n", $lines);
        $scope = "{$day}/{$region}/{$service}/aws4_request";
        $toSign = implode("\n", ['AWS4-HMAC-SHA256', $stamp, $scope, hash('sha256', $canonical)]);
        $key = hash_hmac('sha256', $day, 'AWS4' . $credentials['secretAccessKey'], true);
        foreach ([$region, $service, 'aws4_request'] as $part) {
            $key = hash_hmac('sha256', $part, $key, true);
        }
        $signature = hash_hmac('sha256', $toSign, $key);
        $headers['authorization'] = "AWS4-HMAC-SHA256 Credential={$credentials['accessKeyId']}/{$scope}, SignedHeaders=" . implode(';', $names) . ", Signature={$signature}";

        return $headers;
    }

    /** @return array{accessKeyId: string, secretAccessKey: string, sessionToken?: string, expiresAt: ?int} */
    private static function read(mixed $value): array
    {
        $item = $value instanceof JsonObject ? $value : new JsonObject();
        $id = $item->get('AccessKeyId');
        $secret = $item->get('SecretAccessKey');
        $token = $item->get('Token') ?? $item->get('SessionToken');
        if (!\is_string($id) || !\is_string($secret)) {
            throw new VaultException('AWS returned no credentials');
        }
        $expiration = $item->get('Expiration');
        $expires = \is_string($expiration) ? strtotime($expiration) : (\is_int($expiration) ? $expiration : false);
        $out = ['accessKeyId' => $id, 'secretAccessKey' => $secret, 'expiresAt' => false === $expires ? null : $expires * 1000];
        if (\is_string($token)) {
            $out['sessionToken'] = $token;
        }

        return $out;
    }

    /**
     * AWS credentials from where the process runs, the first that applies: the environment, a web identity token
     * (EKS), the container credentials address (ECS, Fargate), then the instance metadata service (EC2).
     *
     * @return \Closure(): Credentials
     */
    public static function credentials(Seams $seams, string $region): \Closure
    {
        $env = $seams->env();

        /** @var \Closure(): Credentials */
        return $seams->cached(static function () use ($seams, $env, $region): array {
            $hour = ($seams->now)() + 3_600_000;
            if ('' !== ($env['AWS_ACCESS_KEY_ID'] ?? '') && isset($env['AWS_SECRET_ACCESS_KEY'])) {
                $value = ['accessKeyId' => $env['AWS_ACCESS_KEY_ID'], 'secretAccessKey' => $env['AWS_SECRET_ACCESS_KEY']];
                if ('' !== ($env['AWS_SESSION_TOKEN'] ?? '')) {
                    $value['sessionToken'] = $env['AWS_SESSION_TOKEN'];
                }

                return ['value' => $value, 'expiresAt' => $hour];
            }
            /**
             * @param array{accessKeyId: string, secretAccessKey: string, sessionToken?: string, expiresAt: ?int} $found
             *
             * @return Credentials
             */
            $strip = static function (array $found): array {
                unset($found['expiresAt']);

                return $found;
            };
            if (isset($env['AWS_WEB_IDENTITY_TOKEN_FILE'], $env['AWS_ROLE_ARN'])) {
                $token = trim(($seams->readFile)($env['AWS_WEB_IDENTITY_TOKEN_FILE']));
                $url = "https://sts.{$region}.amazonaws.com/?Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleSessionName=clikgate-signing&RoleArn=" . self::encode($env['AWS_ROLE_ARN']) . '&WebIdentityToken=' . self::encode($token);
                $answer = Seams::json($seams->http->request('GET', $url, ['Accept' => 'application/json']), 'AWS sign-in');
                $response = $answer->get('AssumeRoleWithWebIdentityResponse');
                $result = $response instanceof JsonObject ? $response->get('AssumeRoleWithWebIdentityResult') : null;
                $found = self::read($result instanceof JsonObject ? $result->get('Credentials') : null);

                return ['value' => $strip($found), 'expiresAt' => $found['expiresAt'] ?? $hour];
            }
            $full = $env['AWS_CONTAINER_CREDENTIALS_FULL_URI'] ?? null;
            $relative = $env['AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'] ?? null;
            if (null !== $full || null !== $relative) {
                $headers = [];
                $file = $env['AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE'] ?? null;
                $token = null !== $file ? trim(($seams->readFile)($file)) : ($env['AWS_CONTAINER_AUTHORIZATION_TOKEN'] ?? null);
                if (null !== $token && '' !== $token) {
                    $headers['Authorization'] = $token;
                }
                $found = self::read(Seams::json($seams->http->request('GET', $full ?? "http://169.254.170.2{$relative}", $headers, null, 5.0), 'the AWS container credentials address'));

                return ['value' => $strip($found), 'expiresAt' => $found['expiresAt'] ?? $hour];
            }
            $metadata = 'http://169.254.169.254/latest';
            $session = $seams->http->request('PUT', "{$metadata}/api/token", ['X-aws-ec2-metadata-token-ttl-seconds' => '21600'], null, 3.0);
            if (200 !== $session->status) {
                throw new VaultException('no AWS credentials were found for the key vault');
            }
            $header = ['X-aws-ec2-metadata-token' => trim($session->body)];
            $role = $seams->http->request('GET', "{$metadata}/meta-data/iam/security-credentials/", $header, null, 3.0);
            if (200 !== $role->status) {
                throw new VaultException('no AWS credentials were found for the key vault');
            }
            $name = trim(explode("\n", $role->body)[0]);
            $found = self::read(Seams::json($seams->http->request('GET', "{$metadata}/meta-data/iam/security-credentials/" . self::encode($name), $header, null, 3.0), 'the AWS instance metadata service'));

            return ['value' => $strip($found), 'expiresAt' => $found['expiresAt'] ?? $hour];
        }, 300_000);
    }

    /**
     * The signing key for an AWS KMS key. Reads its public key once, now.
     *
     * @param callable(): Credentials $credentials
     */
    public static function key(string $region, string $keyId, string $partition, string $role, Seams $seams, callable $credentials): SigningKey
    {
        $url = $seams->env()['AWS_ENDPOINT_URL_KMS'] ?? "https://kms.{$region}.amazonaws.com" . ('aws-cn' === $partition ? '.cn' : '') . '/';
        $call = static function (string $target, array $body) use ($url, $region, $seams, $credentials): JsonObject {
            $text = JsonObject::encode($body);
            $headers = self::sign('POST', $url, ['content-type' => 'application/x-amz-json-1.1', 'x-amz-target' => "TrentService.{$target}"], $text, $region, 'kms', $credentials(), ($seams->now)());

            return Seams::json($seams->http->request('POST', $url, $headers, $text), 'AWS KMS');
        };
        $info = $call('GetPublicKey', ['KeyId' => $keyId]);
        $algorithm = match ($info->get('KeySpec')) {
            'ECC_NIST_EDWARDS25519' => 'ed25519',
            'ECC_NIST_P256' => 'p256',
            default => null,
        };
        if (null === $algorithm || 'SIGN_VERIFY' !== $info->get('KeyUsage')) {
            throw new VaultException('the AWS KMS key must be a signing key: ECC_NIST_EDWARDS25519 or ECC_NIST_P256 with the usage SIGN_VERIFY');
        }
        $public = $info->get('PublicKey');
        $key = Spki::read((string) base64_decode(\is_string($public) ? $public : '', false), false);
        if ($key['algorithm'] !== $algorithm) {
            throw new VaultException("the AWS KMS key's public key doesn't match its key spec");
        }

        return new VaultKey('aws-kms', $role, $algorithm, $key['bytes'], static function (string $message) use ($call, $keyId, $algorithm): array {
            // Ed25519: the raw signing input (far below KMS's 4,096-byte limit). P-256: its SHA-256, as a digest
            $answer = $call('Sign', [
                'KeyId' => $keyId,
                'Message' => base64_encode($message),
                'MessageType' => 'ed25519' === $algorithm ? 'RAW' : 'DIGEST',
                'SigningAlgorithm' => 'ed25519' === $algorithm ? 'ED25519_SHA_512' : 'ECDSA_SHA_256',
            ]);
            $signature = $answer->get('Signature');

            return ['signature' => (string) base64_decode(\is_string($signature) ? $signature : '', false), 'der' => 'p256' === $algorithm];
        });
    }
}
