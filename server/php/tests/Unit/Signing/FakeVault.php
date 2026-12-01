<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Bytes;
use Clikgate\Signing\Http;
use Clikgate\Signing\HttpResponse;
use Clikgate\Signing\Keys;
use Clikgate\Signing\PublicKey;

/**
 * A stand-in for Google Cloud KMS, AWS KMS and Azure Key Vault holding one vector key: it serves the public key and
 * answers sign calls with a fixed answer, or signs for real with the key it holds.
 */
final class FakeVault implements Http
{
    /** @var array{method: string, url: string, headers: array<string, string>, body: ?string}|null */
    public ?array $signRequest = null;
    /** @var list<array{0: string, 1: string}> */
    public array $calls = [];
    /** @var \Closure(string): string|null signs what the vault is sent (the input or its digest) */
    public ?\Closure $signer = null;
    public int $failures = 0;

    /** @param array<string, string> $answer */
    public function __construct(public readonly string $vault, public readonly string $reference, private readonly PublicKey $key, private readonly array $answer = []) {}

    public static function forExchange(\stdClass $item): self
    {
        $key = Vectors::key('ed25519' === $item->algorithm ? 'ed25519 live key 1' : 'p256 live key 1')['publicKey'];
        $reference = match ($item->vault) {
            'gcp-kms' => 'gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live',
            'aws-kms' => 'aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab',
            default => 'azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef',
        };

        return new self($item->vault, $reference, $key, (array) $item->sign_response);
    }

    private function spki(): string
    {
        $prefix = 'ed25519' === $this->key->algorithm ? '302a300506032b6570032100' : Keys::P256_SPKI_PREFIX_HEX;

        return (string) hex2bin($prefix) . $this->key->bytes;
    }

    /** @param array<string, string> $headers */
    public function request(string $method, string $url, array $headers, ?string $body = null, float $timeout = 10.0): HttpResponse
    {
        $this->calls[] = [$method, $url];
        $lower = array_change_key_case($headers, \CASE_LOWER);
        $isSign = str_contains($url, ':asymmetricSign') || str_contains($url, '/sign?') || 'TrentService.Sign' === ($lower['x-amz-target'] ?? null);
        if (!$isSign) {
            return new HttpResponse(200, (string) json_encode(match ($this->vault) {
                'gcp-kms' => ['algorithm' => 'ed25519' === $this->key->algorithm ? 'EC_SIGN_ED25519' : 'EC_SIGN_P256_SHA256', 'pem' => "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($this->spki()), 64, "\n") . "-----END PUBLIC KEY-----\n"],
                'aws-kms' => ['KeySpec' => 'ed25519' === $this->key->algorithm ? 'ECC_NIST_EDWARDS25519' : 'ECC_NIST_P256', 'KeyUsage' => 'SIGN_VERIFY', 'PublicKey' => base64_encode($this->spki())],
                default => ['key' => ['kty' => 'EC', 'crv' => 'P-256', 'x' => Bytes::base64UrlEncode(substr($this->key->bytes, 0, 32)), 'y' => Bytes::base64UrlEncode(substr($this->key->bytes, 32))]],
            }));
        }
        $this->signRequest = ['method' => $method, 'url' => $url, 'headers' => $lower, 'body' => $body];
        if ($this->failures > 0) {
            --$this->failures;

            return new HttpResponse(503, '{"error":{"status":"UNAVAILABLE"}}');
        }
        if (null !== $this->signer) {
            $sent = json_decode((string) $body, true);
            \assert(\is_array($sent));
            $message = match ($this->vault) {
                'gcp-kms' => base64_decode((string) ($sent['data'] ?? $sent['digest']['sha256'] ?? '')),
                'aws-kms' => base64_decode((string) $sent['Message']),
                default => (string) Bytes::base64UrlDecode((string) $sent['value']),
            };
            $signature = ($this->signer)((string) $message);

            return new HttpResponse(200, (string) json_encode(match ($this->vault) {
                'gcp-kms' => ['signature' => base64_encode($signature)],
                'aws-kms' => ['Signature' => base64_encode($signature)],
                default => ['value' => Bytes::base64UrlEncode($signature)],
            }));
        }

        return new HttpResponse(200, (string) json_encode($this->answer));
    }
}
