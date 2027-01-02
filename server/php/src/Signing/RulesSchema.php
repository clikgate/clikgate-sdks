<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The one schema of the settings file: every setting it knows, its type and its default.
 *
 * @internal
 */
final class RulesSchema
{
    private const VAULT_REFERENCE = '/^(gcp-kms|aws-kms|azure-kv):\/\/[\x21-\x7e]+$/D';
    private const TRANSLATION_KEY = '/^[A-Za-z0-9_.-]{1,120}\*?$/D';
    private const LANGUAGE = '/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/D';
    private const PARAMETER = '/^[A-Za-z0-9._~-]{1,100}$/D';
    private const ENV_NAME = '/^[A-Z][A-Z0-9_]{0,99}$/D';

    /**
     * @param array<string, mixed> $node
     */
    private function __construct(private readonly array $node, private readonly string $where) {}

    private function name(string $key): string
    {
        return '' === $this->where ? $key : "{$this->where}.{$key}";
    }

    /**
     * The settings of a mapping. Every setting must be one of `$known`.
     *
     * @param array<string, mixed> $node
     * @param list<string>         $known
     */
    private static function map(array $node, string $where, array $known): self
    {
        if ('map' !== $node['kind']) {
            throw new RulesException("\"{$where}\" must be a group of settings", self::line($node));
        }
        foreach (self::entries($node) as $key => $child) {
            $key = (string) $key;
            if (!\in_array($key, $known, true)) {
                $near = null;
                $squeezed = Bytes::asciiLower(str_replace(['_', '-'], '', $key));
                foreach ($known as $item) {
                    if (str_replace('_', '', $item) === $squeezed) {
                        $near = $item;
                        break;
                    }
                }
                $full = '' === $where ? $key : "{$where}.{$key}";
                $line = self::line($child);
                throw new RulesException("unknown setting \"{$full}\"" . (null === $near ? '' : " (did you mean \"{$near}\"?)"), 0 !== $line ? $line : self::line($node));
            }
        }

        return new self($node, $where);
    }

    /**
     * @param array<string, mixed> $node
     *
     * @return array<array-key, array<string, mixed>>
     */
    private static function entries(array $node): array
    {
        /** @var array<array-key, array<string, mixed>> */
        return \is_array($node['entries'] ?? null) ? $node['entries'] : [];
    }

    /** @param array<string, mixed> $node */
    private static function line(array $node): int
    {
        return \is_int($node['line'] ?? null) ? $node['line'] : 0;
    }

    /** @return array<string, mixed>|null */
    private function get(string $key): ?array
    {
        if ('map' !== $this->node['kind']) {
            return null;
        }

        return self::entries($this->node)[$key] ?? null;
    }

    /** @return array{value: string, line: int}|null */
    private function text(string $key): ?array
    {
        $node = $this->get($key);
        if (null === $node) {
            return null;
        }
        if ('scalar' !== $node['kind'] || !\is_string($node['value'] ?? null)) {
            throw new RulesException("\"{$this->name($key)}\" must be a single value", self::line($node));
        }

        return ['value' => $node['value'], 'line' => self::line($node)];
    }

    /** @param list<string> $values */
    private function oneOf(string $key, array $values, string $fallback): string
    {
        $found = $this->text($key);
        if (null === $found) {
            return $fallback;
        }
        if (!\in_array($found['value'], $values, true)) {
            throw new RulesException("\"{$this->name($key)}\" must be one of: " . implode(', ', $values), $found['line']);
        }

        return $found['value'];
    }

    private function flag(string $key, bool $fallback): bool
    {
        $found = $this->text($key);
        if (null === $found) {
            return $fallback;
        }
        if ('true' !== $found['value'] && 'false' !== $found['value']) {
            throw new RulesException("\"{$this->name($key)}\" must be true or false", $found['line']);
        }

        return 'true' === $found['value'];
    }

    private function whole(string $key, int $low, int $high, int $fallback): int
    {
        $found = $this->text($key);
        if (null === $found) {
            return $fallback;
        }
        $value = 1 === preg_match('/^(0|[1-9][0-9]{0,8})$/D', $found['value']) ? (int) $found['value'] : null;
        if (null === $value || $value < $low || $value > $high) {
            throw new RulesException("\"{$this->name($key)}\" must be a whole number from {$low} to {$high}", $found['line']);
        }

        return $value;
    }

    /**
     * A list of values; a single value counts as a list of one. Each is checked and converted by `$each`.
     *
     * @template T
     *
     * @param callable(string, int, string): T $each
     *
     * @return list<T>|null
     */
    private function list(string $key, callable $each): ?array
    {
        $node = $this->get($key);
        if (null === $node) {
            return null;
        }
        if ('list' === $node['kind']) {
            /** @var list<array<string, mixed>> $items */
            $items = \is_array($node['items'] ?? null) ? $node['items'] : [];
        } elseif ('scalar' === $node['kind']) {
            $items = [$node];
        } else {
            throw new RulesException("\"{$this->name($key)}\" must be a list", self::line($node));
        }
        $out = [];
        foreach ($items as $item) {
            if ('scalar' !== $item['kind'] || !\is_string($item['value'] ?? null)) {
                throw new RulesException("\"{$this->name($key)}\" must be a list of plain values", self::line($item));
            }
            $out[] = $each($item['value'], self::line($item), $this->name($key));
        }

        return $out;
    }

    /** @param list<string> $known */
    private function group(string $key, array $known): ?self
    {
        $node = $this->get($key);

        return null === $node ? null : self::map($node, $this->name($key), $known);
    }

    /** An entry of a word list: 1 to 200 code points, and not only spaces and tabs. */
    private static function words(string $value, int $line, string $name): string
    {
        if ('' === Bytes::trimSpaces($value) || Bytes::codePointLength($value) > 200) {
            throw new RulesException("\"{$name}\" entries are 1 to 200 characters", $line);
        }

        return $value;
    }

    private static function httpsUrl(string $value, int $line, string $name): string
    {
        // The core's own address reader, so every SDK accepts and refuses the same addresses
        if (!Address::readServiceAddress($value)['ok']) {
            throw new RulesException("\"{$name}\" must be an https address: a host name, an optional port and a path, without a user name", $line);
        }

        return $value;
    }

    /** @param array{value: string, line: int} $found */
    private static function envName(array $found, string $name): string
    {
        if (1 !== preg_match(self::ENV_NAME, $found['value'])) {
            throw new RulesException("\"{$name}\" must be the name of an environment variable (the secret itself never goes in this file)", $found['line']);
        }

        return $found['value'];
    }

    /**
     * @param array<string, mixed> $root
     */
    public static function build(array $root, string $source): Rules
    {
        $top = self::map($root, '', ['version', 'mode', 'organization', 'web', 'app', 'custom_actions', 'text', 'languages', 'publishers', 'approval', 'limits', 'delivery', 'keys', 'public_keys']);
        $version = $top->text('version');
        if (null !== $version && '1' !== $version['value']) {
            throw new RulesException('"version" must be 1; a newer file needs a newer Clikgate SDK', $version['line']);
        }
        $mode = $top->oneOf('mode', ['rules', 'approval', 'automatic'], 'rules');
        $organization = $top->text('organization');
        if (null !== $organization && 1 !== preg_match('/^[A-Za-z0-9_-]{1,64}$/D', $organization['value'])) {
            throw new RulesException('"organization" must be your organisation ID (org_…)', $organization['line']);
        }

        $web = $top->group('web', ['domains', 'link_domains', 'parameters']);
        $domainPattern = static function (string $value, int $line): array {
            $pattern = Address::readDomainPattern($value);
            if (null === $pattern) {
                throw new RulesException("\"{$value}\" isn't a domain: write it in lowercase, like payease.com or \"*.payease.com\" (punycode for other scripts)", $line);
            }
            if ($pattern['subdomains'] && Address::isSharedSuffix($pattern['host'])) {
                throw new RulesException("\"{$value}\" would cover every site under {$pattern['host']}, which anybody can get a name on. List the hosts themselves", $line);
            }

            return $pattern;
        };
        $listedLinkDomains = $web?->list('link_domains', $domainPattern);
        $linkDomains = $listedLinkDomains ?? [];
        $domains = $web?->list('domains', static function (string $value, int $line) use ($domainPattern, $linkDomains, $listedLinkDomains): array {
            $pattern = $domainPattern($value, $line);
            // A wildcard covers hosts nobody named. One of them may be a host that Clikgate serves links on, so
            // whoever writes a wildcard says which those are, in the same file, even when the answer is none
            if ($pattern['subdomains'] && null === $listedLinkDomains) {
                throw new RulesException("\"{$value}\" allows every host under {$pattern['host']}. Say which of your domains Clikgate serves links on: add \"link_domains\" under \"web\" (link_domains: [] when there is none)", $line);
            }
            // Where a link on a Clikgate link domain leads is decided by Clikgate when it is opened
            if (Address::isClikgateLinkHost($pattern['host'])) {
                throw new RulesException("\"{$value}\" is a Clikgate link domain. Its links go into a message as Clikgate link buttons, whose destination is signed; it can't be an allowed web domain", $line);
            }
            // The same host can't be both. A wildcard may reach over a link domain: the link domain then wins
            foreach ($linkDomains as $item) {
                if ($item['host'] === $pattern['host'] && $item['subdomains'] === $pattern['subdomains']) {
                    throw new RulesException("\"{$value}\" is in \"web.link_domains\" too. A domain is either one whose pages you serve yourself or one that Clikgate serves links on", $line);
                }
            }

            return $pattern;
        }) ?? [];
        $webParameters = $web?->list('parameters', static function (string $value, int $line): string {
            if (1 !== preg_match(self::PARAMETER, $value)) {
                throw new RulesException("\"{$value}\" isn't a parameter name", $line);
            }

            return $value;
        }) ?? [];

        $app = $top->group('app', ['schemes', 'paths', 'other_paths']);
        $schemes = $app?->list('schemes', static function (string $value, int $line): string {
            if (1 !== preg_match('/^[a-z][a-z0-9+.-]{0,31}$/D', $value)) {
                throw new RulesException("\"{$value}\" isn't an app link scheme: write it like payease", $line);
            }
            if (\in_array($value, Data::UNSAFE_SCHEMES, true)) {
                throw new RulesException("\"{$value}\" can't be listed as your app's scheme", $line);
            }

            return $value;
        }) ?? [];
        $paths = $app?->list('paths', static function (string $value, int $line): array {
            $pattern = Address::readPathPattern($value);
            if (null === $pattern) {
                throw new RulesException("\"{$value}\" isn't an app path: write it like /wallet/fund?amount= or /offers/*", $line);
            }

            return $pattern;
        }) ?? [];
        $otherPaths = $app?->oneOf('other_paths', ['allow', 'refuse'], 'allow') ?? 'allow';

        $customActions = $top->list('custom_actions', static function (string $value, int $line): array {
            $pattern = Address::readActionPattern($value);
            if (null === $pattern) {
                throw new RulesException("\"{$value}\" isn't a custom action: write it like open_kyc or open_offer?offer_id=", $line);
            }

            return $pattern;
        }) ?? [];

        $text = $top->group('text', ['secret_requests', 'blocked_words', 'allowed_phrases', 'contact_details', 'placeholders', 'translation_keys']);
        $requests = $text?->group('secret_requests', ['languages', 'secret_words', 'request_words']);
        $requestLanguages = $requests?->list('languages', static function (string $value, int $line): string {
            if (!\in_array($value, Data::REQUEST_LANGUAGES, true)) {
                throw new RulesException("there are no built-in lists for \"{$value}\" (" . implode(', ', Data::REQUEST_LANGUAGES) . '): use "blocked_words" for other languages', $line);
            }

            return $value;
        }) ?? Data::REQUEST_LANGUAGES;
        $words = self::words(...);
        $secretWords = $requests?->list('secret_words', $words) ?? [];
        $requestWords = $requests?->list('request_words', $words) ?? [];
        $blockedList = $text?->list('blocked_words', $words) ?? [];
        $allowedPhrases = $text?->list('allowed_phrases', $words) ?? [];
        $contacts = $text?->list('contact_details', static function (string $value, int $line, string $name) use ($linkDomains): string {
            $entry = self::words($value, $line, $name);
            // A domain that Clikgate serves links on can't be allowed in text either: where a link on it leads is
            // decided when it is opened
            $host = Bytes::asciiLower(Bytes::trimSpaces($entry));
            $onLinkDomain = Address::isClikgateLinkHost($host);
            foreach ($linkDomains as $item) {
                $onLinkDomain = $onLinkDomain || Address::underDomain($host, $item['host']);
            }
            if (Address::isHost($host) && $onLinkDomain) {
                throw new RulesException("\"{$value}\" is a domain that Clikgate serves links on. A link on it goes into a message as a Clikgate link button, whose destination is signed; it can't be allowed in text", $line);
            }

            return $entry;
        }) ?? [];
        $placeholders = $text?->list('placeholders', static function (string $value, int $line): string {
            if (!\in_array($value, Data::PLACEHOLDERS, true)) {
                throw new RulesException("\"{$value}\" isn't a placeholder (" . implode(', ', Data::PLACEHOLDERS) . ')', $line);
            }

            return $value;
        }) ?? Data::PLACEHOLDERS;
        $translationKeys = $text?->list('translation_keys', static function (string $value, int $line): string {
            if (1 !== preg_match(self::TRANSLATION_KEY, $value)) {
                throw new RulesException("\"{$value}\" isn't a text key of your app: write it like onboarding.title, or onboarding.* for every key that starts so", $line);
            }

            return $value;
        }) ?? [];

        $languages = $top->list('languages', static function (string $value, int $line): string {
            if (1 !== preg_match(self::LANGUAGE, $value)) {
                throw new RulesException("\"{$value}\" isn't a language code: write it like en, yo or en-NG", $line);
            }

            return Bytes::asciiLower($value);
        });

        $publishers = $top->group('publishers', ['email_domains', 'roles']);
        $emailDomains = $publishers?->list('email_domains', static function (string $value, int $line): string {
            if (!Address::isHost($value)) {
                throw new RulesException("\"{$value}\" isn't an email domain: write it in lowercase, like payease.com", $line);
            }

            return $value;
        });
        $roles = $publishers?->list('roles', static function (string $value, int $line): string {
            if (1 !== preg_match('/^[a-z][a-z0-9_]{0,39}$/D', $value)) {
                throw new RulesException("\"{$value}\" isn't a role name", $line);
            }

            return $value;
        });

        $approval = $top->group('approval', ['test_messages', 'live_previews', 'renew_unchanged', 'withdrawals', 'timeout_hours', 'webhook', 'links']);
        $webhookGroup = $approval?->group('webhook', ['url', 'secret_env']);
        $linksGroup = $approval?->group('links', ['base_url', 'slack_webhook_env', 'notify_webhook', 'notify_secret_env', 'image_hosts', 'max_per_hour']);
        $required = static function (self $group, string $key, string $where): array {
            $found = $group->text($key);
            if (null === $found) {
                throw new RulesException("\"{$where}.{$key}\" is needed");
            }

            return $found;
        };
        $envName = self::envName(...);
        $webhook = null;
        if (null !== $webhookGroup) {
            $url = $required($webhookGroup, 'url', 'approval.webhook');
            $webhook = ['url' => self::httpsUrl($url['value'], $url['line'], 'approval.webhook.url'), 'secretEnv' => $envName($required($webhookGroup, 'secret_env', 'approval.webhook'), 'approval.webhook.secret_env')];
        }
        $links = null;
        if (null !== $linksGroup) {
            $base = $required($linksGroup, 'base_url', 'approval.links');
            $slack = $linksGroup->text('slack_webhook_env');
            $notify = $linksGroup->text('notify_webhook');
            $notifySecret = $linksGroup->text('notify_secret_env');
            if (null === $slack && null === $notify) {
                throw new RulesException('"approval.links" needs "slack_webhook_env" or "notify_webhook": where the links are sent');
            }
            if (null !== $notify && null === $notifySecret) {
                throw new RulesException('"approval.links.notify_webhook" needs "notify_secret_env": the variable that holds the secret its calls are signed with', $notify['line']);
            }
            $links = [
                'baseUrl' => self::httpsUrl($base['value'], $base['line'], 'approval.links.base_url'),
                'slackWebhookEnv' => null === $slack ? null : $envName($slack, 'approval.links.slack_webhook_env'),
                'notifyWebhook' => null === $notify ? null : self::httpsUrl($notify['value'], $notify['line'], 'approval.links.notify_webhook'),
                'notifySecretEnv' => null === $notifySecret ? null : $envName($notifySecret, 'approval.links.notify_secret_env'),
                'imageHosts' => $linksGroup->list('image_hosts', $domainPattern) ?? [],
                'maxPerHour' => $linksGroup->whole('max_per_hour', 1, 1000, 30),
            ];
        }
        if (null !== $webhook && null !== $links) {
            throw new RulesException('"approval" takes "webhook" or "links", not both');
        }

        $limits = $top->group('limits', ['requests_per_hour', 'withdrawals_per_hour', 'max_days', 'max_start_days']);
        $delivery = $top->group('delivery', ['max_per_day', 'max_per_week', 'max_overlays_per_session', 'allow_quiet_defaults_off']);

        $keysGroup = $top->group('keys', ['live', 'backup', 'test']);
        $reference = static function (string $value, int $line, string $name): string {
            if (str_starts_with($value, 'cgsk_')) {
                throw new RulesException("\"{$name}\" holds a secret key. Never put a secret key in this file: use the environment or your secrets manager, and replace this key", $line);
            }
            if (1 !== preg_match(self::VAULT_REFERENCE, $value)) {
                throw new RulesException("\"{$name}\" must be a key vault reference (gcp-kms://, aws-kms:// or azure-kv://)", $line);
            }

            return $value;
        };
        $keys = null === $keysGroup ? null : [
            'live' => $keysGroup->list('live', $reference) ?? [],
            'backup' => $keysGroup->list('backup', $reference) ?? [],
            'test' => $keysGroup->list('test', $reference) ?? [],
        ];
        $publicKeys = $top->list('public_keys', static function (string $value, int $line): PublicKey {
            try {
                return Keys::parsePublicKey($value);
            } catch (KeyException $e) {
                throw new RulesException('"public_keys": ' . $e->getMessage(), $line);
            }
        }) ?? [];

        $testMessages = $approval?->flag('test_messages', false) ?? false;
        $livePreviews = $approval?->flag('live_previews', true) ?? true;
        $renewUnchanged = $approval?->flag('renew_unchanged', true) ?? true;
        $withdrawals = $approval?->flag('withdrawals', false) ?? false;
        $timeoutHours = $approval?->whole('timeout_hours', 1, 720, 72) ?? 72;
        $requestsPerHour = $limits?->whole('requests_per_hour', 0, 1_000_000, 0) ?? 0;
        $withdrawalsPerHour = $limits?->whole('withdrawals_per_hour', 0, 1_000_000, Rules::DEFAULT_WITHDRAWALS_PER_HOUR) ?? Rules::DEFAULT_WITHDRAWALS_PER_HOUR;
        $maxDays = $limits?->whole('max_days', 1, 90, 90) ?? 90;
        $maxStartDays = $limits?->whole('max_start_days', 0, 365, 30) ?? 30;
        $maxPerDay = $delivery?->whole('max_per_day', 1, Documents::MAX_PER_DAY, Documents::MAX_PER_DAY) ?? Documents::MAX_PER_DAY;
        $maxPerWeek = $delivery?->whole('max_per_week', 1, Documents::MAX_PER_WEEK, Documents::MAX_PER_WEEK) ?? Documents::MAX_PER_WEEK;
        $maxOverlaysPerSession = $delivery?->whole('max_overlays_per_session', 1, Documents::MAX_OVERLAYS_PER_SESSION, Documents::MAX_OVERLAYS_PER_SESSION) ?? Documents::MAX_OVERLAYS_PER_SESSION;
        $allowQuietDefaultsOff = $delivery?->flag('allow_quiet_defaults_off', false) ?? false;

        return new Rules(
            mode: $mode,
            organization: $organization['value'] ?? null,
            domains: $domains,
            linkDomains: $linkDomains,
            webParameters: $webParameters,
            schemes: $schemes,
            paths: $paths,
            otherPaths: $otherPaths,
            customActions: $customActions,
            requests: Text::secretRequestRules($requestLanguages, $secretWords, $requestWords),
            words: Text::wordList($blockedList, $allowedPhrases),
            contacts: Text::contactAllowances($contacts, \array_map(static fn(array $pattern): string => ($pattern['subdomains'] ? '*.' : '') . $pattern['host'], $domains)),
            placeholders: $placeholders,
            translationKeys: $translationKeys,
            languages: $languages,
            emailDomains: $emailDomains,
            roles: $roles,
            approvalTestMessages: $testMessages,
            approvalLivePreviews: $livePreviews,
            approvalRenewUnchanged: $renewUnchanged,
            approvalWithdrawals: $withdrawals,
            withdrawalsPerHour: $withdrawalsPerHour,
            approvalTimeoutHours: $timeoutHours,
            webhook: $webhook,
            links: $links,
            requestsPerHour: $requestsPerHour,
            maxDays: $maxDays,
            maxStartDays: $maxStartDays,
            maxPerDay: $maxPerDay,
            maxPerWeek: $maxPerWeek,
            maxOverlaysPerSession: $maxOverlaysPerSession,
            allowQuietDefaultsOff: $allowQuietDefaultsOff,
            keys: $keys,
            publicKeys: $publicKeys,
            source: $source,
        );
    }
}
