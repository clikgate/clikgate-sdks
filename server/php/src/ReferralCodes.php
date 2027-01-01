<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Model\ReferralCode;
use Clikgate\Model\ReferralCodeCheck;
use Clikgate\Model\ReferralCodePage;
use Clikgate\Model\ReferralCodeSuggestion;

/**
 * Custom referral codes (SPEC section 43): codes you make by hand in a referral programme, for a person (by your own
 * customer ID), a partner or a campaign with no person. Each has its own short link and QR code, optional dates, a use
 * limit, platforms and countries. The programme's own codes are listed too (`origin` `program`) but are read-only
 * here. Customer IDs and owner display names are sent in the request body only and never logged.
 *
 * The owner is one of:
 *
 * - `['type' => 'person', 'customerId' => (string) $user->id, 'displayName' => 'Ada']`: a person by your customer ID
 *   (found or made as a referrer of the programme; never by email or phone);
 * - `['type' => 'person', 'referrerId' => 'rfr_…']`: an existing referrer of the programme;
 * - `['type' => 'partner', 'partnerId' => 'prt_…']`: a partner;
 * - `['type' => 'campaign', 'name' => 'Radio Lagos']`: a new campaign owner;
 * - `['type' => 'campaign', 'referrerId' => 'rfr_…']`: an existing campaign owner.
 *
 * @phpstan-type ReferralCodeOwner array{type: string, customerId?: string|int|null, displayName?: ?string, referrerId?: ?string, partnerId?: ?string, name?: ?string}
 * @phpstan-type ReferralCodeListParams array{programId?: ?string, origin?: ?string, status?: ?string, ownerType?: ?string, referrerId?: ?string, partnerId?: ?string, q?: ?string, limit?: ?int, startingAfter?: ?string, endingBefore?: ?string}
 */
final class ReferralCodes
{
    /** The update keys and their wire names. */
    private const UPDATE_KEYS = [
        'owner' => 'owner',
        'validFrom' => 'valid_from',
        'validUntil' => 'valid_until',
        'maxUses' => 'max_uses',
        'platforms' => 'platforms',
        'countries' => 'countries',
        'label' => 'label',
        'code' => 'code',
        'programId' => 'program_id',
    ];

    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Create a custom referral code. Give a `code` (4-20 letters and digits; the API keeps it in upper case) or
     * `generate => true` for an 8-character one. A code in use throws a `ConflictException` (`code_taken`, with
     * `suggestions` in the raw error).
     *
     * ```php
     * $code = $clikgate->referralCodes->create([
     *     'programId' => 'rpg_01J…',
     *     'owner' => ['type' => 'person', 'customerId' => (string) $user->id],
     *     'code' => 'LAGOSFAIR',
     *     'validUntil' => new DateTimeImmutable('2027-02-01'),
     *     'maxUses' => 500,
     * ]);
     * echo $code->code, ' ', $code->url;
     * ```
     *
     * @param array{programId: string, owner: ReferralCodeOwner, code?: ?string, generate?: ?bool, validFrom?: \DateTimeInterface|string|null, validUntil?: \DateTimeInterface|string|null, maxUses?: ?int, platforms?: ?list<string>, countries?: ?list<string>, label?: ?string} $params
     * @param array<string, mixed>                                                                                                                                                                                                                                                       $requestOptions
     */
    public function create(array $params, array $requestOptions = []): ReferralCode
    {
        // required, but checked at runtime for callers without phpstan
        $programId = Requester::requireId(self::field($params, 'programId'), 'program_id');
        $body = Referrals::defined([
            'program_id' => $programId,
            'owner' => self::owner(self::field($params, 'owner')),
            'code' => $params['code'] ?? null,
            'generate' => $params['generate'] ?? null,
            'valid_from' => $params['validFrom'] ?? null,
            'valid_until' => $params['validUntil'] ?? null,
            'max_uses' => $params['maxUses'] ?? null,
            'platforms' => $params['platforms'] ?? null,
            'countries' => $params['countries'] ?? null,
            'label' => $params['label'] ?? null,
        ]);

        return new ReferralCode($this->call('POST', '/v1/referral-codes', $body, $requestOptions));
    }

    /**
     * Fetch one page of referral codes (custom and programme codes).
     *
     * ```php
     * $page = $clikgate->referralCodes->listPage(['programId' => 'rpg_01J…', 'status' => 'active', 'limit' => 50]);
     * ```
     *
     * @param ReferralCodeListParams $params
     * @param array<string, mixed>   $requestOptions
     */
    public function listPage(array $params = [], array $requestOptions = []): ReferralCodePage
    {
        $query = Referrals::defined([
            'program_id' => $params['programId'] ?? null,
            'origin' => $params['origin'] ?? null,
            'status' => $params['status'] ?? null,
            'owner_type' => $params['ownerType'] ?? null,
            'referrer_id' => $params['referrerId'] ?? null,
            'partner_id' => $params['partnerId'] ?? null,
            'q' => $params['q'] ?? null,
            'limit' => $params['limit'] ?? null,
            'starting_after' => $params['startingAfter'] ?? null,
            'ending_before' => $params['endingBefore'] ?? null,
        ]);
        [, $data] = $this->core->requester->request((new ApiRequest('GET', '/v1/referral-codes', $query))->withOptions($requestOptions));

        return new ReferralCodePage(Links::arr($data));
    }

    /**
     * Iterate over every referral code, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->referralCodes->list(['programId' => 'rpg_01J…', 'origin' => 'custom']) as $code) {
     *     echo $code->code, ' ', $code->uses, "\n";
     * }
     * ```
     *
     * @param ReferralCodeListParams $params
     * @param array<string, mixed>   $requestOptions
     *
     * @return \Generator<int, ReferralCode>
     */
    public function list(array $params = [], array $requestOptions = []): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->listPage(null === $cursor ? $params : ['startingAfter' => $cursor] + $params, $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /**
     * Fetch a referral code, with its stats.
     *
     * ```php
     * $code = $clikgate->referralCodes->get('cod_01J…');
     * echo $code->stats?->signUps;
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function get(string $codeId, array $requestOptions = []): ReferralCode
    {
        return new ReferralCode($this->call('GET', self::path($codeId), null, $requestOptions));
    }

    /**
     * Change a custom code. Only the keys given are sent; `null` for `validFrom`, `validUntil`, `maxUses` or `label`
     * clears it. `code` and `programId` change only before the code's first use (`ConflictException` `code_locked`).
     *
     * ```php
     * $clikgate->referralCodes->update('cod_01J…', ['maxUses' => 1000, 'validUntil' => null]);
     * ```
     *
     * @param array{owner?: ReferralCodeOwner, validFrom?: \DateTimeInterface|string|null, validUntil?: \DateTimeInterface|string|null, maxUses?: ?int, platforms?: list<string>, countries?: list<string>, label?: ?string, code?: string, programId?: string} $params
     * @param array<string, mixed>                                                                                                                                                                                                                         $requestOptions
     */
    public function update(string $codeId, array $params, array $requestOptions = []): ReferralCode
    {
        $path = self::path($codeId);
        $body = [];
        foreach (self::UPDATE_KEYS as $option => $wire) {
            if (\array_key_exists($option, $params)) {
                $value = $params[$option];
                $body[$wire] = 'owner' === $option && null !== $value ? self::owner($value) : $value;
            }
        }

        return new ReferralCode($this->call('PATCH', $path, $body, $requestOptions));
    }

    /**
     * Disable a code (idempotent). A disabled code answers like an unknown code; it is never deleted or given to
     * anyone else.
     *
     * ```php
     * $clikgate->referralCodes->disable('cod_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function disable(string $codeId, array $requestOptions = []): ReferralCode
    {
        return new ReferralCode($this->call('POST', self::path($codeId) . '/disable', null, $requestOptions));
    }

    /**
     * Enable a disabled code again (idempotent).
     *
     * ```php
     * $clikgate->referralCodes->enable('cod_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function enable(string $codeId, array $requestOptions = []): ReferralCode
    {
        return new ReferralCode($this->call('POST', self::path($codeId) . '/enable', null, $requestOptions));
    }

    /**
     * Whether a code is free to use, without making anything: `available`, `reason` (`taken`, `invalid` or null),
     * `message` and 3 `suggestions` when it isn't.
     *
     * ```php
     * $check = $clikgate->referralCodes->check('LAGOSFAIR');
     * if (!$check->available) { echo implode(', ', $check->suggestions); }
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function check(string $code, array $requestOptions = []): ReferralCodeCheck
    {
        $body = ['code' => Requester::requireId($code, 'code')];

        return new ReferralCodeCheck($this->call('POST', '/v1/referral-codes/check', $body, $requestOptions));
    }

    /**
     * One free 8-character code.
     *
     * ```php
     * echo $clikgate->referralCodes->suggest()->code;
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function suggest(array $requestOptions = []): ReferralCodeSuggestion
    {
        return new ReferralCodeSuggestion($this->call('POST', '/v1/referral-codes/generate', null, $requestOptions));
    }

    /**
     * The owner on the wire: `customerId` is sent as `customer_user_id`.
     *
     * @return array<string, mixed>
     */
    private static function owner(mixed $owner): array
    {
        if (!\is_array($owner) || [] === $owner) {
            throw ErrorMapper::local('invalid_argument', 'owner is required: a person, a partner or a campaign.', 'owner');
        }
        $wire = [];
        foreach (['type' => 'type', 'customerId' => 'customer_user_id', 'displayName' => 'display_name', 'referrerId' => 'referrer_id', 'partnerId' => 'partner_id', 'name' => 'name'] as $option => $key) {
            if (!\array_key_exists($option, $owner) || null === $owner[$option]) {
                continue;
            }
            $wire[$key] = 'customerId' === $option ? Requester::requireId($owner[$option], 'customer_id') : $owner[$option];
        }

        return $wire;
    }

    /**
     * @param array<string, mixed>|null $body null: no body
     * @param array<string, mixed>      $requestOptions
     *
     * @return array<string, mixed>
     */
    private function call(string $method, string $path, ?array $body, array $requestOptions): array
    {
        $req = new ApiRequest($method, $path);
        if (null !== $body) {
            $req->withBody($body);
        }
        [, $data] = $this->core->requester->request($req->withOptions($requestOptions));

        return Links::arr($data);
    }

    /** @param array<string, mixed> $params */
    private static function field(array $params, string $key): mixed
    {
        return $params[$key] ?? null;
    }

    private static function path(string $codeId): string
    {
        return '/v1/referral-codes/' . Referrals::id($codeId, 'code_id');
    }
}
