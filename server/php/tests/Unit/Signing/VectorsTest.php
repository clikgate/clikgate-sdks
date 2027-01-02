<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Address;
use Clikgate\Signing\Approval;
use Clikgate\Signing\ApprovalRequest;
use Clikgate\Signing\AppState;
use Clikgate\Signing\Bytes;
use Clikgate\Signing\Canonical;
use Clikgate\Signing\CanonicalException;
use Clikgate\Signing\ClikgateApi;
use Clikgate\Signing\Data;
use Clikgate\Signing\Documents;
use Clikgate\Signing\HttpApi;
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
 * Runs every section of every file of the shared signing vectors against the PHP port, the way every Clikgate SDK
 * does (server/signing/test/vectors.test.ts is the runner this copies). Each test checks every case of its file
 * and lists every case that disagrees.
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
            ksort(self::$tally);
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
            throw new \RuntimeException($what . ' expected ' . json_encode($expected, \JSON_UNESCAPED_UNICODE | \JSON_UNESCAPED_SLASHES | \JSON_PARTIAL_OUTPUT_ON_ERROR) . ' got ' . json_encode($actual, \JSON_UNESCAPED_UNICODE | \JSON_UNESCAPED_SLASHES | \JSON_PARTIAL_OUTPUT_ON_ERROR));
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
        foreach ($file->byte_sizes as $item) {
            $this->check('canonical.json', $item->name, static fn() => self::same($item->error, self::codeOf(static fn() => Canonical::parse(str_repeat(\chr($item->byte), $item->times)))));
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
                if (null !== $raw) {
                    self::same($item->der_hex, bin2hex(Signatures::ecdsaRawToDer($raw)), 'back to DER');
                }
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
        foreach ($file->request_messages as $item) {
            $this->check('documents.json', $item->name, static fn() => self::same($item->problem, self::problemOf(Documents::readMessageDocument($item->text, 'request'))));
        }
        foreach ($file->signed_previews as $index => $item) {
            $this->check('documents.json', "signed preview {$index}", static fn() => self::same($item->signed, Documents::previewWithEnd($item->text, $item->not_after)));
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

    /** The tables the port uses are these two files: every table of Data is held to them, one by one. */
    public function testDataAndFold(): void
    {
        $file = Vectors::file('data.json');
        $tables = (new \ReflectionClass(Data::class))->getConstants();
        foreach (get_object_vars($file) as $name => $value) {
            if ('description' === $name) {
                continue;
            }
            $this->check('data.json', $name, static function () use ($name, $value, $tables): void {
                $computed = ['value_secret_words' => Text::valueSecretWords(...), 'value_request_words' => Text::valueRequestWords(...), 'value_contact_words' => Text::valueContactWords(...)];
                if (isset($computed[$name])) {
                    self::same($value, $computed[$name]());

                    return;
                }
                if ('value_letters' !== $name) {
                    self::same($value, $tables[strtoupper($name)] ?? null);

                    return;
                }
                // What a phone reads each letter of a value as: the same as folding reads it
                foreach ($value as $index => $script) {
                    $own = Data::VALUE_SCRIPTS[$index] ?? null;
                    self::same($script->script, $own['name'] ?? null, 'script');
                    self::same($script->marks, $own['marks'] ?? null, "{$script->script} marks");
                    self::same(\array_map(static fn(mixed $range): array => [$range->from, $range->to], $script->ranges), $own['ranges'] ?? null, "{$script->script} ranges");
                    foreach ($script->ranges as $range) {
                        $bases = $range->bases ?? null;
                        for ($point = $range->from; $point <= $range->to; ++$point) {
                            $expected = null === $bases ? '.' : $bases[$point - $range->from];
                            if (Verify::valueLetterBase($point) !== $expected) {
                                self::same($expected, Verify::valueLetterBase($point), \sprintf('U+%04X', $point));
                            }
                        }
                    }
                }
            });
        }
        $fold = Vectors::file('fold.json');
        $this->check('fold.json', 'unicode_version', static fn() => self::same([$file->unicode_version, $file->unicode_version], [$fold->unicode_version, Data::UNICODE_VERSION]));
        $this->check('fold.json', 'table_version', static fn() => self::same([$file->table_version, $file->table_version], [$fold->table_version, Data::TABLE_VERSION]));
        $this->check('fold.json', 'remove', static fn() => self::same($fold->remove, Data::FOLD_REMOVE));
        $this->check('fold.json', 'map', static function () use ($fold): void {
            $map = get_object_vars($fold->map);
            self::same(\count($map), \count(Data::FOLD_MAP), 'size');
            foreach ($map as $from => $to) {
                $expected = implode('', \array_map(static fn(string $item): string => Bytes::fromCodePoint((int) hexdec($item)), explode(' ', $to)));
                $code = (int) hexdec((string) $from);
                self::same($expected, Data::FOLD_MAP[$code] ?? null, (string) $from);
                // Folding a folded text changes nothing
                self::same($expected, Text::fold($expected), "{$from} folded again");
            }
        });
        foreach ($fold->samples as $index => $item) {
            $this->check('fold.json', "sample {$index}", static fn() => self::same($item->folded, Text::fold($item->text)));
        }
        $this->done();
    }

    public function testText(): void
    {
        $file = Vectors::file('text.json');
        foreach ($file->fold as $index => $item) {
            $this->check('text.json', "fold {$index}", static fn() => self::same($item->folded, Text::fold($item->text)));
        }
        foreach ($file->set_apart as $index => $item) {
            $this->check('text.json', "set_apart {$index}", static function () use ($item): void {
                self::same($item->apart, Text::capitalsApart($item->text), 'apart');
                self::same($item->folded, Text::fold($item->apart, true), 'folded');
            });
        }
        foreach ($file->directions as $index => $item) {
            $this->check('text.json', "direction {$index}", static fn() => self::same($item->direction, Text::textDirection($item->text)));
        }
        foreach ($file->display_orders as $index => $item) {
            $this->check('text.json', "display_orders {$index}", static function () use ($item): void {
                $orders = Text::displayOrders($item->text);
                self::same(['from_left' => $item->from_left, 'from_right' => $item->from_right], ['from_left' => $orders['fromLeft'], 'from_right' => $orders['fromRight']]);
            });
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
        foreach ($file->joined_placeholders as $index => $item) {
            $this->check('text.json', "joined_placeholders {$index}", static fn() => self::same($item->joined, Text::joinedPlaceholders(Text::fold($item->text))));
        }
        foreach ($file->filled_in as $index => $item) {
            $this->check('text.json', "filled_in {$index}", static fn() => self::same($item->shown, Text::withFallbacks($item->text, \array_map('strval', get_object_vars($item->fallbacks)))));
        }
        $this->done();
    }

    public function testCorpus(): void
    {
        $file = Vectors::file('corpus.json');
        $settings = $file->settings;
        $requests = Text::secretRequestRules($settings->languages, $settings->secret_words, $settings->request_words);
        $lists = Text::wordList($settings->blocked_words, $settings->allowed_phrases);
        $allow = Text::contactAllowances($settings->contact_details, $settings->domains);
        foreach ($file->texts as $index => $item) {
            $this->check('corpus.json', "text {$index}", static function () use ($item, $requests, $lists, $allow): void {
                $direction = Text::textDirection($item->text);
                self::same($item->direction, $direction, 'direction');
                self::same($item->joined_placeholders, Text::joinedPlaceholders(Text::fold($item->text)), 'joined placeholders');
                // A text that hides the order it is read in is refused, and no other rule looks at it
                if ('refused' === $direction) {
                    return;
                }
                self::same($item->secret_requests, Text::secretRequests($item->text, $requests, $lists), 'secret requests');
                self::same($item->blocked_words, Text::blockedWords($item->text, $lists), 'blocked words');
                self::same($item->contact_details, Text::contactDetails($item->text, $allow), 'contact details');
            });
        }
        foreach ($file->values as $index => $item) {
            $this->check('corpus.json', "value {$index}", static fn() => self::same($item->accepted, Verify::acceptPlaceholderValue($item->name, $item->value)));
        }
        $everything = Text::secretRequestRules(Vectors::file('data.json')->request_languages);
        $none = Text::wordList([], []);
        $nothing = Text::contactAllowances([], []);
        foreach ($file->edges as $item) {
            $this->check('corpus.json', $item->name, static fn() => self::same($item->found, match ($item->rule) {
                'secret_requests' => Text::secretRequests($item->text, $everything, $none),
                'blocked_words' => Text::blockedWords($item->text, Text::wordList($item->blocked_words, [])),
                'contact_details' => Text::contactDetails($item->text, $nothing),
                default => throw new \RuntimeException("an edge of an unknown rule: {$item->rule}"),
            }));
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
        $domains = array_values(array_filter(\array_map(Address::readDomainPattern(...), $file->domain_patterns)));
        foreach ($file->domains as $item) {
            $this->check('addresses.json', "domain {$item->host}", static fn() => self::same($item->allowed, Address::domainAllowed($item->host, $domains)));
        }
        foreach ($file->invalid_domain_patterns as $item) {
            $this->check('addresses.json', "invalid domain pattern {$item}", static fn() => self::same(null, Address::readDomainPattern($item)));
        }
        $patterns = array_values(array_filter(\array_map(Address::readPathPattern(...), $file->path_patterns)));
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
        foreach ($file->service_addresses as $item) {
            $this->check('addresses.json', "service address {$item->address}", static function () use ($item): void {
                $read = Address::readServiceAddress($item->address);
                self::same($item->read, $read['ok'] ? ['host' => $read['value']['host'], 'port' => $read['value']['port'], 'path' => $read['value']['path']] : null);
            });
        }
        foreach ($file->shared_suffixes as $item) {
            $this->check('addresses.json', "shared suffix {$item->host}", static fn() => self::same($item->shared, Address::isSharedSuffix($item->host)));
        }
        foreach ($file->clikgate_link_hosts as $item) {
            $this->check('addresses.json', "clikgate link host {$item->host}", static fn() => self::same($item->clikgate_link_host, Address::isClikgateLinkHost($item->host)));
        }
        $this->done();
    }

    public function testRules(): void
    {
        $file = Vectors::file('rules.json');
        foreach ($file->settings as $item) {
            $this->check('rules.json', $item->name, static fn() => self::same($item->settings, Vectors::settingsSummary(RulesFile::parse($item->yaml))));
        }
        $this->check('rules.json', 'defaults', static fn() => self::same($file->defaults, Vectors::settingsSummary(RulesFile::load(null))));
        foreach ($file->invalid_settings_bytes as $item) {
            $this->check('rules.json', $item->name, static function () use ($item): void {
                $line = null;
                try {
                    RulesFile::parse((string) base64_decode($item->bytes_base64));
                } catch (RulesException $e) {
                    $line = $e->settingsLine;
                } catch (\Throwable) {
                    $line = -1;
                }
                self::same($item->error_line, $line);
            });
        }
        foreach ($file->settings_in_code as $item) {
            $this->check('rules.json', $item->name, static function () use ($item): void {
                $read = RulesFile::load($item->settings);
                self::same($item->digest, $read->source, 'digest');
                self::same($item->read, Vectors::settingsSummary($read));
            });
        }
        foreach ($file->invalid_settings_in_code as $item) {
            $this->check('rules.json', $item->name, static function () use ($item): void {
                $settings = isset($item->settings->keys->live_parts) ? (object) ['keys' => (object) ['live' => implode('', $item->settings->keys->live_parts)]] : $item->settings;
                try {
                    RulesFile::load($settings);
                    self::same($item->error, 'accepted');
                } catch (RulesException $e) {
                    self::same($item->error, $e->getMessage());
                }
            });
        }
        foreach ($file->redacted_messages as $index => $item) {
            $this->check('rules.json', "redacted {$index}", static fn() => self::same($item->redacted, RulesFile::redact(implode('', $item->message_parts))));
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
        foreach ($file->delivery_settings as $item) {
            $this->check('rules.json', "delivery {$item->name}", static function () use ($item): void {
                foreach ([RulesFile::parse($item->yaml), RulesFile::load($item->settings_in_code)] as $read) {
                    self::same($item->delivery, ['max_per_day' => $read->maxPerDay, 'max_per_week' => $read->maxPerWeek, 'max_overlays_per_session' => $read->maxOverlaysPerSession, 'allow_quiet_defaults_off' => $read->allowQuietDefaultsOff]);
                }
            });
        }
        foreach ($file->checks as $item) {
            $this->check('rules.json', $item->name, static function () use ($item): void {
                $read = Documents::readMessageDocument($item->document);
                self::same(true, $read['ok'], 'reads');
                $rules = null === $item->settings ? RulesFile::load(null) : RulesFile::parse($item->settings);
                if ($read['ok']) {
                    self::same($item->reasons, MessageCheck::check($read['document'], $rules, 0, $item->enforce, ['linkDomains' => $item->link_domains]));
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
        return \array_map(static fn(string $name) => Vectors::key($name)['signingKey'], $names);
    }

    /** What the approval callback of a case answers: see the description of requests.json. */
    private static function approvalAnswer(string $answer, ApprovalRequest $request): mixed
    {
        return match ($answer) {
            'approved' => $request->approve($request->documentsSha256, 'ngozi@payease.com'),
            'refused' => $request->refuse($request->documentsSha256, 'ngozi@payease.com'),
            'approved_earlier_for_other_documents' => $request->approve(str_repeat('0', 64), 'ngozi@payease.com'),
            'approved_with_no_hash' => $request->approve(null, 'ngozi@payease.com'),
            'approved_without_the_documents' => 'approved',
            'approved_for_other_documents' => ['decision' => 'approved', 'documents_sha256' => str_repeat('0', 64)],
            default => $answer,
        };
    }

    public function testRequests(): void
    {
        $file = Vectors::file('requests.json');
        foreach ($file->cases as $item) {
            $this->check('requests.json', $item->name, static function () use ($item): void {
                // The clock of the case: `now`, and from the moment the approver is asked `now_at_signing`, where a case has one
                $clock = new \ArrayObject(['now' => $item->signer->now]);
                $options = [
                    'key' => self::pick($item->signer->key),
                    'backupKey' => self::pick($item->signer->backup_key),
                    'testKey' => self::pick($item->signer->test_key),
                    'now' => static fn(): int => $clock['now'] * 1000,
                    'env' => [],
                    'logger' => new NullLogger(),
                    'sdk' => 'vectors',
                ];
                if (null !== $item->signer->settings) {
                    $options['rules'] = RulesFile::parse($item->signer->settings);
                }
                if (null !== $item->signer->approve) {
                    $answer = $item->signer->approve;
                    $options['approve'] = static function (ApprovalRequest $request) use ($answer, $item, $clock): mixed {
                        if (isset($item->signer->now_at_signing)) {
                            $clock['now'] = $item->signer->now_at_signing;
                        }

                        return self::approvalAnswer($answer, $request);
                    };
                }
                $signer = Signer::create($options);
                self::same(true, null !== $signer, 'signer');
                \assert(null !== $signer);
                $signer->noteRevoked($item->signer->revoked_key_ids);
                $handle = null === $item->signer->modes ? [] : ['modes' => $item->signer->modes];
                foreach ($item->signer->earlier_request_ids as $id) {
                    $signer->handle(['id' => $id] + get_object_vars($item->request), $handle);
                }
                foreach ($item->signer->earlier_documents as $documents) {
                    $signer->handle(['documents' => $documents] + get_object_vars($item->request), $handle);
                }
                $response = $signer->handle($item->request, $handle);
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
                            // For a preview the signatures are for the text the answer carries: the document with its end written in
                            $signedText = ($response['signed_documents'] ?? $item->request->documents)[$index];
                            $purpose = match ($item->request->purpose) {
                                'setup_check' => 'setup-check',
                                'settings' => 'inapp-settings',
                                'withdraw' => 'withdrawal',
                                default => 'inapp-message',
                            };
                            self::same(true, null !== $found && Signatures::verifyDocument($found, $purpose, $signedText, $signature), 'verifies');
                        }
                    }
                }
            });
        }
        foreach ($file->startup_lines as $index => $item) {
            $this->check('requests.json', "startup_line {$index}", static function () use ($item): void {
                $options = ['key' => self::pick($item->signer->key), 'backupKey' => self::pick($item->signer->backup_key), 'testKey' => self::pick($item->signer->test_key), 'env' => [], 'logger' => new NullLogger()];
                // Settings read from a file are named by the file's path; settings given as text here stand for settings in code
                if (null !== $item->signer->settings && isset($item->signer->settings_path)) {
                    $settings = $item->signer->settings;
                    $options['rules'] = $item->signer->settings_path;
                    $options['readFile'] = static fn(): string => $settings;
                } elseif (null !== $item->signer->settings) {
                    $options['rules'] = RulesFile::parse($item->signer->settings);
                }
                self::same($item->line, Signer::create($options)?->startupLine($item->transport));
            });
        }
        $this->check('requests.json', 'request_key_pattern', static fn() => self::same(1, preg_match('/^' . $file->request_key_pattern . '$/D', $file->route_request_key)));
        foreach ($file->route_signatures as $item) {
            $this->check('requests.json', $item->name, static fn() => self::same($item->problem, Request::checkSignature($item->body, $item->header, $item->request_key, $item->now)));
        }
        $base = ['key' => self::pick(['ed25519 live key 1']), 'now' => static fn(): int => $file->now * 1000, 'env' => [], 'logger' => new NullLogger(), 'sdk' => 'vectors'];
        $routes = [
            'open' => Signer::create($base + ['requestKey' => $file->route_request_key]),
            'address_list' => Signer::create($base + ['requestKey' => $file->route_request_key, 'allowedIps' => ['203.0.113.0/24', '2001:db8::/32'], 'trustedProxies' => 1]),
            'no_request_key' => Signer::create($base),
            // Signing is off: no keys anywhere
            'off' => Signer::create(['env' => [], 'logger' => new NullLogger()]),
        ];
        $this->check('requests.json', 'route off', static fn() => self::same(null, $routes['off']));
        foreach ($file->route as $item) {
            $this->check('requests.json', "route {$item->name}", static function () use ($item, $routes): void {
                $request = $item->request;
                $body = isset($request->body_filler)
                    ? str_repeat(\chr($request->body_filler->byte), $request->body_filler->times)
                    : (isset($request->body_base64) ? (string) base64_decode($request->body_base64) : $request->body);
                $answer = (new RouteHandler($routes[$item->route]))->handle($request->method, (array) $request->headers, $body, $request->remote_address);
                $read = json_decode($answer->body, true);
                \assert(\is_array($read));
                self::same([$item->status, $item->error, $item->response_status], [$answer->status, $read['error']['code'] ?? null, 200 === $answer->status ? $read['status'] : null]);
                self::same('no-store', $answer->headers['Cache-Control'] ?? null, 'cache');
            });
        }
        $ranges = array_values(array_filter(\array_map(Request::readAddressRange(...), $file->address_ranges)));
        foreach ($file->addresses as $item) {
            $this->check('requests.json', "address {$item->address}", static fn() => self::same($item->allowed, Request::addressAllowed($item->address, $ranges)));
        }
        foreach ($file->invalid_address_ranges as $item) {
            $this->check('requests.json', "invalid range {$item}", static fn() => self::same(null, Request::readAddressRange($item)));
        }
        foreach ($file->client_addresses as $index => $item) {
            $this->check('requests.json', "client_address {$index}", static fn() => self::same($item->address, Request::clientAddress($item->remote_address, $item->forwarded_for ?? null, $item->trusted_proxies)));
        }
        foreach ($file->key_lists as $index => $item) {
            $this->check('requests.json', "key_list {$index}", static fn() => self::same($item->items, Signer::splitKeyList($item->value)));
        }
        foreach ($file->emails as $index => $item) {
            $this->check('requests.json', "email {$index}", static fn() => self::same($item->accepted, Request::isEmail($item->email)));
        }
        foreach ($file->chat_texts as $index => $item) {
            $this->check('requests.json', "chat_text {$index}", static fn() => self::same($item->chat, Approval::chatText($item->text)));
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
        if (isset($state->held)) {
            $made->settings = ['signed' => $state->held->signed, 'signatures' => $state->held->signatures];
        }

        return $made;
    }

    /** @return array{revoked_key_ids: list<string>, versions: object} */
    private static function stateAs(AppState $state): array
    {
        $versions = [];
        foreach ($state->versions as $id => $version) {
            $versions[(string) $id] = $version;
        }

        return ['revoked_key_ids' => \array_map('strval', array_keys($state->revoked)), 'versions' => (object) $versions];
    }

    public function testVerificationAndRevocations(): void
    {
        $file = Vectors::file('verification.json');
        foreach ($file->cases as $item) {
            $this->check('verification.json', $item->name, static function () use ($item): void {
                $state = self::stateOf($item->state);
                $trust = ['keys' => Verify::trustedKeys($item->app->signing_keys), 'mode' => $item->app->mode, 'platform' => $item->app->platform, 'identifier' => $item->app->identifier];
                $options = ['paired' => true === $item->paired, 'previewId' => $item->preview_id];
                $result = Verify::verifyMessage($item->entry, $trust, $state, $item->now, $options);
                self::same($item->result, self::resultOf($result), 'result');
                self::same($item->may_show, $result['ok'] ? Verify::mayShowNow($result['document'], $trust, $item->now, $options) : false, 'may show');
                self::same($item->state_after, self::stateAs($state), 'state');
            });
        }
        $trust = ['keys' => Verify::trustedKeys(\array_map(static fn(string $name): string => Vectors::key($name)['publicKey']->text, ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'])), 'mode' => 'live', 'platform' => 'android', 'identifier' => 'com.payease.app'];
        $state = new AppState();
        foreach ($file->manifests as $item) {
            $this->check('verification.json', $item->name, static function () use ($item, $trust, $state): void {
                self::same($item->results, \array_map(self::resultOf(...), Verify::verifyManifest($item->manifest, $trust, $state, $item->now)));
                // From the first manifest that carried signed settings, the state names the ones the app holds
                $after = self::stateAs($state);
                self::same($item->state_after, isset($state->versions[Verify::SETTINGS_NAME]) ? $after + ['signed_settings' => $state->settings] : $after, 'state');
            });
        }
        foreach ($file->placeholder_values as $item) {
            $this->check('verification.json', "{$item->name}: {$item->value}", static fn() => self::same($item->accepted, Verify::acceptPlaceholderValue($item->name, $item->value)));
        }
        foreach ($file->deep_links as $item) {
            $this->check('verification.json', "deep link {$item->path}", static fn() => self::same($item->open, Verify::deepLinkTarget($item->path, $item->app_schemes)));
        }
        foreach (Vectors::file('revocations.json')->notices as $item) {
            $this->check('revocations.json', $item->name, static function () use ($item): void {
                $fresh = new AppState();
                $trust = ['keys' => Verify::trustedKeys($item->signing_keys), 'mode' => 'live', 'platform' => 'android', 'identifier' => 'com.payease.app'];
                self::same($item->revoked_key_id, Verify::acceptRevocation($item->notice, $trust, $fresh));
                self::same(null === $item->revoked_key_id ? [] : [$item->revoked_key_id], \array_map('strval', array_keys($fresh->revoked)), 'state');
            });
        }
        $this->done();
    }

    /** @return array{keys: list<\Clikgate\Signing\PublicKey>, mode: string, platform: string, identifier: string} */
    private static function appOf(\stdClass $app): array
    {
        return ['keys' => Verify::trustedKeys($app->signing_keys), 'mode' => $app->mode, 'platform' => 'android', 'identifier' => 'com.payease.app'];
    }

    /** @return array{versions: object, held: mixed} */
    private static function settingsStateAs(AppState $state): array
    {
        return ['versions' => self::stateAs($state)['versions'], 'held' => $state->settings];
    }

    public function testSettings(): void
    {
        $file = Vectors::file('settings.json');
        foreach ($file->documents as $item) {
            $this->check('settings.json', $item->name, static function () use ($item): void {
                self::same(true, Documents::readSettingsDocument($item->text)['ok'], 'reads');
                self::same($item->sha256, hash('sha256', $item->text), 'sha256');
            });
        }
        foreach ($file->invalid_documents as $item) {
            $this->check('settings.json', $item->name, static function () use ($item): void {
                $read = Documents::readSettingsDocument($item->text);
                self::same($item->problem, $read['ok'] ? 'accepted' : $read['problem']);
            });
        }
        $this->check('settings.json', 'signing_input', static fn() => self::same($file->signing_input->input, Signatures::signingInput($file->signing_input->purpose, $file->signing_input->key_id, $file->signing_input->text)));
        foreach ($file->cases as $item) {
            $this->check('settings.json', $item->name, static function () use ($item): void {
                $app = self::appOf($item->app);
                $unsigned = [
                    'limits' => null === $item->unsigned->limits ? null : ['per_day' => $item->unsigned->limits->per_day, 'per_week' => $item->unsigned->limits->per_week, 'overlays_per_session' => $item->unsigned->limits->overlays_per_session],
                    'quiet_screens' => $item->unsigned->quiet_screens,
                    'quiet_words' => $item->unsigned->quiet_words,
                    'web_domains' => $item->unsigned->web_domains,
                ];
                $state = self::stateOf($item->state);
                $result = null === $item->signed_settings ? null : Verify::acceptSettings($item->signed_settings, $app, $state, $item->now);
                $shown = null;
                if (null !== $result) {
                    $shown = $result['ok'] ? ['ok' => true, 'key_id' => $result['keyId'], 'version' => $result['document']->get('version')] : ['ok' => false, 'failure' => $result['failure']];
                }
                self::same($item->result, $shown, 'result');
                self::same($item->in_force, Verify::settingsInForce($unsigned, $app, $state, $item->now), 'in force');
                self::same($item->state_after, self::settingsStateAs($state), 'state');
                // The same through a manifest
                $again = self::stateOf($item->state);
                Verify::verifyManifest(['signed_settings' => $item->signed_settings, 'messages' => []], $app, $again, $item->now);
                self::same($item->state_after, self::settingsStateAs($again), 'state through a manifest');
            });
        }
        foreach ($file->message_limits as $index => $item) {
            $this->check('settings.json', "message_limit {$index}", static fn() => self::same($item->limit, Verify::messageLimit($item->own, $item->organisation)));
        }
        $this->done();
    }

    public function testWithdrawals(): void
    {
        $file = Vectors::file('withdrawals.json');
        foreach ($file->notices as $item) {
            $this->check('withdrawals.json', $item->name, static function () use ($item): void {
                $read = Documents::readWithdrawalNotice($item->text);
                self::same($item->problem, $read['ok'] ? null : $read['problem']);
            });
        }
        $this->check('withdrawals.json', 'signing_input', static fn() => self::same($file->signing_input->input, Signatures::signingInput($file->signing_input->purpose, $file->signing_input->key_id, $file->signing_input->text)));
        foreach ($file->accept as $item) {
            $this->check('withdrawals.json', "accept {$item->name}", static function () use ($item, $file): void {
                $app = self::appOf($item->app);
                $state = self::stateOf($item->state);
                self::same($item->withdrawn, Verify::acceptWithdrawal($item->notice, $app, $state), 'withdrawn');
                self::same($item->versions_after, self::stateAs($state)['versions'], 'versions');
                // The same through a manifest
                $again = self::stateOf($item->state);
                Verify::verifyManifest(['withdrawals' => [$item->notice], 'messages' => []], $app, $again, $file->now);
                self::same($item->versions_after, self::stateAs($again)['versions'], 'versions through a manifest');
            });
        }
        $app = ['keys' => Verify::trustedKeys(\array_map(static fn(string $name): string => Vectors::key($name)['publicKey']->text, ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'])), 'mode' => 'live', 'platform' => 'android', 'identifier' => 'com.payease.app'];
        foreach ($file->after as $item) {
            $this->check('withdrawals.json', "after {$item->name}", static function () use ($item, $file, $app): void {
                $state = new AppState();
                self::same(true, null !== Verify::acceptWithdrawal($file->example, $app, $state), 'accepted');
                self::same($item->result, self::resultOf(Verify::verifyMessage($item->entry, $app, $state, $file->now, ['previewId' => $item->preview_id ?? null])));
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
        foreach ($file->lease_answers as $item) {
            $this->check('transport.json', "lease_answer {$item->name}", static fn() => self::same($item->read, HttpApi::readLeaseAnswer($item->body, $item->max_requests)));
        }
        $keys = ['key' => self::pick(['ed25519 live key 1']), 'backupKey' => self::pick(['ed25519 backup key 1']), 'testKey' => self::pick(['ed25519 test key 1']), 'env' => [], 'logger' => new NullLogger(), 'sdk' => 'vectors'];
        $signer = Signer::create($keys);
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
        $clocked = Signer::create($keys + ['now' => static fn(): int => Vectors::file('requests.json')->now * 1000]);
        \assert(null !== $clocked);
        foreach ($file->polls as $item) {
            $this->check('transport.json', "poll {$item->name}", static function () use ($item, $clocked): void {
                $api = new class ($item->api_key_mode, $item->offered) implements ClikgateApi {
                    /** @var list<array{id: string, status: string, reason: ?string}> */
                    public array $answers = [];

                    /** @param list<mixed> $offered */
                    public function __construct(private readonly string $mode, private readonly array $offered) {}

                    public function mode(): string
                    {
                        return $this->mode;
                    }

                    public function lease(array $body): array
                    {
                        $requests = [];
                        foreach ($this->offered as $index => $request) {
                            $requests[] = ['lease_id' => "lse_{$index}", 'lease_seconds' => 30, 'request' => $request];
                        }

                        return ['requests' => $requests, 'revoked_key_ids' => []];
                    }

                    public function result(string $requestId, string $leaseId, array $response): string
                    {
                        $reasons = $response['reasons'] ?? [];
                        $this->answers[] = ['id' => $requestId, 'status' => $response['status'], 'reason' => 'refused' === $response['status'] ? ($reasons[0]['code'] ?? null) : null];

                        return 'accepted';
                    }

                    public function getRequest(string $requestId): mixed
                    {
                        return null;
                    }

                    public function submitApproval(string $requestId, string $token): void {}

                    public function submitRevocation(array $notice): void {}
                };
                (new Worker($clocked, $api, 0, $item->max_requests, sdk: 'vectors'))->pollOnce();
                self::same($item->answers, $api->answers);
            });
        }
        // What each answer to a result means, through the HTTP client
        foreach ($file->result_answers as $item) {
            $this->check('transport.json', "result_answer {$item->status} {$item->code}", static function () use ($item): void {
                $body = null === $item->code ? '{"status":"accepted"}' : json_encode(['error' => ['code' => $item->code, 'message' => 'x']]);
                $http = new FakeHttp(static fn(): HttpResponse => new HttpResponse($item->status, (string) $body));
                $api = new HttpApi('cg_live_vectors', 'https://api.clikgate.com', $http, 'vectors');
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
