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
 *
 * @phpstan-type ApprovalLinks array{baseUrl: string, slackWebhookEnv: ?string, notifyWebhook: ?string, notifySecretEnv: ?string, imageHosts: list<DomainPattern>, maxPerHour: int}
 */
final class Rules
{
    /** How many withdrawal notices a signer signs in an hour when the settings don't say. 0 in the settings: no limit. */
    public const DEFAULT_WITHDRAWALS_PER_HOUR = 60;

    /**
     * @param string                                                              $mode                 `rules`, `approval` or `automatic`
     * @param list<DomainPattern>                                                 $domains              `web.domains`
     * @param list<DomainPattern>                                                 $linkDomains          `web.link_domains`: the domains the organisation's Clikgate links are on
     * @param list<string>                                                        $webParameters
     * @param list<string>                                                        $schemes
     * @param list<PathPattern>                                                   $paths
     * @param string                                                              $otherPaths           `allow` or `refuse`
     * @param list<ActionPattern>                                                 $customActions
     * @param SecretRules                                                         $requests
     * @param WordList                                                            $words
     * @param Allowances                                                          $contacts
     * @param list<string>                                                        $placeholders
     * @param list<string>                                                        $translationKeys      the app's own text keys a message may show: exact, or a start followed by `*`
     * @param list<string>|null                                                   $languages
     * @param list<string>|null                                                   $emailDomains
     * @param list<string>|null                                                   $roles
     * @param bool                                                                $approvalLivePreviews whether a preview in the store app waits for approval like a Live message
     * @param bool                                                                $approvalRenewUnchanged whether a renewal of what this signer signed, with nothing changed but its end, is signed without a second approval
     * @param array{url: string, secretEnv: string}|null                          $webhook
     * @param ApprovalLinks|null                                                  $links
     * @param int                                                                 $maxDays              how long one signature lets a message show, in days
     * @param int                                                                 $maxStartDays         how long before a message starts it may be signed, in days
     * @param int                                                                 $maxPerDay            `delivery.max_per_day`: the most messages a day the signed delivery settings may allow
     * @param int                                                                 $maxPerWeek           `delivery.max_per_week`
     * @param int                                                                 $maxOverlaysPerSession `delivery.max_overlays_per_session`
     * @param bool                                                                $allowQuietDefaultsOff whether signed settings may turn the built-in quiet words off
     * @param array{live: list<string>, backup: list<string>, test: list<string>}|null $keys           key vault references by slot
     * @param list<PublicKey>                                                     $publicKeys
     * @param string                                                              $source               `built-in`, or `sha256:<hex>` of the settings
     */
    public function __construct(
        public readonly string $mode,
        public readonly ?string $organization,
        public readonly array $domains,
        public readonly array $linkDomains,
        public readonly array $webParameters,
        public readonly array $schemes,
        public readonly array $paths,
        public readonly string $otherPaths,
        public readonly array $customActions,
        public readonly array $requests,
        public readonly array $words,
        public readonly array $contacts,
        public readonly array $placeholders,
        public readonly array $translationKeys,
        public readonly ?array $languages,
        public readonly ?array $emailDomains,
        public readonly ?array $roles,
        public readonly bool $approvalTestMessages,
        public readonly bool $approvalLivePreviews,
        public readonly bool $approvalRenewUnchanged,
        public readonly int $approvalTimeoutHours,
        public readonly ?array $webhook,
        public readonly ?array $links,
        public readonly int $requestsPerHour,
        public readonly int $maxDays,
        public readonly int $maxStartDays,
        public readonly int $maxPerDay,
        public readonly int $maxPerWeek,
        public readonly int $maxOverlaysPerSession,
        public readonly bool $allowQuietDefaultsOff,
        public readonly ?array $keys,
        public readonly array $publicKeys,
        public readonly string $source,
        /** Whether taking a message away waits for a person like publishing one. */
        public readonly bool $approvalWithdrawals = false,
        /** How many withdrawal notices are signed in an hour; 0: no limit. */
        public readonly int $withdrawalsPerHour = self::DEFAULT_WITHDRAWALS_PER_HOUR,
    ) {}
}
