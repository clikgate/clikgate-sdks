<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Clikgate;
use Clikgate\ErrorLogLogger;
use Clikgate\Exception\ConfigurationException;
use Clikgate\MessageSigning;
use Clikgate\Signing\RulesFile;
use Clikgate\Signing\Signatures;
use PHPUnit\Framework\TestCase;

/** The seven options of message signing, through the client: environment, keys in code, rules, the route, revocation, the start-up line. */
final class OptionsTest extends TestCase
{
    protected function setUp(): void
    {
        // The start-up line is logged once per process; each test here stands for a process of its own
        MessageSigning::resetStartupLine();
    }

    /**
     * @param array<string, mixed> $signing
     */
    private static function client(array $signing, ?MemoryLogger $logger = null, ?FakeClikgate $clikgate = null): Clikgate
    {
        $options = ['apiKey' => 'cg_live_test1234', 'clock' => Fixtures::clock(), 'signing' => $signing, 'logger' => $logger ?? Fixtures::logger()];
        if (null !== $clikgate) {
            $options['httpClient'] = new Psr18Bridge($clikgate);
        }

        return new Clikgate($options);
    }

    /** @return array<string, string> */
    private static function env(): array
    {
        return [
            'CLIKGATE_SIGNING_KEY' => Fixtures::secret('ed25519 live key 1'),
            'CLIKGATE_SIGNING_BACKUP_KEY' => Fixtures::secret('ed25519 backup key 1'),
            'CLIKGATE_SIGNING_TEST_KEY' => Fixtures::secret('ed25519 test key 1'),
        ];
    }

    private static function codeOf(callable $make): string
    {
        try {
            $make();

            return 'no error';
        } catch (ConfigurationException $e) {
            return $e->getErrorCode();
        }
    }

    public function testOffWithoutKeys(): void
    {
        $logger = Fixtures::logger();
        $clikgate = self::client(['env' => []], $logger);
        self::assertFalse($clikgate->signing->enabled());
        self::assertNull($clikgate->signing->status());
        self::assertSame([], $logger->lines);
    }

    public function testOnFromTheEnvironment(): void
    {
        $clikgate = self::client(['env' => self::env()]);
        self::assertTrue($clikgate->signing->enabled());
        $status = $clikgate->signing->status();
        self::assertNotNull($status);
        self::assertSame('the environment', $status['keys_from']);
        self::assertSame(['njqwrd5z7c3fhqdz', 'j4ifijqjvixs2b3h', '2hiyfhg5v3ttnvud'], array_column($status['keys'], 'key_id'));
        self::assertSame('built-in', $status['rules']);
    }

    public function testTheRealEnvironmentIsRead(): void
    {
        foreach (self::env() as $name => $value) {
            putenv("{$name}={$value}");
        }
        try {
            $clikgate = new Clikgate(['apiKey' => 'cg_live_test1234', 'logger' => Fixtures::logger()]);
            self::assertTrue($clikgate->signing->enabled());
            self::assertSame('the environment', $clikgate->signing->status()['keys_from'] ?? null);
        } finally {
            foreach (array_keys(self::env()) as $name) {
                putenv($name);
            }
        }
    }

    public function testSeveralKeysInOneVariable(): void
    {
        $env = self::env();
        $env['CLIKGATE_SIGNING_KEY'] = Fixtures::secret('ed25519 live key 2') . ', ' . Fixtures::secret('ed25519 live key 1');
        $status = self::client(['env' => $env])->signing->status();
        self::assertSame(['live', 'live', 'backup', 'test'], array_column($status['keys'] ?? [], 'role'));
    }

    public function testKeysInCodeWinAndNoVariableIsRead(): void
    {
        $env = self::env();
        $env['CLIKGATE_SIGNING_BACKUP_KEY'] = 'not a key at all';
        $status = self::client(['key' => Fixtures::secret('p256 live key 1'), 'env' => $env])->signing->status();
        self::assertNotNull($status);
        self::assertSame('code', $status['keys_from']);
        self::assertSame([['7lonzgln7ohtzive', 'live', 'p256']], array_map(static fn(array $key): array => [$key['key_id'], $key['role'], $key['algorithm']], $status['keys']));
    }

    public function testConfigurationErrorsNeverShowAKey(): void
    {
        $live = Fixtures::secret('ed25519 live key 1');
        $test = Fixtures::secret('ed25519 test key 1');
        foreach ([
            'signing_key_wrong_slot' => ['key' => $test],
            'signing_key_invalid' => ['key' => substr($live, 0, -2) . 'aa'],
            'signing_rules_invalid' => ['key' => $live, 'rules' => ['mode' => 'sometimes']],
            'signing_request_key_invalid' => ['key' => $live, 'requestKey' => 'cgrk_short'],
            'signing_allowed_ips_invalid' => ['key' => $live, 'allowedIps' => ['300.1.1.1']],
            'signing_approval_not_set_up' => ['key' => $live, 'rules' => ['mode' => 'approval']],
            'signing_key_not_listed' => ['key' => $live, 'rules' => ['public_keys' => [Fixtures::publicText('ed25519 live key 2')]]],
            'invalid_option' => ['key' => $live, 'colour' => 'blue'],
        ] as $code => $signing) {
            try {
                self::client($signing + ['env' => []]);
                self::fail("{$code}: no error");
            } catch (ConfigurationException $e) {
                self::assertSame($code, $e->getErrorCode());
                self::assertStringNotContainsString(substr($live, 10, 20), $e->getMessage());
                self::assertStringNotContainsString(substr($test, 10, 20), $e->getMessage());
            }
        }
        // The settings file's own reader names the line
        self::assertSame('signing_rules_invalid', self::codeOf(static fn() => self::client(['key' => $live, 'rules' => __FILE__ . '.missing', 'env' => []])));
    }

    public function testRulesFromAFileFromCodeAndFromTheEnvironment(): void
    {
        $file = tempnam(sys_get_temp_dir(), 'cgrules');
        self::assertIsString($file);
        file_put_contents($file, "mode: automatic\nweb:\n  domains: [payease.com]\n");
        try {
            $fromFile = self::client(['key' => Fixtures::secret('ed25519 live key 1'), 'rules' => $file, 'env' => []])->signing->status();
            // The path is named as every configuration text is: a long one is cut
            self::assertSame([RulesFile::redact($file), 'automatic'], [$fromFile['rules'] ?? null, $fromFile['mode'] ?? null]);
            $fromEnv = self::client(['env' => self::env() + ['CLIKGATE_SIGNING_RULES' => $file]])->signing->status();
            self::assertSame(RulesFile::redact($file), $fromEnv['rules'] ?? null);
            $fromCode = self::client(['key' => Fixtures::secret('ed25519 live key 1'), 'rules' => ['mode' => 'automatic'], 'env' => ['CLIKGATE_SIGNING_RULES' => '/nowhere']])->signing->status();
            self::assertSame(['code', 'automatic'], [$fromCode['rules'] ?? null, $fromCode['mode'] ?? null]);
        } finally {
            unlink($file);
        }
    }

    public function testEnabledFalseKeepsSigningOff(): void
    {
        self::assertFalse(self::client(['enabled' => false, 'env' => self::env()])->signing->enabled());
    }

    public function testStartupLineOnceAndWarningInAutomaticMode(): void
    {
        $logger = Fixtures::logger();
        $clikgate = self::client(['env' => self::env(), 'rules' => ['mode' => 'automatic']], $logger);
        $clikgate->signing->worker();
        $clikgate->signing->worker();
        $info = array_values(array_filter($logger->lines, static fn(array $line): bool => 'signing_on' === $line['code']));
        self::assertCount(1, $info);
        self::assertSame('info', $info[0]['level']);
        self::assertSame('Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules code; mode automatic; outgoing connection', $info[0]['message']);
        self::assertContains('signing_automatic_mode', $logger->codes('warning'));
        foreach (self::env() as $secret) {
            self::assertStringNotContainsString(substr($secret, 11, 24), $logger->text());
        }
    }

    public function testTheStartupLineIsLoggedOncePerProcessForTwoClients(): void
    {
        $logger = Fixtures::logger();
        self::client(['env' => self::env()], $logger)->signing->worker();
        self::client(['env' => self::env(), 'rules' => ['mode' => 'automatic']], $logger)->signing->worker();
        self::client(['env' => self::env() + ['CLIKGATE_SIGNING_REQUEST_KEY' => 'cgrk_' . str_repeat('a', 52)]], $logger)->signing->handler();
        self::assertCount(1, array_filter($logger->lines, static fn(array $line): bool => 'signing_on' === $line['code']));
    }

    public function testTheDefaultLoggerShowsTheStartupLine(): void
    {
        $file = tempnam(sys_get_temp_dir(), 'cglog');
        self::assertIsString($file);
        $previous = ini_set('error_log', $file);
        try {
            $logger = new ErrorLogLogger();
            $logger->info('Clikgate signing is on: …', ['clikgate_code' => 'signing_on']);
            $logger->info('another info line', ['clikgate_code' => 'other']);
            $text = (string) file_get_contents($file);
            self::assertStringContainsString('[clikgate] info: Clikgate signing is on: … (signing_on)', $text);
            self::assertStringNotContainsString('another info line', $text);
        } finally {
            ini_set('error_log', false === $previous ? '' : $previous);
            unlink($file);
        }
    }

    public function testRevokeSendsTheNoticeAndSwitchesToTheBackupKey(): void
    {
        $fake = new FakeClikgate([Fixtures::publicText('ed25519 live key 1'), Fixtures::publicText('ed25519 backup key 1')], [], static fn(): int => Fixtures::NOW);
        $logger = Fixtures::logger();
        $clikgate = self::client(['env' => self::env(), 'rules' => ['organization' => Fixtures::ORG]], $logger, $fake);
        $notice = $clikgate->signing->revoke('live');
        self::assertTrue($notice['sent']);
        self::assertSame('njqwrd5z7c3fhqdz', $notice['revoked_kid']);
        self::assertTrue(Signatures::verifyDocument(Vectors::key('ed25519 backup key 1')['publicKey'], 'revocation', $notice['signed'], $notice['signatures'][0]));
        self::assertSame(['njqwrd5z7c3fhqdz' => true], $fake->state['revoked']);
        $keys = $clikgate->signing->signer()?->signingKeys('live') ?? [];
        self::assertSame(['j4ifijqjvixs2b3h'], array_map(static fn($key): string => $key->publicKey()->keyId, $keys));
        self::assertSame('signing_no_keys', self::codeOf(static fn() => self::client(['key' => Fixtures::secret('ed25519 live key 1'), 'rules' => ['organization' => Fixtures::ORG], 'env' => []])->signing->revoke('live')));
    }

    public function testRevokeTakesTheOrganisationFromClikgateWhenNoneIsGiven(): void
    {
        $fake = new FakeClikgate([Fixtures::publicText('ed25519 live key 1'), Fixtures::publicText('ed25519 backup key 1')], [], static fn(): int => Fixtures::NOW);
        $notice = self::client(['env' => self::env()], null, $fake)->signing->revoke('live');
        self::assertTrue($notice['sent']);
        $read = json_decode($notice['signed'], true);
        self::assertSame(Fixtures::ORG, $read['org'] ?? null);
        self::assertContains('GET /v1/server-sdk/config', $fake->state['calls']);
    }

    public function testTrustedProxiesFromTheEnvironment(): void
    {
        $signer = self::client(['env' => self::env() + ['CLIKGATE_SIGNING_TRUSTED_PROXIES' => '2']])->signing->signer();
        self::assertSame(2, $signer?->trustedProxies());
        foreach (['10', 'x', '-1', ''] as $text) {
            self::assertSame(0, self::client(['env' => self::env() + ['CLIKGATE_SIGNING_TRUSTED_PROXIES' => $text]])->signing->signer()?->trustedProxies(), $text);
        }
        self::assertSame(3, self::client(['env' => self::env() + ['CLIKGATE_SIGNING_TRUSTED_PROXIES' => '2'], 'trustedProxies' => 3])->signing->signer()?->trustedProxies());
    }
}
