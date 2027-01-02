<?php

declare(strict_types=1);

namespace Clikgate\Model;

/**
 * Installations for your server to check with its own silent push (the `installation.uninstall_check_requested`
 * webhook, or `installations->getCheckRequest()`). Installation IDs only: never device tokens or customer IDs. Fields
 * the webhook doesn't carry (`status`, `reason`, `sentAt`, `installationsCount`, `answeredCount`) are null there.
 */
final class UninstallCheckRequest extends Model
{
    private const ONLY_FROM_GET = ['status', 'reason', 'sent_at', 'installations_count', 'answered_count'];

    /** `uninstall_check_request` */
    public readonly string $object;
    /** `ucr_…`: send it as `checkRequestId` with each answer. */
    public readonly string $id;
    public readonly string $appId;
    /** `ios` or `android`. */
    public readonly string $platform;
    /** Answer before this time (24 hours after it was sent). */
    public readonly string $respondBy;
    /** @var list<UninstallCheckInstallation> */
    public readonly array $installations;
    /** `open`, `answered`, `partly_answered` or `unanswered`; null in the webhook. */
    public readonly ?string $status;
    /** `schedule` or `referral_hold`; null in the webhook. */
    public readonly ?string $reason;
    public readonly ?string $sentAt;
    public readonly ?int $installationsCount;
    public readonly ?int $answeredCount;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->appId = self::string($data, 'app_id');
        $this->platform = self::string($data, 'platform');
        $this->respondBy = self::string($data, 'respond_by');
        $this->installations = \array_map(static fn(array $x): UninstallCheckInstallation => new UninstallCheckInstallation($x), self::maps($data, 'installations'));
        $this->status = self::str($data, 'status');
        $this->reason = self::str($data, 'reason');
        $this->sentAt = self::str($data, 'sent_at');
        $this->installationsCount = self::int($data, 'installations_count');
        $this->answeredCount = self::int($data, 'answered_count');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('installations', $wire)) {
            $out['installations'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->installations);
        }
        foreach (self::ONLY_FROM_GET as $nullable) {
            if (!\array_key_exists($nullable, $wire)) {
                $out[$nullable] = null;
            }
        }

        return $out;
    }
}
