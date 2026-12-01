<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Clikgate;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Signing\Keys;
use Clikgate\Signing\Signer;
use PHPUnit\Framework\TestCase;

/** No secret key, request key or API key shows in a dump, an export, a cast, JSON, serialisation or an error. */
final class NoKeyLeaksTest extends TestCase
{
    private const REQUEST_KEY = 'cgrk_abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst';
    private const API_KEY = 'cg_live_hiddenapikey1234';

    /** @return list<string> the secrets, and the distinctive part of each */
    private static function secrets(): array
    {
        $out = [self::REQUEST_KEY, substr(self::REQUEST_KEY, 5), 'hiddenapikey1234'];
        foreach (['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1', 'p256 live key 1'] as $name) {
            $text = Fixtures::secret($name);
            $out[] = $text;
            $out[] = substr($text, -40);
            $bytes = Keys::parseSecretKey($text)->bytes();
            $out[] = bin2hex($bytes);
            $out[] = base64_encode($bytes);
            $out[] = $bytes;
        }

        return $out;
    }

    private static function assertNoSecret(string $text, string $how): void
    {
        foreach (self::secrets() as $secret) {
            self::assertStringNotContainsString($secret, $text, "a secret shows through {$how}");
        }
    }

    /** Every way PHP shows an object, followed into nested objects and arrays. */
    private static function views(mixed $value): string
    {
        ob_start();
        var_dump($value);
        $out = (string) ob_get_clean();
        $out .= print_r($value, true);
        $out .= var_export($value, true);
        $out .= (string) json_encode($value);
        $seen = [];
        $walk = static function (mixed $item, int $depth) use (&$walk, &$out, &$seen): void {
            if ($depth > 8) {
                return;
            }
            if (\is_object($item)) {
                $id = spl_object_id($item);
                if (isset($seen[$id])) {
                    return;
                }
                $seen[$id] = true;
                $item = (array) $item;
            }
            if (\is_array($item)) {
                foreach ($item as $name => $inner) {
                    $out .= "{$name}=";
                    $walk($inner, $depth + 1);
                }
            } elseif (\is_scalar($item)) {
                $out .= (string) $item . "\n";
            }
        };
        $walk($value, 0);

        return $out;
    }

    public function testTheClientAndTheSignerShowNoKey(): void
    {
        $env = [
            'CLIKGATE_SIGNING_KEY' => Fixtures::secret('ed25519 live key 1') . ',' . Fixtures::secret('p256 live key 1'),
            'CLIKGATE_SIGNING_BACKUP_KEY' => Fixtures::secret('ed25519 backup key 1'),
            'CLIKGATE_SIGNING_TEST_KEY' => Fixtures::secret('ed25519 test key 1'),
            'CLIKGATE_SIGNING_REQUEST_KEY' => self::REQUEST_KEY,
        ];
        $clikgate = new Clikgate(['apiKey' => self::API_KEY, 'clock' => Fixtures::clock(), 'logger' => Fixtures::logger(), 'signing' => ['env' => $env]]);
        self::assertTrue($clikgate->signing->enabled());
        $clikgate->signing->api();
        self::assertNoSecret(self::views($clikgate->signing), 'the signing part of the client');
        $signer = $clikgate->signing->signer();
        self::assertInstanceOf(Signer::class, $signer);
        self::assertNoSecret(self::views($signer), 'the signer');
        foreach ([...$signer->signingKeys('live'), ...$signer->signingKeys('test')] as $key) {
            self::assertNoSecret(self::views($key), 'a signing key');
        }
        self::assertNoSecret(self::views(Keys::parseSecretKey(Fixtures::secret('p256 live key 1'))), 'a secret key');
    }

    public function testNothingWithAKeyIsSerialised(): void
    {
        $signer = Signer::create(['key' => Fixtures::secret('ed25519 live key 1'), 'env' => [], 'logger' => Fixtures::logger()]);
        self::assertNotNull($signer);
        foreach ([$signer, $signer->signingKeys('live')[0], Keys::parseSecretKey(Fixtures::secret('ed25519 live key 1'))] as $value) {
            try {
                $text = serialize($value);
                self::fail('serialised: ' . substr($text, 0, 20));
            } catch (\LogicException) {
                self::addToAssertionCount(1);
            }
        }
    }

    public function testErrorsAndTheirTracesShowNoKey(): void
    {
        $test = Fixtures::secret('ed25519 test key 1');
        $live = Fixtures::secret('ed25519 live key 1');
        $broken = substr($live, 0, -3) . 'aaa';
        foreach ([['key' => $test], ['key' => $broken], ['backupKey' => $live], ['testKey' => [$test, $live]]] as $options) {
            try {
                new Clikgate(['apiKey' => self::API_KEY, 'clock' => Fixtures::clock(), 'logger' => Fixtures::logger(), 'signing' => $options + ['env' => []]]);
                self::fail('no error');
            } catch (ConfigurationException $e) {
                $all = '';
                for ($error = $e; null !== $error; $error = $error->getPrevious()) {
                    $all .= $error->getMessage() . $error->getTraceAsString() . print_r($error->getTrace(), true);
                }
                self::assertNoSecret($all, 'an error');
                self::assertStringNotContainsString(substr($broken, -40), $all);
            }
        }
    }
}
