<?php

declare(strict_types=1);

namespace Clikgate\Signing;

use Clikgate\ErrorLogLogger;
use Psr\Log\LoggerInterface;

/**
 * The signer: keys, rules and the one decision every request goes through, whichever way it arrived (the
 * outgoing connection or the signing route). Make it with {@see Signer::create()}.
 *
 * Options (all optional):
 * - `key`, `backupKey`, `testKey`: a secret key (`cgsk_…`), a key vault reference (`gcp-kms://…`, `aws-kms://…`,
 *   `azure-kv://…`), a {@see SigningKey}, or a list of them. When any is given, no environment variable is read.
 * - `rules`: the path of the settings file, the settings as an array, or {@see Rules}. None: `CLIKGATE_SIGNING_RULES`,
 *   else the built-in rules.
 * - `enabled`: `false` keeps signing off whatever is set.
 * - `approve`: `function (array $request): string|array` for approval mode.
 * - `onDecision`: `function (array $decision): void`, called with every decision (never with message text).
 * - `requestKey`, `allowedIps`, `trustedProxies`: for the signing route.
 * - `sdk`: the SDK this runs in, for the answer's `signer.sdk`.
 * - Seams: `env` (array), `logger` (PSR-3), `now` (callable returning milliseconds), `readFile` (callable),
 *   `vault` (callable(string $reference, string $role): SigningKey), `http` ({@see Http}).
 *
 * @phpstan-import-type Reason from Reasons
 *
 * @phpstan-type Options array<string, mixed>
 */
final class Signer
{
    public const VERSION = '1.0.0';
    public const AUTOMATIC_WARNING = 'Clikgate signing is in automatic mode: every request from Clikgate is signed without being checked. That protects you from attacks on the network, not from misuse of a Clikgate account or of Clikgate itself.';
    private const SLOT_NAME = ['live' => 'key', 'backup' => 'backup_key', 'test' => 'test_key'];
    private const SLOT_ROLES = ['live' => ['live', 'backup'], 'backup' => ['backup'], 'test' => ['test']];
    /** The options a signer takes. */
    public const OPTIONS = ['key', 'backupKey', 'testKey', 'rules', 'enabled', 'approve', 'onDecision', 'requestKey', 'allowedIps', 'trustedProxies', 'sdk', 'env', 'logger', 'now', 'readFile', 'vault', 'http'];

    /** @var array<string, true> */
    private array $revoked = [];
    /** @var list<int> */
    private array $recent = [];
    private readonly LoggerInterface $logger;

    /**
     * @param array{live: list<SigningKey>, backup: list<SigningKey>, test: list<SigningKey>} $slots
     * @param Options                                                                     $options
     * @param list<array{address: string, bits: int}>|null                                $allowedRanges the address ranges the signing route accepts, or null for any
     */
    private function __construct(
        private array $slots,
        public readonly Rules $rules,
        private readonly string $keysFrom,
        private readonly string $rulesName,
        #[\SensitiveParameter]
        array $options,
        public readonly ?array $allowedRanges,
    ) {
        // The options hold the keys, the request key and the environment: kept outside the object's properties
        Hidden::set($this, 'options', $options);
        $logger = $options['logger'] ?? null;
        $this->logger = $logger instanceof LoggerInterface ? $logger : new ErrorLogLogger();
    }

    /** @return Options */
    private function options(): array
    {
        /** @var Options $options */
        $options = Hidden::get($this, 'options') ?? [];

        return $options;
    }

    /** What a dump shows: key IDs and where they came from, never a key. @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['status' => $this->status()];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }

    // MAKING THE SIGNER

    /**
     * Makes the signer from the options, the settings file and the environment. Returns null when signing is off:
     * no keys anywhere, or `enabled => false`. Throws {@see SigningConfigurationException} for a set-up that can't
     * work. Keys come from one place only, the first that has any: the options, the settings file's `keys`, the
     * environment (`CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY`).
     *
     * @param Options $options
     */
    public static function create(#[\SensitiveParameter] array $options = []): ?self
    {
        try {
            return self::make($options);
        } catch (MissingExtensionException $e) {
            throw new SigningConfigurationException('signing_unavailable', $e->getMessage(), $e);
        }
    }

    /**
     * Checks everything that can be checked without the network: key text and slots, the settings file, the
     * request key, the address list. Returns false when signing is off.
     *
     * @param Options $options
     */
    public static function checkOptions(#[\SensitiveParameter] array $options = []): bool
    {
        try {
            if (false === ($options['enabled'] ?? true)) {
                return false;
            }
            $loaded = self::load($options);
            if (null === $loaded) {
                return false;
            }
            foreach ($loaded['slots'] as $role => $inputs) {
                foreach ($inputs as $input) {
                    self::localKey($input, $role);
                }
            }
            self::ranges($options);
            self::checkRequestKey($options);
            self::approvalReady($loaded['rules'], $options);

            return true;
        } catch (MissingExtensionException $e) {
            throw new SigningConfigurationException('signing_unavailable', $e->getMessage(), $e);
        }
    }

    /** @param Options $options */
    private static function make(#[\SensitiveParameter] array $options): ?self
    {
        if (false === ($options['enabled'] ?? true)) {
            return null;
        }
        $loaded = self::load($options);
        if (null === $loaded) {
            return null;
        }
        $allowed = self::ranges($options);
        self::checkRequestKey($options);
        self::approvalReady($loaded['rules'], $options);
        $slots = ['live' => [], 'backup' => [], 'test' => []];
        foreach ($loaded['slots'] as $role => $inputs) {
            foreach ($inputs as $input) {
                $key = self::localKey($input, $role) ?? self::vaultKey(\is_string($input) ? $input : '', $role, $options);
                $id = $key->publicKey()->keyId;
                foreach ($slots[$role] as $item) {
                    if ($item->publicKey()->keyId === $id) {
                        continue 2;
                    }
                }
                $listed = $loaded['rules']->publicKeys;
                if ([] !== $listed && [] === array_filter($listed, static fn(PublicKey $item): bool => $item->keyId === $id)) {
                    throw new SigningConfigurationException('signing_key_not_listed', 'signing.' . self::SLOT_NAME[$role] . ": key {$id} isn't one of \"public_keys\" in the signing settings");
                }
                $slots[$role][] = $key;
            }
        }

        return new self($slots, $loaded['rules'], $loaded['keysFrom'], $loaded['rulesName'], $options, $allowed);
    }

    /** @param Options $options */
    private static function vaultKey(string $reference, string $role, array $options): SigningKey
    {
        try {
            $resolver = $options['vault'] ?? null;
            if (\is_callable($resolver)) {
                $key = $resolver($reference, $role);
            } else {
                $http = $options['http'] ?? null;
                if (!$http instanceof Http) {
                    throw new \RuntimeException('no HTTP client was given for the key vault');
                }
                $key = (new Vault\Resolver($http, self::env($options), self::clock($options), self::fileReader($options)))->resolve($reference, $role);
            }
            if (!$key instanceof SigningKey) {
                throw new \RuntimeException('the key vault resolver returned no key');
            }

            return $key;
        } catch (SigningConfigurationException|MissingExtensionException $e) {
            throw $e;
        } catch (\Throwable $e) {
            throw new SigningConfigurationException('signing_vault_unavailable', 'signing.' . self::SLOT_NAME[$role] . ": the key vault key can't be used: " . $e->getMessage(), $e);
        }
    }

    /**
     * @param Options $options
     *
     * @return array<string, string>
     */
    public static function env(array $options): array
    {
        $env = $options['env'] ?? null;
        if (\is_array($env)) {
            return array_filter($env, static fn(mixed $value, mixed $key): bool => \is_string($key) && \is_string($value), \ARRAY_FILTER_USE_BOTH);
        }
        $out = [];
        foreach ([$_ENV, getenv()] as $source) {
            foreach ($source as $name => $value) {
                if (\is_string($name) && \is_string($value)) {
                    $out[$name] = $value;
                }
            }
        }

        return $out;
    }

    /**
     * @param Options $options
     *
     * @return \Closure(): int
     */
    private static function clock(array $options): \Closure
    {
        $now = $options['now'] ?? null;
        if (\is_callable($now)) {
            return static function () use ($now): int {
                $value = $now();

                return \is_int($value) ? $value : (int) (is_numeric($value) ? $value : 0);
            };
        }

        return static fn(): int => (int) floor(microtime(true) * 1000);
    }

    /**
     * @param Options $options
     *
     * @return \Closure(string): string
     */
    private static function fileReader(array $options): \Closure
    {
        $read = $options['readFile'] ?? null;
        if (\is_callable($read)) {
            return static function (string $path) use ($read): string {
                $text = $read($path);

                return \is_string($text) ? $text : throw new \RuntimeException("can't read {$path}");
            };
        }

        return static function (string $path): string {
            $text = is_file($path) ? @file_get_contents($path) : false;
            if (false === $text) {
                throw new \RuntimeException("can't read {$path}");
            }

            return $text;
        };
    }

    /**
     * @return list<string|SigningKey>
     */
    private static function slot(#[\SensitiveParameter] mixed $value, string $name): array
    {
        if (null === $value) {
            return [];
        }
        $items = \is_array($value) ? array_values($value) : [$value];
        $out = [];
        foreach ($items as $item) {
            if (!\is_string($item) && !$item instanceof SigningKey) {
                throw new SigningConfigurationException('signing_key_invalid', "signing.{$name}: give a secret key, a key vault reference or a list of them");
            }
            $out[] = $item;
        }

        return $out;
    }

    /** @return list<string> */
    private static function fromEnv(#[\SensitiveParameter] ?string $value): array
    {
        return array_values(array_filter(preg_split('/[\s,]+/', $value ?? '') ?: [], static fn(string $item): bool => '' !== $item));
    }

    /**
     * @param Options $options
     *
     * @return array{rules: Rules, name: string}
     */
    private static function readRules(array $options): array
    {
        $given = $options['rules'] ?? null;
        try {
            if ($given instanceof Rules) {
                return ['rules' => $given, 'name' => 'built-in' === $given->source ? 'built-in' : 'code'];
            }
            if (\is_array($given)) {
                /** @var array<string, mixed> $given */
                return ['rules' => RulesFile::load($given), 'name' => 'code'];
            }
            $path = \is_string($given) ? $given : (self::env($options)['CLIKGATE_SIGNING_RULES'] ?? null);
            if (null === $path || '' === $path) {
                return ['rules' => RulesFile::defaults(), 'name' => 'built-in'];
            }
            try {
                $text = self::fileReader($options)($path);
            } catch (\Throwable) {
                throw new SigningConfigurationException('signing_rules_invalid', "The signing settings file can't be read: {$path}");
            }

            return ['rules' => RulesFile::parse($text), 'name' => $path];
        } catch (RulesException $e) {
            throw new SigningConfigurationException('signing_rules_invalid', $e->getMessage(), $e);
        }
    }

    /**
     * @param Options $options
     *
     * @return array{slots: array{live: list<string|SigningKey>, backup: list<string|SigningKey>, test: list<string|SigningKey>}, keysFrom: string, rules: Rules, rulesName: string}|null
     */
    private static function load(#[\SensitiveParameter] array $options): ?array
    {
        $env = self::env($options);
        $inCode = \array_key_exists('key', $options) || \array_key_exists('backupKey', $options) || \array_key_exists('testKey', $options);
        $fromEnv = ['live' => self::fromEnv($env['CLIKGATE_SIGNING_KEY'] ?? null), 'backup' => self::fromEnv($env['CLIKGATE_SIGNING_BACKUP_KEY'] ?? null), 'test' => self::fromEnv($env['CLIKGATE_SIGNING_TEST_KEY'] ?? null)];
        $rulesGiven = null !== ($options['rules'] ?? null) || '' !== ($env['CLIKGATE_SIGNING_RULES'] ?? '');
        // Nothing set anywhere: signing is off, and nothing else is loaded
        if (!$inCode && !$rulesGiven && [] === [...$fromEnv['live'], ...$fromEnv['backup'], ...$fromEnv['test']]) {
            return null;
        }
        ['rules' => $rules, 'name' => $name] = self::readRules($options);
        // First match wins, and sources are never mixed: keys in code, then the settings file's, then the environment's
        if ($inCode) {
            $slots = ['live' => self::slot($options['key'] ?? null, 'key'), 'backup' => self::slot($options['backupKey'] ?? null, 'backup_key'), 'test' => self::slot($options['testKey'] ?? null, 'test_key')];
            $keysFrom = 'code';
        } elseif (null !== $rules->keys && \count($rules->keys['live']) + \count($rules->keys['backup']) + \count($rules->keys['test']) > 0) {
            $slots = $rules->keys;
            $keysFrom = 'the settings file';
        } else {
            $slots = $fromEnv;
            $keysFrom = 'the environment';
        }
        if (\count($slots['live']) + \count($slots['backup']) + \count($slots['test']) === 0) {
            return null;
        }

        return ['slots' => $slots, 'keysFrom' => $keysFrom, 'rules' => $rules, 'rulesName' => $name];
    }

    public static function isVaultReference(string $value): bool
    {
        return 1 === preg_match('/^(gcp-kms|aws-kms|azure-kv):\/\//', $value);
    }

    private static function localKey(#[\SensitiveParameter] string|SigningKey $input, string $slot): ?SigningKey
    {
        if ($input instanceof SigningKey) {
            $role = $input->publicKey()->role;
            if (!\in_array($role, self::SLOT_ROLES[$slot], true)) {
                throw new SigningConfigurationException('signing_key_wrong_slot', 'signing.' . self::SLOT_NAME[$slot] . " holds a {$role} key. It takes " . implode(' or ', self::SLOT_ROLES[$slot]) . ' keys');
            }

            return $input;
        }
        if (self::isVaultReference($input)) {
            return null;
        }
        try {
            $secret = Keys::parseSecretKey(Text::jsTrim($input));
        } catch (KeyException $e) {
            // The key's own text never reaches the message
            throw new SigningConfigurationException('signing_key_invalid', 'signing.' . self::SLOT_NAME[$slot] . ': ' . $e->getMessage());
        }
        if (!\in_array($secret->role, self::SLOT_ROLES[$slot], true)) {
            throw new SigningConfigurationException(
                'signing_key_wrong_slot',
                'signing.' . self::SLOT_NAME[$slot] . " holds a {$secret->role} key (cgsk_{$secret->role}_). It takes " . implode(' or ', array_map(static fn(string $role): string => "cgsk_{$role}_", self::SLOT_ROLES[$slot])) . ' keys',
            );
        }

        return Keys::localSigningKey($secret);
    }

    /**
     * @param Options $options
     *
     * @return list<array{address: string, bits: int}>|null
     */
    private static function ranges(array $options): ?array
    {
        $given = $options['allowedIps'] ?? null;
        $list = \is_array($given) ? array_values($given) : (\is_string($given) ? self::fromEnv($given) : self::fromEnv(self::env($options)['CLIKGATE_SIGNING_ALLOWED_IPS'] ?? null));
        if ([] === $list) {
            return null;
        }
        $out = [];
        foreach ($list as $item) {
            $range = \is_string($item) ? Request::readAddressRange($item) : null;
            if (null === $range) {
                $shown = \is_string($item) ? $item : get_debug_type($item);
                throw new SigningConfigurationException('signing_allowed_ips_invalid', "signing.allowed_ips: \"{$shown}\" isn't an address or a range such as 203.0.113.0/24");
            }
            $out[] = $range;
        }

        return $out;
    }

    /** @param Options $options */
    private static function requestKeyOf(array $options): ?string
    {
        $key = $options['requestKey'] ?? (self::env($options)['CLIKGATE_SIGNING_REQUEST_KEY'] ?? null);

        return \is_string($key) && '' !== $key ? $key : null;
    }

    /** @param Options $options */
    private static function checkRequestKey(array $options): void
    {
        $key = $options['requestKey'] ?? (self::env($options)['CLIKGATE_SIGNING_REQUEST_KEY'] ?? null);
        if (null !== $key && '' !== $key && (!\is_string($key) || 1 !== preg_match('/^cgrk_[a-z2-7]{52}$/D', $key))) {
            throw new SigningConfigurationException('signing_request_key_invalid', 'signing.request_key must be the request key from Settings › Signing (it starts with cgrk_)');
        }
    }

    /** @param Options $options */
    private static function approvalReady(Rules $rules, array $options): void
    {
        if ('approval' === $rules->mode && !\is_callable($options['approve'] ?? null) && null === $rules->webhook && null === $rules->links) {
            throw new SigningConfigurationException(
                'signing_approval_not_set_up',
                'Approval mode needs a way to ask your people: signing.approve in code, or "approval.webhook" or "approval.links" in the signing settings',
            );
        }
    }

    // THE SIGNER

    /** Seconds since 1970, from the clock the signer was given. */
    public function nowSeconds(): int
    {
        return intdiv(self::clock($this->options())(), 1000);
    }

    public function requestKey(): ?string
    {
        return self::requestKeyOf($this->options());
    }

    public function trustedProxies(): int
    {
        $value = $this->options()['trustedProxies'] ?? (self::env($this->options())['CLIKGATE_SIGNING_TRUSTED_PROXIES'] ?? 0);

        return is_numeric($value) ? max(0, (int) $value) : 0;
    }

    public function logger(): LoggerInterface
    {
        return $this->logger;
    }

    /**
     * Every key loaded, once each.
     *
     * @return list<PublicKey>
     */
    public function publicKeys(): array
    {
        $seen = [];
        $out = [];
        foreach (['live', 'backup', 'test'] as $role) {
            foreach ($this->slots[$role] as $key) {
                $public = $key->publicKey();
                if (!isset($seen[$public->keyId])) {
                    $seen[$public->keyId] = true;
                    $out[] = $public;
                }
            }
        }

        return $out;
    }

    /**
     * The keys a document of this mode is signed with: every main key that isn't revoked, then the backup key.
     *
     * @return list<SigningKey>
     */
    public function signingKeys(string $mode): array
    {
        if ('test' === $mode) {
            return $this->slots['test'];
        }
        $out = [];
        $seen = [];
        foreach ([...$this->slots['live'], ...$this->slots['backup']] as $key) {
            $id = $key->publicKey()->keyId;
            if (!isset($this->revoked[$id]) && !isset($seen[$id])) {
                $seen[$id] = true;
                $out[] = $key;
            }
        }

        return $out;
    }

    /**
     * Notes key IDs Clikgate says are revoked. Only this signer's own main keys are affected: it stops signing
     * with them and uses the backup key if it has one.
     *
     * @param list<string> $keyIds
     */
    public function noteRevoked(array $keyIds): void
    {
        foreach ($keyIds as $id) {
            $mine = false;
            foreach ($this->slots['live'] as $key) {
                if ($key->publicKey()->keyId === $id && 'live' === $key->publicKey()->role) {
                    $mine = true;
                }
            }
            if ($mine && !isset($this->revoked[$id])) {
                $this->revoked[$id] = true;
                $backup = [] !== $this->signingKeys('live');
                $this->logger->warning(
                    $backup
                        ? "Clikgate signing: key {$id} is revoked; Live messages are now signed with the backup key"
                        : "Clikgate signing: key {$id} is revoked and no other live key is loaded. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) on this server",
                    ['clikgate_code' => 'signing_key_revoked'],
                );
            }
        }
    }

    /**
     * What is loaded: keys (by key ID), where they came from, the mode and the rules. Never a key.
     *
     * @return array{keys: list<array{key_id: string, role: string, algorithm: string, source: string, revoked: bool}>, keys_from: string, mode: string, rules: string, rules_digest: string}
     */
    public function status(): array
    {
        $keys = [];
        foreach (['live', 'backup', 'test'] as $role) {
            foreach ($this->slots[$role] as $key) {
                $public = $key->publicKey();
                $keys[] = ['key_id' => $public->keyId, 'role' => $public->role, 'algorithm' => $public->algorithm, 'source' => $key->source(), 'revoked' => isset($this->revoked[$public->keyId])];
            }
        }

        return ['keys' => $keys, 'keys_from' => $this->keysFrom, 'mode' => $this->rules->mode, 'rules' => $this->rulesName, 'rules_digest' => $this->rules->source];
    }

    /**
     * The start-up line: signing is on, which keys (by key ID, never the key) and which rules. `$transport` says
     * how requests arrive: `outgoing connection`, `signing route`.
     */
    public function startupLine(?string $transport = null): string
    {
        $part = function (string $role): string {
            $keys = $this->slots[$role];
            if ([] === $keys) {
                return "no {$role} key";
            }

            return implode(', ', array_map(static fn(SigningKey $key): string => "{$role} key {$key->publicKey()->keyId} ({$key->source()})", $keys));
        };
        $line = "Clikgate signing is on: {$part('live')}, {$part('backup')}, {$part('test')}; keys from {$this->keysFrom}; rules {$this->rulesName}; mode {$this->rules->mode}";

        return null === $transport ? $line : "{$line}; {$transport}";
    }

    /** Logs the start-up line (and, in automatic mode, its warning). Called once by whatever starts the signer. */
    public function announce(?string $transport = null): void
    {
        $this->logger->info($this->startupLine($transport), ['clikgate_code' => 'signing_on']);
        if ('automatic' === $this->rules->mode) {
            $this->logger->warning(self::AUTOMATIC_WARNING, ['clikgate_code' => 'signing_automatic_mode']);
        }
    }

    /** @return array{core: string, sdk: string, mode: string, rules: string} */
    public function info(): array
    {
        $sdk = $this->options()['sdk'] ?? null;

        return ['core' => self::VERSION, 'sdk' => \is_string($sdk) ? $sdk : 'clikgate-signing/' . self::VERSION, 'mode' => $this->rules->mode, 'rules' => $this->rules->source];
    }

    /**
     * @param list<Reason> $found
     *
     * @return array<string, mixed>
     */
    private function refused(string $id, array $found): array
    {
        return ['protocol' => 1, 'id' => $id, 'status' => 'refused', 'reasons' => \array_slice($found, 0, Reasons::MAX_REASONS), 'signer' => $this->info()];
    }

    /** @param array<string, mixed> $response */
    private function record(?SigningRequest $request, array $response): void
    {
        $keyIds = [];
        if ('signed' === $response['status'] && \is_array($response['signatures'] ?? null)) {
            foreach ($response['signatures'] as $list) {
                foreach (\is_array($list) ? $list : [] as $signature) {
                    $kid = \is_array($signature) ? ($signature['kid'] ?? null) : null;
                    if (\is_string($kid) && !\in_array($kid, $keyIds, true)) {
                        $keyIds[] = $kid;
                    }
                }
            }
        }
        $codes = [];
        if ('refused' === $response['status'] && \is_array($response['reasons'] ?? null)) {
            foreach ($response['reasons'] as $reason) {
                $code = \is_array($reason) ? ($reason['code'] ?? '') : '';
                $codes[] = \is_string($code) ? $code : '';
            }
        }
        $record = [
            'request_id' => \is_string($response['id'] ?? null) ? $response['id'] : '',
            'status' => \is_string($response['status'] ?? null) ? $response['status'] : '',
            'purpose' => null === $request ? '' : $request->purpose,
            'mode' => null === $request ? '' : $request->mode,
            'organization_id' => null === $request ? '' : $request->organizationId,
            'publisher' => null === $request ? '' : ($request->publisher['email'] ?? ('api_key:' . ($request->publisher['api_key_prefix'] ?? ''))),
            'reason_codes' => $codes,
            'key_ids' => $keyIds,
            'documents' => null === $request ? 0 : \count($request->documents),
        ];
        $this->logger->debug("Clikgate signing: request {$record['request_id']} {$record['status']}", $record + ['clikgate_code' => 'signing_decision']);
        $callback = $this->options()['onDecision'] ?? null;
        if (\is_callable($callback)) {
            try {
                $callback($record);
            } catch (\Throwable) {
                $this->logger->error('Clikgate signing: the onDecision callback threw', ['clikgate_code' => 'signing_on_decision_failed']);
            }
        }
    }

    private function publisherAllowed(SigningRequest $request): bool
    {
        $emailDomains = $this->rules->emailDomains;
        $roles = $this->rules->roles;
        $publisher = $request->publisher;
        if ('api_key' === $publisher['type']) {
            return null === $roles || \in_array('api_key', $roles, true);
        }
        if (null !== $roles && !\in_array($publisher['role'] ?? '', $roles, true)) {
            return false;
        }
        if (null !== $emailDomains) {
            $email = strtolower($publisher['email'] ?? '');
            $at = strrpos($email, '@');

            return \in_array(false === $at ? $email : substr($email, $at + 1), $emailDomains, true);
        }

        return true;
    }

    private function withinLimit(int $nowSeconds): bool
    {
        $limit = $this->rules->requestsPerHour;
        if (0 === $limit) {
            return true;
        }
        while ([] !== $this->recent && $this->recent[0] <= $nowSeconds - 3600) {
            array_shift($this->recent);
        }
        if (\count($this->recent) >= $limit) {
            return false;
        }
        $this->recent[] = $nowSeconds;

        return true;
    }

    /**
     * @param array{code: string, path?: string, detail?: string} $problem
     *
     * @return Reason
     */
    private static function problem(array $problem, int $index): array
    {
        $where = isset($problem['path']) ? ['document' => $index, 'path' => $problem['path']] : ['document' => $index];

        return match ($problem['code']) {
            'not_canonical' => Reasons::notCanonical($where),
            'unsupported_document' => Reasons::unsupportedDocument($where),
            default => Reasons::invalidDocument($where),
        };
    }

    /**
     * Decides one signing request: checks it, applies the rules and, in approval mode, the approval; then signs
     * every document with every key for its mode, or says why not. Never throws for anything in the request;
     * throws {@see SigningUnavailableException} only when a key couldn't sign.
     *
     * @return array<string, mixed> the answer: `status` is `signed`, `refused` or `held`
     */
    public function handle(mixed $value): array
    {
        $read = Request::read($value);
        if (!$read['ok']) {
            $response = $this->refused($read['id'], [$read['reason']]);
            $this->record(null, $response);

            return $response;
        }
        $response = $this->decide($read['request']);
        $this->record($read['request'], $response);

        return $response;
    }

    /** @return array<string, mixed> */
    private function decide(SigningRequest $request): array
    {
        $now = $this->nowSeconds();
        $enforce = 'automatic' !== $this->rules->mode;
        if ($request->expiresAt < $now) {
            return $this->refused($request->id, [Reasons::requestExpired()]);
        }
        if (null !== $this->rules->organization && $request->organizationId !== $this->rules->organization) {
            return $this->refused($request->id, [Reasons::organizationMismatch()]);
        }
        if ($enforce && 'setup_check' !== $request->purpose && !$this->publisherAllowed($request)) {
            return $this->refused($request->id, [Reasons::publisherNotAllowed()]);
        }
        if (!$this->withinLimit($now)) {
            return $this->refused($request->id, [Reasons::rateLimited()]);
        }

        $found = [];
        $purpose = 'setup_check' === $request->purpose ? 'setup-check' : 'inapp-message';
        if ('setup_check' === $request->purpose) {
            if (1 !== \count($request->documents)) {
                return $this->refused($request->id, [Reasons::invalidRequest()]);
            }
            $check = Documents::readSetupCheck($request->documents[0]);
            if (!$check['ok']) {
                $found[] = self::problem($check['problem'], 0);
            } elseif ($check['document']->get('org') !== $request->organizationId) {
                $found[] = Reasons::organizationMismatch(['document' => 0, 'path' => '/org']);
            } elseif ($check['document']->get('mode') !== $request->mode) {
                $found[] = Reasons::modeMismatch(['document' => 0, 'path' => '/mode']);
            }
        } else {
            foreach ($request->documents as $index => $text) {
                $document = Documents::readMessageDocument($text);
                if (!$document['ok']) {
                    // A setup check where a message belongs is a request that doesn't hold together
                    $found[] = 'setup_check' === Documents::documentType($text) ? Reasons::invalidDocument(['document' => $index, 'path' => '/type']) : self::problem($document['problem'], $index);
                    continue;
                }
                $d = $document['document'];
                $notAfter = $d->get('not_after');
                if ($d->get('org') !== $request->organizationId) {
                    $found[] = Reasons::organizationMismatch(['document' => $index, 'path' => '/org']);
                } elseif ($d->get('mode') !== $request->mode) {
                    $found[] = Reasons::modeMismatch(['document' => $index, 'path' => '/mode']);
                } elseif ($d->get('preview') !== ('preview' === $request->purpose)) {
                    $found[] = Reasons::invalidDocument(['document' => $index, 'path' => '/preview']);
                } elseif (\is_int($notAfter) && $notAfter <= $now) {
                    $found[] = Reasons::alreadyEnded(['document' => $index, 'path' => '/not_after']);
                } else {
                    foreach (MessageCheck::check($d, $this->rules, $index, $enforce) as $reason) {
                        $found[] = $reason;
                    }
                }
            }
        }
        if ([] !== $found) {
            return $this->refused($request->id, $found);
        }

        $keys = $this->signingKeys($request->mode);
        if ([] === $keys) {
            $revoked = false;
            if ('live' === $request->mode) {
                foreach ($this->slots['live'] as $key) {
                    if (isset($this->revoked[$key->publicKey()->keyId])) {
                        $revoked = true;
                    }
                }
            }

            return $this->refused($request->id, [$revoked ? Reasons::signingKeyRevoked() : Reasons::noKeyForMode($request->mode)]);
        }

        if ('approval' === $this->rules->mode && 'setup_check' !== $request->purpose && ('live' === $request->mode || $this->rules->approvalTestMessages)) {
            $approve = $this->options()['approve'] ?? null;
            $http = $this->options()['http'] ?? null;
            $outcome = Approval::step(new ApprovalContext(
                $request,
                Documents::documentsDigest($request->documents),
                $keys,
                $now,
                $this->rules->approvalTimeoutHours,
                \is_callable($approve) ? $approve : null,
                $this->rules->webhook,
                $this->rules->links,
                self::env($this->options()),
                $http instanceof Http ? $http : new NoHttp(),
                fn(string $code, string $message) => $this->logger->warning("Clikgate signing: {$message}", ['clikgate_code' => $code]),
            ));
            if ('refused' === $outcome['outcome']) {
                return $this->refused($request->id, [Reasons::refusedByApprover()]);
            }
            if ('timed_out' === $outcome['outcome']) {
                return $this->refused($request->id, [Reasons::approvalTimedOut()]);
            }
            if ('held' === $outcome['outcome']) {
                return [
                    'protocol' => 1,
                    'id' => $request->id,
                    'status' => 'held',
                    'hold' => ['code' => 'waiting_for_approval', 'message' => "Waiting for approval in your organisation's system", 'retry_after' => $outcome['retryAfter'] ?? 30],
                    'signer_state' => $outcome['state'] ?? '',
                    'signer' => $this->info(),
                ];
            }
        }

        $signatures = [];
        try {
            foreach ($request->documents as $text) {
                $forDocument = [];
                foreach ($keys as $key) {
                    $forDocument[] = Signatures::signDocument($key, $purpose, $text);
                }
                $signatures[] = $forDocument;
            }
        } catch (MissingExtensionException $e) {
            throw new SigningUnavailableException($e->getMessage(), 0, $e);
        } catch (\Throwable $e) {
            // The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is tried again
            $this->logger->error("Clikgate signing: request {$request->id} could not be signed: {$e->getMessage()}", ['clikgate_code' => 'signing_failed', 'request_id' => $request->id]);

            throw new SigningUnavailableException($e->getMessage(), 0, $e);
        }

        return ['protocol' => 1, 'id' => $request->id, 'status' => 'signed', 'signatures' => $signatures, 'signer' => $this->info()];
    }

    /**
     * Revokes the main key: makes a revocation notice for it, signed with the backup key, and from then on signs
     * Live messages with the backup key in this process. The notice must reach Clikgate; the other servers need
     * the backup key in their `key` slot. This can't be undone.
     *
     * @return array{signed: string, signatures: list<array{kid: string, sig: string}>, revoked_kid: string}
     */
    public function revoke(string $which, ?string $organization = null): array
    {
        if ('live' !== $which) {
            throw new SigningConfigurationException('signing_key_invalid', "Only the main key can be revoked: revoke('live')");
        }
        $org = $organization ?? $this->rules->organization;
        if (null === $org) {
            throw new SigningConfigurationException('signing_rules_invalid', 'Give your organisation ID: revoke(\'live\', \'org_…\'), or set "organization" in the signing settings');
        }
        $backup = $this->slots['backup'][0] ?? null;
        if (null === $backup) {
            throw new SigningConfigurationException('signing_no_keys', 'Revoking needs the backup key: set CLIKGATE_SIGNING_BACKUP_KEY (or signing.backup_key) where you run this');
        }
        $target = null;
        foreach ($this->slots['live'] as $key) {
            if ('live' === $key->publicKey()->role && !isset($this->revoked[$key->publicKey()->keyId])) {
                $target = $key;
                break;
            }
        }
        if (null === $target) {
            throw new SigningConfigurationException('signing_no_keys', 'There is no main key loaded here to revoke');
        }
        $targetId = $target->publicKey()->keyId;
        $signed = Documents::writeRevocationNotice($org, $targetId, $this->nowSeconds());
        $signatures = [Signatures::signDocument($backup, 'revocation', $signed)];
        $this->revoked[$targetId] = true;
        $this->logger->warning(
            "Clikgate signing: key {$targetId} is revoked. Live messages are now signed with the backup key {$backup->publicKey()->keyId}. On every signing server, put the backup key in CLIKGATE_SIGNING_KEY (or signing.key)",
            ['clikgate_code' => 'signing_key_revoked'],
        );

        return ['signed' => $signed, 'signatures' => $signatures, 'revoked_kid' => $targetId];
    }
}
