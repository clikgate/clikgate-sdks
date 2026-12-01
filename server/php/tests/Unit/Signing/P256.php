<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

/**
 * ECDSA P-256 over a digest given as it is, for the stand-in key vaults only (a real vault signs the digest it is
 * sent; PHP's OpenSSL functions always hash first). Needs ext-gmp; tests only, never for real keys.
 */
final class P256
{
    private const P = 'ffffffff00000001000000000000000000000000ffffffffffffffffffffffff';
    private const N = 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551';
    private const A = 'ffffffff00000001000000000000000000000000fffffffffffffffffffffffc';
    private const GX = '6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296';
    private const GY = '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';

    /**
     * @param array{0: \GMP, 1: \GMP}|null $a
     * @param array{0: \GMP, 1: \GMP}|null $b
     *
     * @return array{0: \GMP, 1: \GMP}|null
     */
    private static function add(?array $a, ?array $b): ?array
    {
        if (null === $a) {
            return $b;
        }
        if (null === $b) {
            return $a;
        }
        $p = gmp_init(self::P, 16);
        if (0 === gmp_cmp($a[0], $b[0])) {
            if (0 !== gmp_cmp(gmp_mod(gmp_add($a[1], $b[1]), $p), 0)) {
                $l = gmp_mod(gmp_mul(gmp_add(gmp_mul(3, gmp_mul($a[0], $a[0])), gmp_init(self::A, 16)), gmp_invert(gmp_mul(2, $a[1]), $p)), $p);
            } else {
                return null;
            }
        } else {
            $l = gmp_mod(gmp_mul(gmp_sub($b[1], $a[1]), gmp_invert(gmp_mod(gmp_sub($b[0], $a[0]), $p), $p)), $p);
        }
        $x = gmp_mod(gmp_sub(gmp_sub(gmp_mul($l, $l), $a[0]), $b[0]), $p);
        $y = gmp_mod(gmp_sub(gmp_mul($l, gmp_sub($a[0], $x)), $a[1]), $p);

        return [$x, $y];
    }

    /** @return array{0: \GMP, 1: \GMP}|null */
    private static function multiply(\GMP $k): ?array
    {
        $result = null;
        $point = [gmp_init(self::GX, 16), gmp_init(self::GY, 16)];
        foreach (array_reverse(str_split(gmp_strval($k, 2))) as $bit) {
            if ('1' === $bit) {
                $result = self::add($result, $point);
            }
            $point = self::add($point, $point);
        }

        return $result;
    }

    /** R then S, 32 bytes each. */
    public static function sign(string $scalar, string $digest): string
    {
        $n = gmp_init(self::N, 16);
        $d = gmp_import($scalar);
        $z = gmp_import($digest);
        for (;;) {
            $k = gmp_add(gmp_mod(gmp_import(random_bytes(40)), gmp_sub($n, 1)), 1);
            $point = self::multiply($k);
            if (null === $point) {
                continue;
            }
            $r = gmp_mod($point[0], $n);
            $s = gmp_mod(gmp_mul(gmp_invert($k, $n), gmp_add($z, gmp_mul($r, $d))), $n);
            if (0 !== gmp_cmp($r, 0) && 0 !== gmp_cmp($s, 0)) {
                return str_pad(gmp_export($r), 32, "\0", \STR_PAD_LEFT) . str_pad(gmp_export($s), 32, "\0", \STR_PAD_LEFT);
            }
        }
    }
}
