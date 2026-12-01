<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Address;
use Clikgate\Signing\AppState;
use Clikgate\Signing\Canonical;
use Clikgate\Signing\CanonicalException;
use Clikgate\Signing\Documents;
use Clikgate\Signing\HttpResponse;
use Clikgate\Signing\KeyException;
use Clikgate\Signing\Keys;
use Clikgate\Signing\MessageCheck;
use Clikgate\Signing\Request;
use Clikgate\Signing\RouteHandler;
use Clikgate\Signing\RulesException;
use Clikgate\Signing\RulesFile;
use Clikgate\Signing\Signatures;
use Clikgate\Signing\Signer;
use Clikgate\Signing\Text;
use Clikgate\Signing\Vault\Aws;
use Clikgate\Signing\Vault\Reference;
use Clikgate\Signing\Vault\Resolver;
use Clikgate\Signing\Verify;
use Clikgate\Signing\Worker;
use PHPUnit\Framework\TestCase;
use Psr\Log\NullLogger;

/**
 * Runs every applicable file of the shared signing vectors against the PHP port, the way every Clikgate SDK does.
 * Each test checks every case of its file and lists every case that disagrees.
 */
final class VectorsTest extends TestCase
{
    /** @var array<string, array{0: int, 1: int}> passed and total per file */
    private static array $tally = [];
    /** @var list<string> */
    private array $failures = [];

    public static function tearDownAfterClass(): void
    {
        $report = getenv('CLIKGATE_SIGNING_VECTOR_REPORT');
        if (\is_string($report) && '' !== $report) {
            file_put_contents($report, json_encode(self::$tally, \JSON_PRETTY_PRINT) . "\n");
        }
    }

    private function check(string $file, string $name, callable $case): void
    {
        self::$tally[$file] ??= [0, 0];
        ++self::$tally[$file][1];
        try {
            $case();
            ++self::$tally[$file][0];
        } catch (\Throwable $e) {
            $this->failures[] = "{$file} {$name}: " . $e->getMessage();
        }
    }

    private static function same(mixed $expected, mixed $actual, string $what = ''): void
    {
        $expected = Vectors::plain($expected);
        $actual = Vectors::plain($actual);
        if ($expected !== $actual) {
            throw new \RuntimeException($what . ' expected ' . json_encode($expected, \JSON_UNESCAPED_UNICODE | \JSON_UNESCAPED_SLASHES) . ' got ' . json_encode($actual, \JSON_UNESCAPED_UNICODE | \JSON_UNESCAPED_SLASHES));
        }
    }

    private function done(): void
    {
        self::assertSame([], $this->failures);
    }

    private static function codeOf(callable $run): string
    {
        try {
            $run();

            return 'accepted';
        } catch (CanonicalException $e) {
            return $e->errorCode;
        } catch (KeyException $e) {
            return $e->errorCode;
        } catch (\Throwable) {
            return 'threw';
        }
    }

    public function testCanonical(): void
    {
        $file = Vectors::file('canonical.json');
        foreach ($file->valid as $item) {
            $this->check('canonical.json', $item->name, static function () use ($item): void {
                $value = Vectors::decode($item->value);
                self::same($item->text, Canonical::canonicalize($value), 'text');
                self::same($value, Canonical::parse($item->text), 'read');
            });
        }
        foreach ($file->invalid as $item) {
            $this->check('canonical.json', $item->name, static fn() => self::same($item->error, self::codeOf(static fn() => Canonical::parse($item->text))));
        }
        foreach ($file->invalid_bytes as $item) {
            $this->check('canonical.json', $item->name, static fn() => self::same($item->error, self::codeOf(static fn() => Canonical::parse((string) base64_decode($item->bytes_base64)))));
        }
        foreach ($file->sizes as $item) {
            $this->check('canonical.json', $item->name, static fn() => self::same($item->error ?? 'accepted', self::codeOf(static fn() => Canonical::parse('"' . str_repeat($item->unit, $item->times) . '"'))));
        }
        foreach ($file->numbers as $item) {
            $this->check('canonical.json', $item->literal, static fn() => self::same($item->canonical, Canonical::isCanonicalNumber($item->literal)));
        }
        $special = ['NaN' => \NAN, 'Infinity' => \INF, '-0' => -0.0, '0.30000000000000004' => 0.1 + 0.2, '9007199254740992' => 9007199254740992.0];
        foreach ($file->writer_refuses as $item) {
            $value = \is_string($item->value) ? $item->value : $special[$item->value->{'$special'}];
            $this->check('canonical.json', $item->name, static fn() => self::same($item->error, self::codeOf(static fn() => Canonical::canonicalize(['value' => $value]))));
        }
        $this->done();
    }

    public function testKeys(): void
    {
        $file = Vectors::file('keys.json');
        foreach ($file->keys as $item) {
            $this->check('keys.json', $item->name, static function () use ($item, $file): void {
                $secret = Keys::makeSecretKey($item->role, $item->algorithm, (string) hex2bin($item->secret_hex));
                $text = implode('', $item->secret_parts);
                self::same(1, preg_match('/^' . $file->secret_scanning_pattern . '$/D', $text), 'pattern');
                self::same($text, Keys::formatSecretKey($secret), 'format');
                $parsed = Keys::parseSecretKey($text);
                self::same([$secret->role, $secret->algorithm, bin2hex($secret->bytes())], [$parsed->role, $parsed->algorithm, bin2hex($parsed->bytes())], 'parse');
                $public = Keys::publicKeyOf($secret);
                self::same($item->public_hex, bin2hex($public->bytes), 'public bytes');
                self::same($item->public, $public->text, 'public text');
                self::same($item->key_id, $public->keyId, 'key ID');
                $read = Keys::parsePublicKey($item->public);
                $made = Keys::makePublicKey($item->role, $item->algorithm, (string) hex2bin($item->public_hex));
                self::same([$made->role, $made->algorithm, bin2hex($made->bytes), $made->keyId, $made->text], [$read->role, $read->algorithm, bin2hex($read->bytes), $read->keyId, $read->text]);
            });
        }
        foreach ($file->invalid_secret as $item) {
            $this->check('keys.json', $item->name, static fn() => self::same($item->error, self::codeOf(static fn() => Keys::parseSecretKey(implode('', $item->text_parts)))));
        }
        foreach ($file->invalid_public as $item) {
            $this->check('keys.json', $item->name, static fn() => self::same($item->error, self::codeOf(static fn() => Keys::parsePublicKey(implode('', $item->text_parts)))));
        }
        $this->done();
    }

    public function testSignatures(): void
    {
        $file = Vectors::file('signatures.json');
        foreach ($file->signing_inputs as $index => $item) {
            $this->check('signatures.json', "signing_input {$index}", static fn() => self::same($item->signing_input, Signatures::signingInput($item->purpose, $item->key_id, $item->document)));
        }
        foreach ($file->signed as $index => $item) {
            $this->check('signatures.json', "signed {$index} {$item->key}", static function () use ($item): void {
                $key = Vectors::key($item->key);
                $made = Signatures::signDocument($key['signingKey'], $item->purpose, $item->document);
                if ($item->deterministic) {
                    self::same($item->signature, $made, 'signature');
                }
                self::same(true, Signatures::verifyDocument($key['publicKey'], $item->purpose, $item->document, $made), 'made verifies');
                self::same(true, Signatures::verifyDocument($key['publicKey'], $item->purpose, $item->document, $item->signature), 'vector verifies');
            });
        }
        foreach ($file->verify as $item) {
            $this->check('signatures.json', $item->name, static fn() => self::same($item->valid, Signatures::verifyDocument(Keys::parsePublicKey($item->public_key), $item->purpose, $item->document, $item->signature)));
        }
        foreach (\is_array($file->raw_ed25519) ? $file->raw_ed25519 : [$file->raw_ed25519] as $index => $item) {
            $this->check('signatures.json', "raw_ed25519 {$index}", static function () use ($item): void {
                $pair = sodium_crypto_sign_seed_keypair((string) hex2bin($item->seed_hex));
                self::same($item->public_hex, bin2hex(sodium_crypto_sign_publickey($pair)), 'public');
                $message = (string) hex2bin($item->message_hex);
                self::same($item->signature_hex, bin2hex(sodium_crypto_sign_detached($message, sodium_crypto_sign_secretkey($pair))), 'signature');
            });
        }
        foreach (\is_array($file->raw_p256) ? $file->raw_p256 : [$file->raw_p256] as $index => $item) {
            $this->check('signatures.json', "raw_p256 {$index}", static function () use ($item): void {
                $key = Keys::p256PrivateKey((string) hex2bin($item->scalar_hex));
                self::same($item->public_hex, bin2hex(Keys::p256Point($key)), 'public');
                $public = Keys::p256PublicKey((string) hex2bin($item->public_hex));
                // OpenSSL's ECDSA isn't deterministic: the known answer must verify, and so must a new signature
                self::same(1, openssl_verify($item->message, Signatures::ecdsaRawToDer((string) hex2bin($item->signature_hex)), $public, \OPENSSL_ALGO_SHA256), 'known answer');
                $der = '';
                openssl_sign($item->message, $der, $key, \OPENSSL_ALGO_SHA256);
                self::same(1, openssl_verify($item->message, (string) $der, $public, \OPENSSL_ALGO_SHA256), 'new signature');
            });
        }
        foreach ($file->ecdsa_der as $item) {
            $this->check('signatures.json', $item->name, static function () use ($item): void {
                $raw = Signatures::ecdsaDerToRaw((string) hex2bin($item->der_hex));
                self::same($item->raw_hex, null === $raw ? null : bin2hex($raw));
            });
        }
        foreach ($file->low_s as $index => $item) {
            $this->check('signatures.json', "low_s {$index}", static fn() => self::same($item->low_s_hex, bin2hex(Keys::lowS((string) hex2bin($item->signature_hex)))));
        }
        $this->done();
    }

    /** The browser key module's encodings, checked against the same key text the PHP core reads and writes. */
    public function testBrowserKeygen(): void
    {
        $file = Vectors::file('browser-keygen.json');
        foreach ($file->encode as $index => $item) {
            $this->check('browser-keygen.json', "encode {$index}", static function () use ($item): void {
                $secret = Keys::makeSecretKey($item->role, $item->algorithm, (string) hex2bin($item->secret_hex));
                $public = Keys::makePublicKey($item->role, $item->algorithm, (string) hex2bin($item->public_hex));
                self::same([implode('', $item->secret_parts), $item->public, $item->key_id], [Keys::formatSecretKey($secret), $public->text, $public->keyId]);
                self::same($item->public_hex, bin2hex(Keys::publicKeyOf($secret)->bytes), 'public half');
            });
        }
        foreach ($file->read_public_key as $item) {
            $this->check('browser-keygen.json', $item->name, static function () use ($item): void {
                try {
                    $key = Keys::parsePublicKey(implode('', $item->text_parts));
                    $read = ['role' => $key->role, 'algorithm' => $key->algorithm, 'key_id' => $key->keyId];
                } catch (KeyException) {
                    $read = null;
                }
                self::same($item->result, $read);
            });
        }
        $this->done();
    }

    /** @param array{ok: bool, problem?: mixed} $read */
    private static function problemOf(array $read): mixed
    {
        return $read['ok'] ? null : $read['problem'];
    }

    public function testDocuments(): void
    {
        $file = Vectors::file('documents.json');
        foreach ($file->messages as $item) {
            $this->check('documents.json', $item->name, static function () use ($item): void {
                self::same($item->text, Canonical::canonicalize(Vectors::decode($item->document)), 'text');
                self::same(true, Documents::readMessageDocument($item->text)['ok'], 'reads');
            });
        }
        foreach ($file->invalid_messages as $item) {
            $this->check('documents.json', $item->name, static fn() => self::same($item->problem, self::problemOf(Documents::readMessageDocument($item->text))));
        }
        foreach ($file->revocations as $item) {
            $this->check('documents.json', $item->name, static fn() => self::same($item->problem, self::problemOf(Documents::readRevocationNotice($item->text))));
        }
        foreach ($file->setup_checks as $item) {
            $this->check('documents.json', $item->name, static fn() => self::same($item->problem, self::problemOf(Documents::readSetupCheck($item->text))));
        }
        foreach ($file->digests as $index => $item) {
            $this->check('documents.json', "digest {$index}", static fn() => self::same($item->documents_sha256, Documents::documentsDigest($item->documents)));
        }
        $this->done();
    }

    public function testData(): void
    {
        $file = Vectors::file('data.json');
        $tables = (new \ReflectionClass(\Clikgate\Signing\Data::class))->getConstants();
        foreach (get_object_vars($file) as $name => $value) {
            if ('description' === $name) {
                continue;
            }
            $this->check('data.json', $name, static fn() => self::same($value, $tables[strtoupper($name)] ?? null));
        }
        $this->done();
    }

    public function testText(): void
    {
        $file = Vectors::file('text.json');
        foreach ($file->fold as $index => $item) {
            $this->check('text.json', "fold {$index}", static fn() => self::same($item->folded, Text::fold($item->text)));
        }
        $everything = Text::secretRequestRules(Vectors::file('data.json')->request_languages);
        $none = Text::wordList([], []);
        foreach ($file->secret_requests as $item) {
            $this->check('text.json', "secret_requests {$item->text}", static fn() => self::same($item->found, Text::secretRequests($item->text, $everything, $none)));
        }
        foreach ($file->secret_requests_tuned as $item) {
            $this->check('text.json', $item->name, static fn() => self::same($item->found, Text::secretRequests($item->text, Text::secretRequestRules($item->languages, $item->secret_words, $item->request_words), Text::wordList([], $item->allowed_phrases))));
        }
        foreach ($file->blocked_words as $item) {
            $this->check('text.json', "blocked_words {$item->text}", static fn() => self::same($item->found, Text::blockedWords($item->text, Text::wordList($item->blocked_words, $item->allowed_phrases))));
        }
        foreach ($file->contact_details as $item) {
            $this->check('text.json', "contact_details {$item->text}", static fn() => self::same($item->found, Text::contactDetails($item->text, Text::contactAllowances($item->allow, $item->domains))));
        }
        foreach ($file->placeholders as $index => $item) {
            $this->check('text.json', "placeholders {$index}", static fn() => self::same($item->found, Text::placeholdersIn($item->text)));
        }
        $this->done();
    }

    /** @param array{ok: bool, value?: mixed, problem?: mixed} $read */
    private static function readOf(array $read): mixed
    {
        return $read['ok'] ? $read['value'] : $read['problem'];
    }

    public function testAddresses(): void
    {
        $file = Vectors::file('addresses.json');
        foreach ($file->web as $item) {
            $this->check('addresses.json', "web {$item->address}", static fn() => self::same($item->read ?? $item->problem, self::readOf(Address::readWebAddress($item->address))));
        }
        foreach ($file->app_paths as $item) {
            $this->check('addresses.json', "app_path {$item->path}", static fn() => self::same($item->read ?? $item->problem, self::readOf(Address::readAppPath($item->path))));
        }
        foreach ($file->app_links as $item) {
            $this->check('addresses.json', "app_link {$item->link}", static function () use ($item): void {
                self::same($item->scheme, Address::schemeOf($item->link), 'scheme');
                self::same($item->read ?? $item->problem, self::readOf(Address::readAppLink($item->link)));
            });
        }
        $domains = array_values(array_filter(array_map(Address::readDomainPattern(...), $file->domain_patterns)));
        foreach ($file->domains as $item) {
            $this->check('addresses.json', "domain {$item->host}", static fn() => self::same($item->allowed, Address::domainAllowed($item->host, $domains)));
        }
        foreach ($file->invalid_domain_patterns as $item) {
            $this->check('addresses.json', "invalid domain pattern {$item}", static fn() => self::same(null, Address::readDomainPattern($item)));
        }
        $patterns = array_values(array_filter(array_map(Address::readPathPattern(...), $file->path_patterns)));
        foreach ($file->path_matches as $item) {
            $this->check('addresses.json', "path_match {$item->path}", static function () use ($item, $patterns): void {
                $read = Address::readAppPath($item->path);
                self::same(true, $read['ok'], 'reads');
                self::same($item->parameters, $read['ok'] ? Address::pathParameters($read['value']['segments'], $patterns) : null);
            });
        }
        foreach ($file->invalid_path_patterns as $item) {
            $this->check('addresses.json', "invalid path pattern {$item}", static fn() => self::same(null, Address::readPathPattern($item)));
        }
        foreach ($file->action_patterns as $item) {
            $this->check('addresses.json', "action pattern {$item->pattern}", static fn() => self::same($item->read, Address::readActionPattern($item->pattern)));
        }
        $this->done();
    }

    public function testRules(): void
    {
        $file = Vectors::file('rules.json');
        foreach ($file->settings as $item) {
            $this->check('rules.json', $item->name, static fn() => self::same($item->settings, Vectors::settingsSummary(RulesFile::parse($item->yaml))));
        }
        foreach ($file->invalid_settings as $item) {
            $this->check('rules.json', $item->name, static function () use ($item): void {
                $yaml = $item->yaml ?? implode('', $item->yaml_parts);
                try {
                    RulesFile::parse($yaml);
                    self::same($item->error, 'accepted');
                } catch (RulesException $e) {
                    self::same([$item->error->line, $item->error->message], [$e->settingsLine, $e->getMessage()]);
                }
            });
        }
        $this->check('rules.json', 'defaults', static fn() => self::same($file->defaults, Vectors::settingsSummary(RulesFile::defaults())));
        foreach ($file->checks as $item) {
            $this->check('rules.json', $item->name, static function () use ($item): void {
                $read = Documents::readMessageDocument($item->document);
                self::same(true, $read['ok'], 'reads');
                $rules = null === $item->settings ? RulesFile::load(null) : RulesFile::parse($item->settings);
                if ($read['ok']) {
                    self::same($item->reasons, MessageCheck::check($read['document'], $rules, 0, $item->enforce));
                }
            });
        }
        $this->done();
    }

    /**
     * @param list<string> $names
     *
     * @return list<\Clikgate\Signing\SigningKey>
     */
    private static function pick(array $names): array
    {
        return array_map(static fn(string $name) => Vectors::key($name)['signingKey'], $names);
    }

    public function testRequests(): void
    {
        $file = Vectors::file('requests.json');
        foreach ($file->cases as $item) {
            $this->check('requests.json', $item->name, static function () use ($item): void {
                $options = [
                    'key' => self::pick($item->signer->key),
                    'backupKey' => self::pick($item->signer->backup_key),
                    'testKey' => self::pick($item->signer->test_key),
                    'now' => static fn(): int => $item->signer->now * 1000,
                    'env' => [],
                    'logger' => new NullLogger(),
                    'sdk' => 'vectors',
                ];
                if (null !== $item->signer->settings) {
                    $options['rules'] = RulesFile::parse($item->signer->settings);
                }
                if (null !== $item->signer->approve) {
                    $answer = Vectors::plain($item->signer->approve);
                    $options['approve'] = static fn(): mixed => $answer;
                }
                $signer = Signer::create($options);
                self::same(true, null !== $signer, 'signer');
                \assert(null !== $signer);
                $signer->noteRevoked($item->signer->revoked_key_ids);
                for ($i = 0; $i < $item->signer->earlier_requests; ++$i) {
                    $signer->handle($item->request);
                }
                $response = $signer->handle($item->request);
                if ($item->deterministic) {
                    self::same($item->response, $response);

                    return;
                }
                // ECDSA: the signatures differ every time; everything else is the same, and both sets verify
                $expected = Vectors::plain($item->response);
                \assert(\is_array($expected));
                self::same(array_merge($expected, ['signatures' => null]), array_merge($response, ['signatures' => null]), 'answer');
                foreach ([$response['signatures'], $expected['signatures']] as $sets) {
                    foreach ($sets as $index => $list) {
                        foreach ($list as $signature) {
                            $found = null;
                            foreach ($signer->publicKeys() as $public) {
                                if ($public->keyId === $signature['kid']) {
                                    $found = $public;
                                }
                            }
                            self::same(true, null !== $found && Signatures::verifyDocument($found, 'inapp-message', $item->request->documents[$index], $signature), 'verifies');
                        }
                    }
                }
            });
        }
        foreach ($file->startup_lines as $index => $item) {
            $this->check('requests.json', "startup_line {$index}", static function () use ($item): void {
                $options = ['key' => self::pick($item->signer->key), 'backupKey' => self::pick($item->signer->backup_key), 'testKey' => self::pick($item->signer->test_key), 'env' => [], 'logger' => new NullLogger()];
                if (null !== $item->signer->settings) {
                    $options['rules'] = RulesFile::parse($item->signer->settings);
                }
                self::same($item->line, Signer::create($options)?->startupLine($item->transport));
            });
        }
        foreach ($file->route_signatures as $item) {
            $this->check('requests.json', $item->name, static fn() => self::same($item->problem, Request::checkSignature($item->body, $item->header, $item->request_key, $item->now)));
        }
        $base = ['key' => self::pick(['ed25519 live key 1']), 'now' => static fn(): int => $file->now * 1000, 'env' => [], 'logger' => new NullLogger(), 'sdk' => 'vectors'];
        $routes = [
            'open' => Signer::create($base + ['requestKey' => $file->route_request_key]),
            'address_list' => Signer::create($base + ['requestKey' => $file->route_request_key, 'allowedIps' => ['203.0.113.0/24', '2001:db8::/32'], 'trustedProxies' => 1]),
            'no_request_key' => Signer::create($base),
        ];
        foreach ($file->route as $item) {
            $this->check('requests.json', "route {$item->name}", static function () use ($item, $routes): void {
                $signer = $routes[$item->route];
                \assert(null !== $signer);
                $answer = (new RouteHandler($signer))->handle($item->request->method, (array) $item->request->headers, $item->request->body, $item->request->remote_address);
                $body = json_decode($answer->body, true);
                \assert(\is_array($body));
                self::same([$item->status, $item->error, $item->response_status], [$answer->status, $body['error']['code'] ?? null, 200 === $answer->status ? $body['status'] : null]);
                self::same('no-store', $answer->headers['Cache-Control'] ?? null, 'cache');
            });
        }
        $ranges = array_values(array_filter(array_map(Request::readAddressRange(...), $file->address_ranges)));
        foreach ($file->addresses as $item) {
            $this->check('requests.json', "address {$item->address}", static fn() => self::same($item->allowed, Request::addressAllowed($item->address, $ranges)));
        }
        foreach ($file->invalid_address_ranges as $item) {
            $this->check('requests.json', "invalid range {$item}", static fn() => self::same(null, Request::readAddressRange($item)));
        }
        foreach ($file->client_addresses as $index => $item) {
            $this->check('requests.json', "client_address {$index}", static fn() => self::same($item->address, Request::clientAddress($item->remote_address, $item->forwarded_for ?? null, $item->trusted_proxies)));
        }
        $this->done();
    }

    /** @param array{ok: bool, keyId?: string, failure?: string} $result */
    private static function resultOf(array $result): array
    {
        return $result['ok'] ? ['ok' => true, 'key_id' => $result['keyId'] ?? null] : ['ok' => false, 'failure' => $result['failure'] ?? null];
    }

    private static function stateOf(\stdClass $state): AppState
    {
        $made = new AppState();
        foreach ($state->revoked_key_ids as $id) {
            $made->revoked[$id] = true;
        }
        foreach (get_object_vars($state->versions) as $id => $version) {
            $made->versions[(string) $id] = $version;
        }

        return $made;
    }

    /** @return array{revoked_key_ids: list<string>, versions: array<string, int>} */
    private static function stateAs(AppState $state): array
    {
        $versions = [];
        foreach ($state->versions as $id => $version) {
            $versions[(string) $id] = $version;
        }

        return ['revoked_key_ids' => array_map('strval', array_keys($state->revoked)), 'versions' => $versions];
    }

    public function testVerificationAndRevocations(): void
    {
        $file = Vectors::file('verification.json');
        foreach ($file->cases as $item) {
            $this->check('verification.json', $item->name, static function () use ($item): void {
                $state = self::stateOf($item->state);
                $trust = ['keys' => Verify::trustedKeys($item->app->signing_keys), 'mode' => $item->app->mode, 'platform' => $item->app->platform, 'identifier' => $item->app->identifier];
                self::same($item->result, self::resultOf(Verify::verifyMessage($item->entry, $trust, $state, $item->now, true === ($item->paired ?? false))));
                $after = self::stateAs($state);
                self::same($item->state_after, ['revoked_key_ids' => $after['revoked_key_ids'], 'versions' => (object) $after['versions']], 'state');
            });
        }
        $trust = ['keys' => Verify::trustedKeys(array_map(static fn(string $name): string => Vectors::key($name)['publicKey']->text, ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'])), 'mode' => 'live', 'platform' => 'android', 'identifier' => 'com.payease.app'];
        $state = new AppState();
        foreach ($file->manifests as $item) {
            $this->check('verification.json', $item->name, static function () use ($item, $trust, $state): void {
                self::same($item->results, array_map(self::resultOf(...), Verify::verifyManifest($item->manifest, $trust, $state, $item->now)));
                $after = self::stateAs($state);
                self::same($item->state_after, ['revoked_key_ids' => $after['revoked_key_ids'], 'versions' => (object) $after['versions']], 'state');
            });
        }
        foreach ($file->placeholder_values as $item) {
            $this->check('verification.json', "{$item->name}: {$item->value}", static fn() => self::same($item->accepted, Verify::acceptPlaceholderValue($item->name, $item->value)));
        }
        foreach (Vectors::file('revocations.json')->notices as $item) {
            $this->check('revocations.json', $item->name, static function () use ($item): void {
                $fresh = new AppState();
                $trust = ['keys' => Verify::trustedKeys($item->signing_keys), 'mode' => 'live', 'platform' => 'android', 'identifier' => 'com.payease.app'];
                self::same($item->revoked_key_id, Verify::acceptRevocation($item->notice, $trust, $fresh));
                self::same(null === $item->revoked_key_id ? [] : [$item->revoked_key_id], array_map('strval', array_keys($fresh->revoked)), 'state');
            });
        }
        $this->done();
    }

    public function testTransport(): void
    {
        $file = Vectors::file('transport.json');
        foreach ($file->backoff as $index => $item) {
            $this->check('transport.json', "backoff {$index}", static fn() => self::same($item->wait_ms, Worker::backoffMs($item->failures_in_a_row, (float) $item->random)));
        }
        $signer = Signer::create(['key' => self::pick(['ed25519 live key 1']), 'backupKey' => self::pick(['ed25519 backup key 1']), 'testKey' => self::pick(['ed25519 test key 1']), 'env' => [], 'logger' => new NullLogger(), 'sdk' => 'vectors']);
        \assert(null !== $signer);
        foreach ($file->lease_bodies as $item) {
            $this->check('transport.json', "lease_body {$item->api_key_mode}", static function () use ($item, $signer): void {
                $api = new FakeApi($item->api_key_mode);
                (new Worker($signer, $api, sdk: 'vectors'))->pollOnce();
                $sent = $api->leases[0] ?? [];
                self::same(1, preg_match('/^[0-9a-f]{32}$/D', (string) ($sent['worker_id'] ?? '')), 'worker id');
                self::same($item->body, ['worker_id' => $item->body->worker_id] + $sent);
            });
        }
        // What each answer to a result means, through the HTTP client
        foreach ($file->result_answers as $item) {
            $this->check('transport.json', "result_answer {$item->status} {$item->code}", static function () use ($item): void {
                $body = null === $item->code ? '{"status":"accepted"}' : json_encode(['error' => ['code' => $item->code, 'message' => 'x']]);
                $http = new FakeHttp(static fn(): HttpResponse => new HttpResponse($item->status, (string) $body));
                $api = new \Clikgate\Signing\HttpApi('cg_live_vectors', 'https://api.clikgate.com', $http, 'vectors');
                self::same($item->code ?? 'accepted', $api->result('sgr_x', 'lse_x', ['status' => 'signed']));
                [$method, $url] = $http->calls[0];
                self::same('POST https://api.clikgate.com/v1/signing/requests/sgr_x/result', "{$method} {$url}", 'endpoint');
            });
        }
        $this->done();
    }

    public function testVaults(): void
    {
        $file = Vectors::file('vaults.json');
        foreach ($file->references as $item) {
            $this->check('vaults.json', $item->reference, static fn() => self::same($item->read, Reference::read($item->reference)));
        }
        foreach (\is_array($file->sigv4) ? $file->sigv4 : [$file->sigv4] as $index => $item) {
            $this->check('vaults.json', "sigv4 {$index}", static function () use ($item): void {
                $request = $item->request;
                $time = (new \DateTimeImmutable($request->time))->getTimestamp() * 1000;
                $signed = Aws::sign($request->method, $request->url, [], '', $request->region, $request->service, ['accessKeyId' => $request->access_key_id, 'secretAccessKey' => implode('', $request->secret_access_key_parts)], $time);
                self::same($item->authorization, $signed['authorization'], 'authorization');
                self::same($item->x_amz_date, $signed['x-amz-date'], 'date');
            });
        }
        foreach ($file->exchanges as $item) {
            $this->check('vaults.json', $item->name, static function () use ($item): void {
                $fake = FakeVault::forExchange($item);
                $resolver = new Resolver($fake, ['AWS_ACCESS_KEY_ID' => 'AKIDEXAMPLE', 'AWS_SECRET_ACCESS_KEY' => 'vectors'], static fn(): int => 1_796_083_260_000, static fn(string $path): string => '', static fn(): string => 'token', null, static fn(): string => 'token');
                $key = $resolver->resolve($fake->reference, 'live');
                $input = $item->signing_input;
                $signature = $key->sign($input);
                self::same($item->signature_hex, bin2hex($signature), 'signature');
                $sent = $fake->signRequest;
                \assert(null !== $sent);
                self::same($item->sign_request->method, $sent['method'], 'method');
                self::same($item->sign_request->url, $sent['url'], 'url');
                self::same($item->sign_request->body, json_decode((string) $sent['body']), 'body');
                if (isset($item->sign_request->target)) {
                    self::same($item->sign_request->target, $sent['headers']['x-amz-target'] ?? null, 'target');
                }
            });
        }
        $this->done();
    }
}
