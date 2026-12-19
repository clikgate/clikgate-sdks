<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Exception\ConfigurationException;
use Clikgate\Signing\Bytes;

/** @internal Signed tokens: RS256 for Google, ES256 for Apple. */
final class Jwt
{
    /** The private key of a PEM text; null when it isn't one of this kind. */
    public static function privateKey(#[\SensitiveParameter] mixed $pem, bool $rsa): ?\OpenSSLAsymmetricKey
    {
        if (!\function_exists('openssl_sign')) {
            throw new ConfigurationException('The push connectors need the PHP extension openssl (ext-openssl): enable it in php.ini', 'missing_extension');
        }
        // Never a file's name, which openssl would take too
        if (!\is_string($pem) || !str_contains($pem, '-----BEGIN ')) {
            return null;
        }
        $key = openssl_pkey_get_private($pem);
        while (false !== openssl_error_string());
        $details = false === $key ? false : openssl_pkey_get_details($key);
        if (false === $key || false === $details) {
            return null;
        }
        $curve = \is_array($details['ec'] ?? null) ? ($details['ec']['curve_name'] ?? null) : null;

        return $rsa ? (\OPENSSL_KEYTYPE_RSA === $details['type'] ? $key : null) : (\OPENSSL_KEYTYPE_EC === $details['type'] && 'prime256v1' === $curve ? $key : null);
    }

    /**
     * @param array<string, mixed> $header
     * @param array<string, mixed> $claims
     */
    public static function sign(array $header, #[\SensitiveParameter] array $claims, \OpenSSLAsymmetricKey $key): string
    {
        $input = Bytes::base64UrlEncode(Seams::json($header)) . '.' . Bytes::base64UrlEncode(Seams::json($claims));
        $signature = '';
        if (!openssl_sign($input, $signature, $key, \OPENSSL_ALGO_SHA256) || !\is_string($signature)) {
            throw new \RuntimeException('The private key could not sign.');
        }

        return $input . '.' . Bytes::base64UrlEncode('ES256' === ($header['alg'] ?? null) ? self::raw($signature) : $signature);
    }

    /** The two numbers of a DER signature, 32 bytes each: `30 len 02 len r 02 len s`, all lengths below 128 for P-256. */
    private static function raw(string $der): string
    {
        $out = '';
        $at = 2;
        for ($i = 0; $i < 2; ++$i) {
            $size = \ord($der[$at + 1]);
            $out .= str_pad(ltrim(substr($der, $at + 2, $size), "\0"), 32, "\0", \STR_PAD_LEFT);
            $at += 2 + $size;
        }

        return $out;
    }

    /** A UUID that is always the same for the same text: for providers that take the request's ID in this form only. */
    public static function uuidOf(string $text): string
    {
        $bytes = substr(hash('sha256', $text, true), 0, 16);
        $bytes[6] = \chr(\ord($bytes[6]) & 0x0F | 0x40);
        $bytes[8] = \chr(\ord($bytes[8]) & 0x3F | 0x80);
        $hex = bin2hex($bytes);

        return implode('-', [substr($hex, 0, 8), substr($hex, 8, 4), substr($hex, 12, 4), substr($hex, 16, 4), substr($hex, 20)]);
    }
}
