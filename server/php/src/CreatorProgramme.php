<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Model\Creator;
use Clikgate\Model\CreatorDecisionSettings;
use Clikgate\Model\CreatorEarning;
use Clikgate\Model\CreatorEarningPage;
use Clikgate\Model\CreatorMilestoneList;
use Clikgate\Model\CreatorPage;
use Clikgate\Model\CreatorStatementAdjustment;
use Clikgate\Model\CreatorStatementAdjustmentList;
use Clikgate\Model\CreatorUserLink;

/**
 * Your creator programme from your own server (SPEC section 44): read the creators and what they earned, approve,
 * reject or hold an earning when the programme's decision mode is "Business decides", confirm an in-app reward you
 * gave (or say you couldn't), link a creator to a user of your app, and add an adjustment note to a creator's next
 * statement. Clikgate records; you give: nothing here moves money, issues credit or holds value.
 *
 * The reads need API scope `partners`; the writes need `partners` and `partners:decide`. Every call except
 * `listEarnings`, `listCreators`, `getCreator` and `addCreator` needs creator rewards automation turned on for your
 * organisation (else a `PermissionException`, `creator_rewards_automation_unavailable`). Decisions and delivery calls
 * act on your key's own environment (a test key on test earnings); user links and statement adjustments take live keys
 * only (`live_mode_required`), and `createTestReward()` takes test keys only (`test_mode_required`). External user
 * IDs, customer IDs, emails, notes and adjustment texts are sent in the request only and never logged.
 *
 * @phpstan-type EarningListParams array{status?: ?string, partnerId?: ?string, rewardType?: ?string, limit?: ?int, startingAfter?: ?string, endingBefore?: ?string}
 * @phpstan-type CreatorListParams array{status?: ?string, search?: ?string, groupId?: ?string, limit?: ?int, startingAfter?: ?string, endingBefore?: ?string}
 * @phpstan-type ReasonParams array{reasonCode: string, note?: ?string}
 * @phpstan-type DecisionSettingsParams array{decisionMode?: ?string, decisionTimeoutDays?: ?int, decisionTimeoutAction?: ?string, deliveryOverdueHours?: ?int}
 * @phpstan-type MilestoneRewardInput array{type: string, label: string, reward_key?: ?string, quantity?: ?int, value_minor?: ?int, delivery?: ?string}
 * @phpstan-type MilestoneInput array{id?: ?string, trigger: string, goal_key?: ?string, count: int, amount_minor?: ?int, reward?: ?MilestoneRewardInput}
 */
final class CreatorProgramme
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Fetch one page of a programme's earnings. `status` takes the earning statuses and the work lists
     * `awaiting_decision`, `waiting_for_link`, `delivery_failed` and `delivery_overdue`.
     *
     * ```php
     * $page = $clikgate->creatorProgramme->listEarningsPage('ppg_01J…', ['status' => 'awaiting_decision', 'limit' => 50]);
     * ```
     *
     * @param EarningListParams    $params
     * @param array<string, mixed> $requestOptions
     */
    public function listEarningsPage(string $programId, array $params = [], array $requestOptions = []): CreatorEarningPage
    {
        $path = self::base($programId) . '/earnings';
        $query = Referrals::defined([
            'status' => $params['status'] ?? null,
            'partner_id' => $params['partnerId'] ?? null,
            'reward_type' => $params['rewardType'] ?? null,
            'limit' => $params['limit'] ?? null,
            'starting_after' => $params['startingAfter'] ?? null,
            'ending_before' => $params['endingBefore'] ?? null,
        ]);

        return new CreatorEarningPage($this->get($path, $query, $requestOptions));
    }

    /**
     * Iterate over a programme's earnings, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->creatorProgramme->listEarnings('ppg_01J…', ['status' => 'delivery_failed']) as $earning) {
     *     echo $earning->id, ' ', $earning->deliveryFailReason, "\n";
     * }
     * ```
     *
     * @param EarningListParams    $params
     * @param array<string, mixed> $requestOptions
     *
     * @return \Generator<int, CreatorEarning>
     */
    public function listEarnings(string $programId, array $params = [], array $requestOptions = []): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->listEarningsPage($programId, null === $cursor ? $params : ['startingAfter' => $cursor] + $params, $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /**
     * Fetch one page of a programme's creators.
     *
     * ```php
     * $page = $clikgate->creatorProgramme->listCreatorsPage('ppg_01J…', ['status' => 'active', 'search' => 'tola']);
     * ```
     *
     * @param CreatorListParams    $params
     * @param array<string, mixed> $requestOptions
     */
    public function listCreatorsPage(string $programId, array $params = [], array $requestOptions = []): CreatorPage
    {
        $path = self::base($programId) . '/partners';
        $query = Referrals::defined([
            'status' => $params['status'] ?? null,
            'search' => $params['search'] ?? null,
            'group_id' => $params['groupId'] ?? null,
            'limit' => $params['limit'] ?? null,
            'starting_after' => $params['startingAfter'] ?? null,
            'ending_before' => $params['endingBefore'] ?? null,
        ]);

        return new CreatorPage($this->get($path, $query, $requestOptions));
    }

    /**
     * Iterate over a programme's creators, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->creatorProgramme->listCreators('ppg_01J…') as $creator) {
     *     echo $creator->code, ' ', $creator->externalUserId ?? 'not linked', "\n";
     * }
     * ```
     *
     * @param CreatorListParams    $params
     * @param array<string, mixed> $requestOptions
     *
     * @return \Generator<int, Creator>
     */
    public function listCreators(string $programId, array $params = [], array $requestOptions = []): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->listCreatorsPage($programId, null === $cursor ? $params : ['startingAfter' => $cursor] + $params, $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /**
     * Fetch a creator.
     *
     * ```php
     * $creator = $clikgate->creatorProgramme->getCreator('ppg_01J…', 'prt_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getCreator(string $programId, string $partnerId, array $requestOptions = []): Creator
    {
        $path = self::base($programId) . '/partners/' . Referrals::id($partnerId, 'partner_id');

        return new Creator($this->get($path, [], $requestOptions));
    }

    /**
     * Add a creator to the programme. `externalUserId` (your own user ID) links the creator to that user of your app
     * as it adds them. `sendInvitation` defaults to true on the API.
     *
     * ```php
     * $creator = $clikgate->creatorProgramme->addCreator('ppg_01J…', [
     *     'displayName' => 'Tola Styles',
     *     'email' => 'tola@example.com',
     *     'handles' => ['@tolastyles'],
     *     'externalUserId' => (string) $user->id,
     * ]);
     * ```
     *
     * @param array{displayName: string, email: string, handles?: ?list<string>, code?: ?string, sendInvitation?: ?bool, groupId?: ?string, externalUserId?: string|int|null} $params
     * @param array<string, mixed> $requestOptions
     */
    public function addCreator(string $programId, array $params, array $requestOptions = []): Creator
    {
        $path = self::base($programId) . '/partners';
        $body = Referrals::defined([
            'display_name' => self::field($params, 'displayName'),
            'email' => self::field($params, 'email'),
            'handles' => $params['handles'] ?? null,
            'code' => $params['code'] ?? null,
            'send_invitation' => $params['sendInvitation'] ?? null,
            'group_id' => $params['groupId'] ?? null,
            'external_user_id' => isset($params['externalUserId']) ? (string) $params['externalUserId'] : null,
        ]);

        return new Creator($this->post($path, $body, $requestOptions));
    }

    /**
     * Approve an earning early (decision mode "Business decides"). Clikgate's own checks come first: an earning they
     * flagged or are holding throws a `ConflictException` (`clikgate_checks_flagged`); a rejected or reversed one
     * `earning_not_decidable`.
     *
     * ```php
     * $earning = $clikgate->creatorProgramme->approve('ppg_01J…', 'pen_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function approve(string $programId, string $earningId, array $requestOptions = []): CreatorEarning
    {
        return new CreatorEarning($this->post(self::earning($programId, $earningId) . '/approve', null, $requestOptions));
    }

    /**
     * Reject an earning with a reason code (`RejectReason`) and an optional note (up to 300 characters; creators never
     * see it). An approved earning is reversed instead (`ConflictException` `earning_approved_use_reverse`); a rejected
     * or reversed one is `earning_not_decidable`.
     *
     * ```php
     * $clikgate->creatorProgramme->reject('ppg_01J…', 'pen_01J…', ['reasonCode' => RejectReason::NotEligible, 'note' => 'KYC not passed']);
     * ```
     *
     * @param ReasonParams         $params
     * @param array<string, mixed> $requestOptions
     */
    public function reject(string $programId, string $earningId, array $params, array $requestOptions = []): CreatorEarning
    {
        $path = self::earning($programId, $earningId) . '/reject';

        return new CreatorEarning($this->post($path, self::reason($params), $requestOptions));
    }

    /**
     * Hold an earning longer: pushes the end of the hold back by `days` (1 to 90). An earning can be held at most 90
     * extra days in all (`InvalidRequestException` `hold_extension_limit`, param `days`). An earning Clikgate's checks
     * flagged is `ConflictException` `clikgate_checks_flagged`.
     *
     * ```php
     * $clikgate->creatorProgramme->hold('ppg_01J…', 'pen_01J…', ['days' => 30, 'reasonCode' => RejectReason::Other, 'note' => 'Waiting for the first repayment']);
     * ```
     *
     * @param array{days: int, reasonCode: string, note?: ?string} $params
     * @param array<string, mixed>                                 $requestOptions
     */
    public function hold(string $programId, string $earningId, array $params, array $requestOptions = []): CreatorEarning
    {
        $path = self::earning($programId, $earningId) . '/hold';
        // required, but checked at runtime for callers without phpstan
        $days = self::field($params, 'days');
        if (null === $days || '' === $days) {
            throw ErrorMapper::local('invalid_argument', 'days is required: the extra hold days (1 to 90).', 'days');
        }
        $reason = self::reason($params);

        return new CreatorEarning($this->post($path, ['days' => $days] + $reason, $requestOptions));
    }

    /**
     * Reverse an approved earning before it is paid or its reward given (not approved yet: `ConflictException`
     * `earning_not_approved_use_reject`; already reversed: `earning_not_reversible`). After it is paid or given it
     * throws `settled_use_adjustment`: add a statement adjustment note instead.
     *
     * ```php
     * $clikgate->creatorProgramme->reverse('ppg_01J…', 'pen_01J…', ['reasonCode' => RejectReason::Refunded]);
     * ```
     *
     * @param ReasonParams         $params
     * @param array<string, mixed> $requestOptions
     */
    public function reverse(string $programId, string $earningId, array $params, array $requestOptions = []): CreatorEarning
    {
        $path = self::earning($programId, $earningId) . '/reverse';

        return new CreatorEarning($this->post($path, self::reason($params), $requestOptions));
    }

    /**
     * Confirm you gave an in-app reward (after `partner_reward.delivery_requested`). Idempotent: a second call answers
     * with the same earning. `reference` is your own voucher or grant ID (up to 100 characters). Delivery calls need an
     * approved earning (`ConflictException` `earning_not_approved`).
     *
     * ```php
     * $clikgate->creatorProgramme->markDelivered($reward->programId, $reward->earningId, ['reference' => $grant->id]);
     * ```
     *
     * @param array{reference?: ?string} $params
     * @param array<string, mixed>       $requestOptions
     */
    public function markDelivered(string $programId, string $earningId, array $params = [], array $requestOptions = []): CreatorEarning
    {
        $path = self::earning($programId, $earningId) . '/delivered';

        return new CreatorEarning($this->post($path, Referrals::defined(['reference' => $params['reference'] ?? null]), $requestOptions));
    }

    /**
     * Say an in-app reward couldn't be given, with a reason (`DeliveryFailReason`) and an optional note. A reward
     * already confirmed as given is `ConflictException` `reward_given`.
     *
     * ```php
     * $clikgate->creatorProgramme->markDeliveryFailed($programId, $earningId, ['reason' => DeliveryFailReason::UserNotFound]);
     * ```
     *
     * @param array{reason: string, note?: ?string} $params
     * @param array<string, mixed>                  $requestOptions
     */
    public function markDeliveryFailed(string $programId, string $earningId, array $params, array $requestOptions = []): CreatorEarning
    {
        $path = self::earning($programId, $earningId) . '/delivery-failed';
        $reason = self::field($params, 'reason');
        if (!\is_string($reason) || '' === $reason) {
            throw ErrorMapper::local('invalid_argument', 'reason is required: user_not_found, account_closed, not_eligible or other.', 'reason');
        }
        $body = Referrals::defined(['reason' => $reason, 'note' => $params['note'] ?? null]);

        return new CreatorEarning($this->post($path, $body, $requestOptions));
    }

    /**
     * Ask Clikgate to send the delivery request again, with the same `idempotency_key`.
     *
     * ```php
     * $clikgate->creatorProgramme->retryDelivery('ppg_01J…', 'pen_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function retryDelivery(string $programId, string $earningId, array $requestOptions = []): CreatorEarning
    {
        return new CreatorEarning($this->post(self::earning($programId, $earningId) . '/retry-delivery', null, $requestOptions));
    }

    /**
     * Record a reward you gave by hand.
     *
     * ```php
     * $clikgate->creatorProgramme->markGiven('ppg_01J…', 'pen_01J…', ['reference' => 'HAMPER-42']);
     * ```
     *
     * @param array{reference?: ?string} $params
     * @param array<string, mixed>       $requestOptions
     */
    public function markGiven(string $programId, string $earningId, array $params = [], array $requestOptions = []): CreatorEarning
    {
        $path = self::earning($programId, $earningId) . '/mark-given';

        return new CreatorEarning($this->post($path, Referrals::defined(['reference' => $params['reference'] ?? null]), $requestOptions));
    }

    /**
     * Link a creator to a user of your app by your own user ID (1 to 128 characters; never an email or phone number).
     * One link per creator: a new link replaces the old one. `personId` (`per_…`) ties it to a person Clikgate knows.
     *
     * ```php
     * $link = $clikgate->creatorProgramme->linkUser('ppg_01J…', 'prt_01J…', ['externalUserId' => (string) $user->id]);
     * ```
     *
     * @param array{externalUserId: string|int, personId?: ?string} $params
     * @param array<string, mixed>                                  $requestOptions
     */
    public function linkUser(string $programId, string $partnerId, array $params, array $requestOptions = []): CreatorUserLink
    {
        $path = self::linkPath($programId, $partnerId);
        $body = Referrals::defined([
            'external_user_id' => Requester::requireId(self::field($params, 'externalUserId'), 'external_user_id'),
            'person_id' => $params['personId'] ?? null,
        ]);

        return new CreatorUserLink($this->send('PUT', $path, $body, $requestOptions));
    }

    /**
     * Remove a creator's link to a user of your app (`linked` false).
     *
     * ```php
     * $clikgate->creatorProgramme->unlinkUser('ppg_01J…', 'prt_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function unlinkUser(string $programId, string $partnerId, array $requestOptions = []): CreatorUserLink
    {
        return new CreatorUserLink($this->send('DELETE', self::linkPath($programId, $partnerId), null, $requestOptions));
    }

    /**
     * Add an adjustment note to a creator's statement. `month` is the statement month (`YYYY-MM`); `text` is up to 300
     * characters; `amountMinor` (optional, signed, minor units) is shown on the statement only: nothing is collected
     * or paid.
     *
     * ```php
     * $clikgate->creatorProgramme->addStatementAdjustment('ppg_01J…', 'prt_01J…', ['month' => '2026-12', 'text' => 'Bonus counted twice; corrected here.', 'amountMinor' => -500000]);
     * ```
     *
     * @param array{month: string, text: string, amountMinor?: ?int} $params
     * @param array<string, mixed>                                   $requestOptions
     */
    public function addStatementAdjustment(string $programId, string $partnerId, array $params, array $requestOptions = []): CreatorStatementAdjustment
    {
        $base = self::base($programId);
        $partner = Referrals::id($partnerId, 'partner_id');
        $month = Referrals::id(self::field($params, 'month'), 'month');
        $text = self::field($params, 'text');
        if (!\is_string($text) || '' === $text) {
            throw ErrorMapper::local('invalid_argument', 'text is required (up to 300 characters).', 'text');
        }
        $body = Referrals::defined(['text' => $text, 'amount_minor' => $params['amountMinor'] ?? null]);

        return new CreatorStatementAdjustment($this->post("{$base}/statements/{$month}/partners/{$partner}/adjustments", $body, $requestOptions));
    }

    /**
     * Make one test in-app reward (test keys only, else `InvalidRequestException` `test_mode_required`; `livemode`
     * false, never counted) that your webhook handler can approve and confirm.
     *
     * ```php
     * $earning = $testClient->creatorProgramme->createTestReward('ppg_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function createTestReward(string $programId, array $requestOptions = []): CreatorEarning
    {
        return new CreatorEarning($this->post(self::base($programId) . '/test-reward', null, $requestOptions));
    }

    /**
     * The user of your app a creator is linked to (`linked` false when none). Never log `externalUserId`.
     *
     * ```php
     * $link = $clikgate->creatorProgramme->getLinkedUser('ppg_01J…', 'prt_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getLinkedUser(string $programId, string $partnerId, array $requestOptions = []): CreatorUserLink
    {
        return new CreatorUserLink($this->get(self::linkPath($programId, $partnerId), [], $requestOptions));
    }

    /**
     * The adjustment notes on a creator's statement for one month (`YYYY-MM`). Not paged.
     *
     * ```php
     * foreach ($clikgate->creatorProgramme->listStatementAdjustments('ppg_01J…', 'prt_01J…', '2026-12')->data as $note) { … }
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function listStatementAdjustments(string $programId, string $partnerId, string $month, array $requestOptions = []): CreatorStatementAdjustmentList
    {
        $base = self::base($programId);
        $partner = Referrals::id($partnerId, 'partner_id');
        $m = Referrals::id($month, 'month');

        return new CreatorStatementAdjustmentList($this->get("{$base}/statements/{$m}/partners/{$partner}/adjustments", [], $requestOptions));
    }

    /**
     * The programme's decision settings: the decision mode, the time to decide and what happens without a decision,
     * and the hours before an unconfirmed in-app reward shows as overdue.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getDecisionSettings(string $programId, array $requestOptions = []): CreatorDecisionSettings
    {
        return new CreatorDecisionSettings($this->get(self::base($programId) . '/decision-settings', [], $requestOptions));
    }

    /**
     * Change the decision settings (live keys and API scope `partners:manage`). Only the fields given are sent:
     * `decisionMode` (`manual`, `automatic` or `business`), `decisionTimeoutDays` (1 to 90), `decisionTimeoutAction`
     * (`keep_waiting`, `approve` or `reject`), `deliveryOverdueHours` (1 to 720).
     *
     * ```php
     * $clikgate->creatorProgramme->updateDecisionSettings('ppg_01J…', ['decisionMode' => 'business', 'decisionTimeoutDays' => 14]);
     * ```
     *
     * @param DecisionSettingsParams $params
     * @param array<string, mixed>   $requestOptions
     */
    public function updateDecisionSettings(string $programId, array $params, array $requestOptions = []): CreatorDecisionSettings
    {
        $path = self::base($programId) . '/decision-settings';
        $body = [];
        foreach (['decisionMode' => 'decision_mode', 'decisionTimeoutDays' => 'decision_timeout_days', 'decisionTimeoutAction' => 'decision_timeout_action', 'deliveryOverdueHours' => 'delivery_overdue_hours'] as $key => $wire) {
            $value = self::field($params, $key);
            if (null !== $value) {
                $body[$wire] = $value;
            }
        }

        return new CreatorDecisionSettings($this->send('PUT', $path, $body, $requestOptions));
    }

    /**
     * The programme's milestones.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getMilestones(string $programId, array $requestOptions = []): CreatorMilestoneList
    {
        return new CreatorMilestoneList($this->get(self::base($programId) . '/milestones', [], $requestOptions));
    }

    /**
     * Replace the programme's milestones (live keys and API scope `partners:manage`; up to 20; `[]` removes them all).
     * Each milestone is in wire form: after `count` approved actions of `trigger` (`paid_order`,
     * `new_paying_customer`, `goal` with its `goal_key`, `install`), give `amount_minor` or a `reward` beyond cash,
     * once per creator. `id` keeps an unchanged milestone.
     *
     * ```php
     * $clikgate->creatorProgramme->updateMilestones('ppg_01J…', [['trigger' => 'paid_order', 'count' => 10, 'amount_minor' => 1000000]]);
     * ```
     *
     * @param list<MilestoneInput>|null $milestones
     * @param array<string, mixed>      $requestOptions
     */
    public function updateMilestones(string $programId, ?array $milestones, array $requestOptions = []): CreatorMilestoneList
    {
        $path = self::base($programId) . '/milestones';
        if (null === $milestones) {
            throw ErrorMapper::local('invalid_argument', 'milestones is required (a list; [] removes them all).', 'milestones');
        }

        return new CreatorMilestoneList($this->send('PUT', $path, ['milestones' => $milestones], $requestOptions));
    }

    /**
     * `reasonCode` and `note` on the wire; a missing or empty code is refused locally.
     *
     * @param array<string, mixed> $params
     *
     * @return array<string, mixed>
     */
    private static function reason(array $params): array
    {
        $code = $params['reasonCode'] ?? null;
        if (!\is_string($code) || '' === $code) {
            throw ErrorMapper::local('invalid_argument', 'reasonCode is required: duplicate_customer, refunded, account_closed, terms_broken, not_eligible or other.', 'reason_code');
        }

        return Referrals::defined(['reason_code' => $code, 'note' => $params['note'] ?? null]);
    }

    /** @param array<string, mixed> $params */
    private static function field(array $params, string $key): mixed
    {
        return $params[$key] ?? null;
    }

    private static function base(string $programId): string
    {
        return '/v1/partner-programs/' . Referrals::id($programId, 'program_id');
    }

    private static function earning(string $programId, string $earningId): string
    {
        $base = self::base($programId);

        return $base . '/earnings/' . Referrals::id($earningId, 'earning_id');
    }

    private static function linkPath(string $programId, string $partnerId): string
    {
        $base = self::base($programId);

        return $base . '/partners/' . Referrals::id($partnerId, 'partner_id') . '/external-user';
    }

    /**
     * @param array<string, mixed> $query
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed>
     */
    private function get(string $path, array $query, array $requestOptions): array
    {
        [, $data] = $this->core->requester->request((new ApiRequest('GET', $path, $query))->withOptions($requestOptions));

        return Links::arr($data);
    }

    /**
     * @param array<string, mixed>|null $body null: no body
     * @param array<string, mixed>      $requestOptions
     *
     * @return array<string, mixed>
     */
    private function post(string $path, ?array $body, array $requestOptions): array
    {
        return $this->send('POST', $path, $body, $requestOptions);
    }

    /**
     * @param array<string, mixed>|null $body null: no body
     * @param array<string, mixed>      $requestOptions
     *
     * @return array<string, mixed>
     */
    private function send(string $method, string $path, ?array $body, array $requestOptions): array
    {
        $req = new ApiRequest($method, $path);
        if (null !== $body) {
            $req->withBody($body);
        }
        [, $data] = $this->core->requester->request($req->withOptions($requestOptions));

        return Links::arr($data);
    }
}
