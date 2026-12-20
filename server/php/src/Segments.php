<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Model\GroupMembersChange;
use Clikgate\Model\Segment;
use Clikgate\Model\SegmentList;
use Clikgate\Model\SegmentMember;
use Clikgate\Model\SegmentMemberPage;
use Clikgate\Model\SegmentSummary;

/**
 * Segments (SPEC sections 34 and 35): named groups of customers defined by rules, whose membership updates by itself,
 * and manual groups that you add people to. Growth plan and above.
 */
final class Segments
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Every segment, with the plan's limit and how many are used.
     *
     * ```php
     * $list = $clikgate->segments->list();
     * echo $list->used, ' of ', $list->limit;
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function list(array $requestOptions = []): SegmentList
    {
        return new SegmentList($this->send(new ApiRequest('GET', '/v1/segments'), $requestOptions));
    }

    /**
     * Fetch a segment. `size` is always the exact number of customers in it (`sizeText` says it in words).
     *
     * ```php
     * $segment = $clikgate->segments->get('seg_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function get(string $segmentId, array $requestOptions = []): Segment
    {
        return new Segment($this->send(new ApiRequest('GET', self::path($segmentId)), $requestOptions));
    }

    /**
     * Create a segment from rules, or a manual group (`'kind' => 'manual'`, no rules) that you add people to with
     * `addMembers()`.
     *
     * ```php
     * $group = $clikgate->segments->create(['name' => 'Beta testers', 'kind' => 'manual']);
     * $segment = $clikgate->segments->create([
     *     'name' => 'Ready to buy again',
     *     'rules' => ['match' => 'all', 'conditions' => [['type' => 'status', 'values' => ['first_time_buyer']]]],
     * ]);
     * ```
     *
     * @param array<string, mixed> $params         `name` (string), `rules` (array: `match`, `conditions`; not for a manual group), `description` (optional string), `kind` (`rules` or `manual`, optional)
     * @param array<string, mixed> $requestOptions
     */
    public function create(array $params, array $requestOptions = []): Segment
    {
        $name = $params['name'] ?? null;
        if (!\is_string($name) || '' === $name) {
            throw ErrorMapper::local('invalid_argument', 'name must be a non-empty string.', 'name');
        }
        $rules = $params['rules'] ?? null;
        $kind = $params['kind'] ?? null;
        if (!('manual' === $kind && null === $rules) && (!\is_array($rules) || ([] !== $rules && array_is_list($rules)))) {
            throw ErrorMapper::local('invalid_argument', 'rules must be an array ({match, conditions}).', 'rules');
        }
        $body = Referrals::defined([
            'name' => $name,
            'rules' => \is_array($rules) ? (object) $rules : null,
            'description' => $params['description'] ?? null,
            'kind' => $kind,
        ]);

        return new Segment($this->send((new ApiRequest('POST', '/v1/segments'))->withBody($body), $requestOptions));
    }

    /**
     * Change a segment's name, description or rules. Only the keys given are sent; `'description' => null` clears it.
     *
     * ```php
     * $clikgate->segments->update('seg_01J…', ['name' => 'Buying again soon']);
     * ```
     *
     * @param array{name?: string, description?: ?string, rules?: array<string, mixed>} $params
     * @param array<string, mixed>                                                      $requestOptions
     */
    public function update(string $segmentId, array $params, array $requestOptions = []): Segment
    {
        $path = self::path($segmentId);
        $body = [];
        foreach (['name', 'description', 'rules'] as $key) {
            if (\array_key_exists($key, $params)) {
                $body[$key] = 'rules' === $key && \is_array($params[$key]) ? (object) $params[$key] : $params[$key];
            }
        }

        return new Segment($this->send((new ApiRequest('PATCH', $path))->withBody($body), $requestOptions));
    }

    /**
     * Delete a segment. A segment another segment uses can't be deleted (`ConflictException`, `segment_in_use`).
     *
     * ```php
     * $clikgate->segments->delete('seg_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function delete(string $segmentId, array $requestOptions = []): void
    {
        $this->send(new ApiRequest('DELETE', self::path($segmentId)), $requestOptions);
    }

    /**
     * One page of a segment's members, newest first, with the exact `total`.
     *
     * ```php
     * $page = $clikgate->segments->membersPage('seg_01J…', ['limit' => 100]);
     * ```
     *
     * @param array{limit?: ?int, startingAfter?: ?string} $options
     * @param array<string, mixed>                         $requestOptions
     */
    public function membersPage(string $segmentId, array $options = [], array $requestOptions = []): SegmentMemberPage
    {
        $query = Referrals::defined(['limit' => $options['limit'] ?? null, 'starting_after' => $options['startingAfter'] ?? null]);

        return new SegmentMemberPage($this->send(new ApiRequest('GET', self::path($segmentId) . '/members', $query), $requestOptions));
    }

    /**
     * Iterate over every member of a segment, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->segments->members('seg_01J…') as $member) { echo $member->customerId, ' ', $member->joinedAt, "\n"; }
     * ```
     *
     * @param array{limit?: ?int}  $options
     * @param array<string, mixed> $requestOptions
     *
     * @return \Generator<int, SegmentMember>
     */
    public function members(string $segmentId, array $options = [], array $requestOptions = []): \Generator
    {
        self::path($segmentId);

        return $this->iterate($segmentId, $options, $requestOptions);
    }

    /**
     * Add people to a manual group by your own customer IDs (1 to 1000 per call). IDs not in the Customer Trail are
     * counted in `notFound`. A rules segment answers `ConflictException` (`not_a_manual_group`).
     *
     * ```php
     * $change = $clikgate->segments->addMembers('seg_01J…', [(string) $user->id]);
     * echo $change->changed, ' ', $change->notFound, ' ', $change->sizeText;
     * ```
     *
     * @param mixed                $customerIds    a non-empty list of customer IDs (`list<string>`)
     * @param array<string, mixed> $requestOptions
     */
    public function addMembers(string $segmentId, mixed $customerIds, array $requestOptions = []): GroupMembersChange
    {
        return $this->changeMembers(self::path($segmentId) . '/members', $customerIds, $requestOptions);
    }

    /**
     * Remove people from a manual group by your own customer IDs (1 to 1000 per call).
     *
     * ```php
     * $clikgate->segments->removeMembers('seg_01J…', [(string) $user->id]);
     * ```
     *
     * @param mixed                $customerIds    a non-empty list of customer IDs (`list<string>`)
     * @param array<string, mixed> $requestOptions
     */
    public function removeMembers(string $segmentId, mixed $customerIds, array $requestOptions = []): GroupMembersChange
    {
        return $this->changeMembers(self::path($segmentId) . '/members/remove', $customerIds, $requestOptions);
    }

    /**
     * A segment's page: size history, joined and left in the last 7 and 30 days, sample members and where it is used.
     *
     * ```php
     * $summary = $clikgate->segments->summary('seg_01J…');
     * echo $summary->last7Days['joined'];
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function summary(string $segmentId, array $requestOptions = []): SegmentSummary
    {
        return new SegmentSummary($this->send(new ApiRequest('GET', self::path($segmentId) . '/summary'), $requestOptions));
    }

    /**
     * @param array{limit?: ?int}  $options
     * @param array<string, mixed> $requestOptions
     *
     * @return \Generator<int, SegmentMember>
     */
    private function iterate(string $segmentId, array $options, array $requestOptions): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->membersPage($segmentId, ['limit' => $options['limit'] ?? null, 'startingAfter' => $cursor], $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /** @param array<string, mixed> $requestOptions */
    private function changeMembers(string $path, mixed $customerIds, array $requestOptions): GroupMembersChange
    {
        if (!\is_array($customerIds) || [] === $customerIds || !array_is_list($customerIds)) {
            throw ErrorMapper::local('invalid_argument', 'customer_ids must be a non-empty list of customer IDs.', 'customer_ids');
        }
        foreach ($customerIds as $id) {
            if (!\is_string($id)) {
                throw ErrorMapper::local('invalid_argument', 'customer_ids must be a non-empty list of customer IDs.', 'customer_ids');
            }
        }

        return new GroupMembersChange($this->send((new ApiRequest('POST', $path))->withBody(['customer_ids' => $customerIds]), $requestOptions));
    }

    /**
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed>
     */
    private function send(ApiRequest $req, array $requestOptions): array
    {
        [, $data] = $this->core->requester->request($req->withOptions($requestOptions));

        return Links::arr($data);
    }

    private static function path(string $segmentId): string
    {
        return '/v1/segments/' . Referrals::id($segmentId, 'segment_id');
    }
}
