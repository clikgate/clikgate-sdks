<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Model\Segment;
use Clikgate\Model\SegmentList;
use Clikgate\Model\SegmentMember;
use Clikgate\Model\SegmentMemberPage;
use Clikgate\Model\SegmentSummary;

/** Segments (SPEC section 34): named groups of customers defined by rules, whose membership updates by itself. Growth plan and above. */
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
     * Fetch a segment. `size` is null when fewer than 10 customers are in it (`sizeText` says so).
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
     * Create a segment from rules.
     *
     * ```php
     * $segment = $clikgate->segments->create([
     *     'name' => 'Ready to buy again',
     *     'rules' => ['match' => 'all', 'conditions' => [['type' => 'status', 'values' => ['first_time_buyer']]]],
     * ]);
     * ```
     *
     * @param array<string, mixed> $params         `name` (string), `rules` (array: `match`, `conditions`), `description` (optional string)
     * @param array<string, mixed> $requestOptions
     */
    public function create(array $params, array $requestOptions = []): Segment
    {
        $name = $params['name'] ?? null;
        if (!\is_string($name) || '' === $name) {
            throw ErrorMapper::local('invalid_argument', 'name must be a non-empty string.', 'name');
        }
        $rules = $params['rules'] ?? null;
        if (!\is_array($rules) || ([] !== $rules && array_is_list($rules))) {
            throw ErrorMapper::local('invalid_argument', 'rules must be an array ({match, conditions}).', 'rules');
        }
        $body = Referrals::defined(['name' => $name, 'rules' => (object) $rules, 'description' => $params['description'] ?? null]);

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
