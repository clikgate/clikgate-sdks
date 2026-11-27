<?php

declare(strict_types=1);

namespace Clikgate\Model;

/**
 * A referral programme. Every organisation has a default one in Live and one in Test (`isDefault`), covering the
 * website and every app. Array access reads the wire keys (`$program['is_default']`).
 */
final class ReferralProgram extends Model
{
    /** `rpg_…` */
    public readonly string $id;
    public readonly string $name;
    /** `active`, `paused` or `archived`. */
    public readonly string $status;
    /** @var list<string> */
    public readonly array $appIds;
    public readonly ?string $linkDomain;
    public readonly ?string $linkDomainId;
    /** @var array<string, mixed> */
    public readonly array $linkDefaults;
    /** @var array<string, mixed> */
    public readonly array $codeFormat;
    /** @var list<string> */
    public readonly array $codeUrlPatterns;
    public readonly bool $allowManualCodeEntry;
    public readonly ?int $manualCodeEntryWindowDays;
    public readonly bool $clientLinkCreation;
    public readonly bool $requireIdentityToken;
    public readonly bool $allowProbabilistic;
    public readonly ?int $attributionWindowDays;
    /**
     * The qualification rule; null while not set (referrals are recorded but never qualify).
     *
     * @var array<string, mixed>|null
     */
    public readonly ?array $qualification;
    /** @var array<string, mixed> */
    public readonly array $fraud;
    /** True once the programme has a referrer (`appIds` and `linkDomain` can't change after that). */
    public readonly bool $hasReferrers;
    /** Reward information for your records, with `amount` on each side; null when there is none. */
    public readonly ?RewardInfo $reward;
    /** The organisation's default programme for this mode. It can't be archived. */
    public readonly bool $isDefault;
    /** The app this programme is the default for, if any. It can't be archived. */
    public readonly ?string $defaultForAppId;
    /** True while the organisation's plan doesn't include referrals. */
    public readonly bool $locked;
    /** False while its links have nowhere to send people (no app or website): creating one answers `no_destination`. */
    public readonly bool $hasDestination;
    public readonly ?string $archivedAt;
    public readonly string $createdAt;
    public readonly string $updatedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->name = self::string($data, 'name');
        $this->status = self::string($data, 'status');
        $this->appIds = self::strings($data, 'app_ids');
        $this->linkDomain = self::str($data, 'link_domain');
        $this->linkDomainId = self::str($data, 'link_domain_id');
        $this->linkDefaults = self::map($data, 'link_defaults') ?? [];
        $this->codeFormat = self::map($data, 'code_format') ?? [];
        $this->codeUrlPatterns = self::strings($data, 'code_url_patterns');
        $this->allowManualCodeEntry = self::bool($data, 'allow_manual_code_entry') ?? false;
        $this->manualCodeEntryWindowDays = self::int($data, 'manual_code_entry_window_days');
        $this->clientLinkCreation = self::bool($data, 'client_link_creation') ?? false;
        $this->requireIdentityToken = self::bool($data, 'require_identity_token') ?? false;
        $this->allowProbabilistic = self::bool($data, 'allow_probabilistic') ?? false;
        $this->attributionWindowDays = self::int($data, 'attribution_window_days');
        $this->qualification = self::map($data, 'qualification');
        $this->fraud = self::map($data, 'fraud') ?? [];
        $this->hasReferrers = self::bool($data, 'has_referrers') ?? false;
        $reward = self::map($data, 'reward');
        $this->reward = null === $reward ? null : new RewardInfo($reward);
        $this->isDefault = self::bool($data, 'is_default') ?? false;
        $this->defaultForAppId = self::str($data, 'default_for_app_id');
        $this->locked = self::bool($data, 'locked') ?? false;
        $this->hasDestination = self::bool($data, 'has_destination') ?? true;
        $this->archivedAt = self::str($data, 'archived_at');
        $this->createdAt = self::string($data, 'created_at');
        $this->updatedAt = self::string($data, 'updated_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        return null === $this->reward ? [] : ['reward' => $this->reward->toArray()];
    }
}
