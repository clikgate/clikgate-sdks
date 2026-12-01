<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The signing settings, checked and ready to use. Made by {@see RulesFile}; never built by hand.
 *
 * @phpstan-import-type DomainPattern from Address
 * @phpstan-import-type PathPattern from Address
 * @phpstan-import-type ActionPattern from Address
 * @phpstan-import-type SecretRules from Text
 * @phpstan-import-type WordList from Text
 * @phpstan-import-type Allowances from Text
 */
final class Rules
{
    /**
     * @param string                                                              $mode           `rules`, `approval` or `automatic`
     * @param list<DomainPattern>                                                 $domains
     * @param list<string>                                                        $webParameters
     * @param list<string>                                                        $schemes
     * @param list<PathPattern>                                                   $paths
     * @param string                                                              $otherPaths     `allow` or `refuse`
     * @param list<ActionPattern>                                                 $customActions
     * @param SecretRules                                                         $requests
     * @param WordList                                                            $words
     * @param Allowances                                                          $contacts
     * @param list<string>                                                        $placeholders
     * @param list<string>|null                                                   $languages
     * @param list<string>|null                                                   $emailDomains
     * @param list<string>|null                                                   $roles
     * @param array{url: string, secretEnv: string}|null                          $webhook
     * @param array{baseUrl: string, slackWebhookEnv: ?string, notifyWebhook: ?string}|null $links
     * @param array{live: list<string>, backup: list<string>, test: list<string>}|null $keys key vault references by slot
     * @param list<PublicKey>                                                     $publicKeys
     * @param string                                                              $source         `built-in`, or `sha256:<hex>` of the settings
     */
    public function __construct(
        public readonly string $mode,
        public readonly ?string $organization,
        public readonly array $domains,
        public readonly array $webParameters,
        public readonly array $schemes,
        public readonly array $paths,
        public readonly string $otherPaths,
        public readonly array $customActions,
        public readonly array $requests,
        public readonly array $words,
        public readonly array $contacts,
        public readonly array $placeholders,
        public readonly ?array $languages,
        public readonly ?array $emailDomains,
        public readonly ?array $roles,
        public readonly bool $approvalTestMessages,
        public readonly int $approvalTimeoutHours,
        public readonly ?array $webhook,
        public readonly ?array $links,
        public readonly int $requestsPerHour,
        public readonly ?array $keys,
        public readonly array $publicKeys,
        public readonly string $source,
    ) {}
}
