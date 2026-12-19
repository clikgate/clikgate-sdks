<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Model\AbTestBreakdown;
use Clikgate\Model\Flow;
use Clikgate\Model\FlowAbTests;
use Clikgate\Model\FlowBreakdown;
use Clikgate\Model\FlowCheck;
use Clikgate\Model\FlowListItem;
use Clikgate\Model\FlowPage;
use Clikgate\Model\FlowPeopleResult;
use Clikgate\Model\FlowPerformance;
use Clikgate\Model\FlowPushResults;
use Clikgate\Model\FlowResults;
use Clikgate\Model\FlowVersion;
use Clikgate\Model\FlowVersionList;

/**
 * Flows (SPEC section 36): journeys people move through (waits, messages, splits, actions). Build the steps in the
 * dashboard's flow editor; from your server, add people, publish, pause and read the results. Flows need the plan that
 * includes them.
 *
 * Periods (`from`, `to`) are dates (`YYYY-MM-DD` or a `DateTimeInterface`) in the organisation's time zone; the
 * default is the last 30 days. Counts of 1 to 9 people are null ("Fewer than 10"); `hidden` says why each is null.
 * Customer IDs go in request bodies only and are never logged.
 *
 * @phpstan-type Period array{from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null}
 */
final class Flows
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Iterate over every flow, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->flows->list(['status' => 'live']) as $flow) { echo $flow->name, ' ', $flow->peopleInFlowText, "\n"; }
     * ```
     *
     * @param array{status?: ?string, q?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null, limit?: ?int} $options
     * @param array<string, mixed>                                                                                                           $requestOptions
     *
     * @return \Generator<int, FlowListItem>
     */
    public function list(array $options = [], array $requestOptions = []): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->listPage(['startingAfter' => $cursor] + $options, $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /**
     * One page of flows, with the period totals (live flows, conversions, revenue).
     *
     * ```php
     * $page = $clikgate->flows->listPage(['q' => 'welcome', 'limit' => 50]);
     * echo $page->liveFlows, ' of ', $page->liveFlowLimit ?? 'agreed';
     * ```
     *
     * @param array{status?: ?string, q?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null, limit?: ?int, startingAfter?: ?string, endingBefore?: ?string} $options
     * @param array<string, mixed>                                                                                                                                                       $requestOptions
     */
    public function listPage(array $options = [], array $requestOptions = []): FlowPage
    {
        $query = Referrals::defined([
            'status' => $options['status'] ?? null,
            'q' => $options['q'] ?? null,
            'from' => self::day($options['from'] ?? null),
            'to' => self::day($options['to'] ?? null),
            'limit' => $options['limit'] ?? null,
            'starting_after' => $options['startingAfter'] ?? null,
            'ending_before' => $options['endingBefore'] ?? null,
        ]);

        return new FlowPage($this->send(new ApiRequest('GET', '/v1/flows', $query), $requestOptions));
    }

    /**
     * Fetch a flow, with its definition, canvas and approval.
     *
     * ```php
     * $flow = $clikgate->flows->get('flw_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function get(string $flowId, array $requestOptions = []): Flow
    {
        return new Flow($this->send(new ApiRequest('GET', self::path($flowId)), $requestOptions));
    }

    /**
     * Create a flow (a draft): from a template (`template_key`) or a `definition` map.
     *
     * ```php
     * $flow = $clikgate->flows->create(['name' => 'Welcome series', 'template_key' => 'welcome']);
     * ```
     *
     * @param array<string, mixed> $params         `name` (string), `description`, `definition` (array) and `template_key` (optional)
     * @param array<string, mixed> $requestOptions
     */
    public function create(array $params, array $requestOptions = []): Flow
    {
        $body = Referrals::defined([
            'name' => $params['name'] ?? null,
            'description' => $params['description'] ?? null,
            'definition' => self::object($params['definition'] ?? null),
            'template_key' => $params['template_key'] ?? null,
        ]);

        return new Flow($this->send((new ApiRequest('POST', '/v1/flows'))->withBody($body), $requestOptions));
    }

    /**
     * Change a flow's draft. Only the keys given are sent. A step sent without an ID gets a new one.
     *
     * ```php
     * $clikgate->flows->update('flw_01J…', ['name' => 'Welcome, shorter']);
     * ```
     *
     * @param array{name?: string, description?: ?string, definition?: array<string, mixed>, canvas?: array<string, mixed>} $params
     * @param array<string, mixed>                                                                                           $requestOptions
     */
    public function update(string $flowId, array $params, array $requestOptions = []): Flow
    {
        $path = self::path($flowId);

        return new Flow($this->send((new ApiRequest('PATCH', $path))->withBody(self::given($params, ['name', 'description', 'definition', 'canvas'], ['definition', 'canvas'])), $requestOptions));
    }

    /**
     * Archive a flow: people in it leave, and it stops.
     *
     * ```php
     * $clikgate->flows->archive('flw_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function archive(string $flowId, array $requestOptions = []): Flow
    {
        return new Flow($this->send(new ApiRequest('DELETE', self::path($flowId)), $requestOptions));
    }

    /**
     * Check a flow's draft before publishing: the problems to fix, whether it needs approval, and how many people wait
     * at steps the new version removes.
     *
     * ```php
     * $check = $clikgate->flows->check('flw_01J…', ['move_policy' => 'move_at_next_step']);
     * if (!$check->ok) { foreach ($check->problems as $p) { echo $p->severity, ' ', $p->message, "\n"; } }
     * ```
     *
     * @param array{move_policy?: ?string, note?: ?string} $params `move_policy`: `stay` or `move_at_next_step`
     * @param array<string, mixed>                         $requestOptions
     */
    public function check(string $flowId, array $params = [], array $requestOptions = []): FlowCheck
    {
        $path = self::path($flowId) . '/check';

        return new FlowCheck($this->send((new ApiRequest('POST', $path))->withBody(self::publishBody($params)), $requestOptions));
    }

    /**
     * Publish a flow's draft. When your organisation needs approval, the flow waits for it (`waiting_for_approval`).
     *
     * ```php
     * $flow = $clikgate->flows->publish('flw_01J…', ['move_policy' => 'stay', 'note' => 'Shorter wait']);
     * ```
     *
     * @param array{move_policy?: ?string, note?: ?string} $params
     * @param array<string, mixed>                         $requestOptions
     */
    public function publish(string $flowId, array $params = [], array $requestOptions = []): Flow
    {
        $path = self::path($flowId) . '/publish';

        return new Flow($this->send((new ApiRequest('POST', $path))->withBody(self::publishBody($params)), $requestOptions));
    }

    /**
     * Approve a flow waiting for approval.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function approve(string $flowId, array $requestOptions = []): Flow
    {
        return $this->action($flowId, 'approve', $requestOptions);
    }

    /**
     * Reject a flow waiting for approval, with the reason its author sees.
     *
     * ```php
     * $clikgate->flows->reject('flw_01J…', 'Wrong discount');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function reject(string $flowId, string $reason, array $requestOptions = []): Flow
    {
        $path = self::path($flowId) . '/reject';
        $reason = Requester::requireId($reason, 'reason');

        return new Flow($this->send((new ApiRequest('POST', $path))->withBody(['reason' => $reason]), $requestOptions));
    }

    /**
     * Pause a live flow: people stay where they are until it resumes.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function pause(string $flowId, array $requestOptions = []): Flow
    {
        return $this->action($flowId, 'pause', $requestOptions);
    }

    /**
     * Resume a paused flow.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function resume(string $flowId, array $requestOptions = []): Flow
    {
        return $this->action($flowId, 'resume', $requestOptions);
    }

    /**
     * Copy a flow into a new draft; returns the copy.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function duplicate(string $flowId, array $requestOptions = []): Flow
    {
        return $this->action($flowId, 'duplicate', $requestOptions);
    }

    /**
     * Every version of a flow (not paged).
     *
     * @param array<string, mixed> $requestOptions
     */
    public function versions(string $flowId, array $requestOptions = []): FlowVersionList
    {
        return new FlowVersionList($this->send(new ApiRequest('GET', self::path($flowId) . '/versions'), $requestOptions));
    }

    /**
     * One version of a flow, with its definition.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getVersion(string $flowId, string $versionId, array $requestOptions = []): FlowVersion
    {
        return new FlowVersion($this->send(new ApiRequest('GET', self::versionPath($flowId, $versionId)), $requestOptions));
    }

    /**
     * Make an earlier version the flow's draft again.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function restoreVersion(string $flowId, string $versionId, array $requestOptions = []): Flow
    {
        return new Flow($this->send(new ApiRequest('POST', self::versionPath($flowId, $versionId) . '/restore'), $requestOptions));
    }

    /**
     * Add people to a live flow that starts by hand, by your own customer IDs (1 to 10,000 per call, as `identify`
     * sent them). The flow's entry checks still apply. `accepted` counts the people asked for, `unknown` the IDs
     * Clikgate doesn't know (never listed back).
     *
     * ```php
     * $result = $clikgate->flows->addPeople('flw_01J…', [(string) $user->id]);
     * ```
     *
     * @param mixed                $customerIds    a non-empty list of customer IDs (`list<string>`)
     * @param array<string, mixed> $requestOptions
     */
    public function addPeople(string $flowId, mixed $customerIds, array $requestOptions = []): FlowPeopleResult
    {
        $path = self::path($flowId) . '/people';

        return $this->people($path, ['customer_ids' => self::customerIds($customerIds)], $requestOptions);
    }

    /**
     * Add the members of a segment (`seg_…`) to a live flow that starts by hand.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function addSegment(string $flowId, string $segmentId, array $requestOptions = []): FlowPeopleResult
    {
        $path = self::path($flowId) . '/people';

        return $this->people($path, ['segment_id' => Requester::requireId($segmentId, 'segment_id')], $requestOptions);
    }

    /**
     * Take people out of a flow by your own customer IDs (1 to 10,000 per call).
     *
     * @param mixed                $customerIds    a non-empty list of customer IDs (`list<string>`)
     * @param array<string, mixed> $requestOptions
     */
    public function removePeople(string $flowId, mixed $customerIds, array $requestOptions = []): FlowPeopleResult
    {
        $path = self::path($flowId) . '/people/remove';

        return $this->people($path, ['customer_ids' => self::customerIds($customerIds)], $requestOptions);
    }

    /**
     * Take everyone out of a flow.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function removeEveryone(string $flowId, array $requestOptions = []): FlowPeopleResult
    {
        return $this->people(self::path($flowId) . '/people/remove', ['everyone' => true], $requestOptions);
    }

    /**
     * A flow's results for a period: totals, why people left or didn't enter, the daily trend and the lift over the
     * control group.
     *
     * ```php
     * $results = $clikgate->flows->results('flw_01J…', ['from' => '2026-11-17', 'to' => '2026-12-16']);
     * echo $results->totals?->converted ?? 'Fewer than 10';
     * ```
     *
     * @param array{versionId?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                                                                                   $requestOptions
     */
    public function results(string $flowId, array $options = [], array $requestOptions = []): FlowResults
    {
        return new FlowResults($this->report($flowId, '/results', self::periodQuery($options), $requestOptions));
    }

    /**
     * The flow map: every step and arrow with its numbers, and the step where most people left.
     *
     * @param array{versionId?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                                                                                   $requestOptions
     */
    public function performance(string $flowId, array $options = [], array $requestOptions = []): FlowPerformance
    {
        return new FlowPerformance($this->report($flowId, '/performance', self::periodQuery($options), $requestOptions));
    }

    /**
     * Every A/B test in a flow (split and variants steps), with each path's numbers and the verdict.
     *
     * @param array{versionId?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                                                              $requestOptions
     */
    public function abTests(string $flowId, array $options = [], array $requestOptions = []): FlowAbTests
    {
        return new FlowAbTests($this->report($flowId, '/ab-tests', self::periodQuery($options), $requestOptions));
    }

    /**
     * One A/B test split by a category: `source`, `campaign`, `partner`, `agent`, `segment`, `platform`,
     * `app_language`, `country`, `has_app`, `paid_before` or `customer_kind`.
     *
     * ```php
     * $byPlatform = $clikgate->flows->abTestBreakdown('flw_01J…', 'stp_split_1', 'platform', options: ['versionId' => 'flv_01J…']);
     * ```
     *
     * @param array<string, mixed>        $requestOptions
     * @param array{versionId?: ?string} $options        `versionId`: one version of the flow (default: every version)
     */
    public function abTestBreakdown(string $flowId, string $stepId, string $category, array $requestOptions = [], array $options = []): AbTestBreakdown
    {
        $path = self::stepPath($flowId, $stepId) . '/breakdown';
        $query = ['category' => Requester::requireId($category, 'category')] + Referrals::defined(['version_id' => $options['versionId'] ?? null]);

        return new AbTestBreakdown($this->send(new ApiRequest('GET', $path, $query), $requestOptions));
    }

    /**
     * Pick the winning path of an A/B test: everyone goes that way from now on.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function pickAbTestWinner(string $flowId, string $stepId, string $pathKey, array $requestOptions = []): Flow
    {
        $path = self::stepPath($flowId, $stepId) . '/winner';
        $pathKey = Requester::requireId($pathKey, 'path_key');

        return new Flow($this->send((new ApiRequest('POST', $path))->withBody(['path_key' => $pathKey]), $requestOptions));
    }

    /**
     * A flow's results split by a category (see `abTestBreakdown()` for the categories).
     *
     * ```php
     * $byCountry = $clikgate->flows->breakdown('flw_01J…', 'country');
     * ```
     *
     * @param array{versionId?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                                                              $requestOptions
     */
    public function breakdown(string $flowId, string $category, array $options = [], array $requestOptions = []): FlowBreakdown
    {
        $path = self::path($flowId) . '/breakdown';
        $query = ['category' => Requester::requireId($category, 'category')] + self::periodQuery($options);

        return new FlowBreakdown($this->send(new ApiRequest('GET', $path, $query), $requestOptions));
    }

    /**
     * Delivery counts per push step of the flow, for push messages Clikgate sent (`delivered`, `failed`, `pending`,
     * `opened` and `failedByReason`), newest data included. `stepId` narrows it to one step.
     *
     * ```php
     * foreach ($clikgate->flows->pushResults('flw_01J…')->data as $step) {
     *     echo $step->stepId, ': ', $step->delivered, ' delivered, ', $step->failed, ' failed';
     * }
     * ```
     *
     * @param array{stepId?: ?string} $options
     * @param array<string, mixed>    $requestOptions
     */
    public function pushResults(string $flowId, array $options = [], array $requestOptions = []): FlowPushResults
    {
        $path = self::path($flowId) . '/push-results';
        $stepId = $options['stepId'] ?? null;
        $query = null === $stepId ? [] : ['step_id' => Requester::requireId($stepId, 'step_id')];

        return new FlowPushResults($this->send(new ApiRequest('GET', $path, $query), $requestOptions));
    }

    /**
     * A flow's report as a CSV file (the file's text): `results` (the default), `steps` or `ab_tests`. Never logged.
     *
     * ```php
     * file_put_contents('flow-steps.csv', $clikgate->flows->export('flw_01J…', ['report' => 'steps']));
     * ```
     *
     * @param array{report?: ?string, versionId?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                                                                                $requestOptions
     */
    public function export(string $flowId, array $options = [], array $requestOptions = []): string
    {
        $path = self::path($flowId) . '/export';
        $query = Referrals::defined(['report' => $options['report'] ?? null]) + self::periodQuery($options);

        return $this->core->requester->send((new ApiRequest('GET', $path, $query))->withOptions($requestOptions))->body;
    }

    /**
     * @internal A date for a query string: `YYYY-MM-DD` (a `DateTimeInterface` keeps its own time zone); strings pass
     * through.
     */
    public static function day(mixed $value): ?string
    {
        if ($value instanceof \DateTimeInterface) {
            return $value->format('Y-m-d');
        }

        return null === $value ? null : (\is_scalar($value) ? (string) $value : null);
    }

    /**
     * @internal A map for a JSON body: an empty array stays a JSON object (`{}`).
     */
    public static function object(mixed $value): mixed
    {
        return [] === $value ? new \stdClass() : $value;
    }

    /**
     * @internal The keys given (null included), maps kept as JSON objects.
     *
     * @param array<string, mixed> $params
     * @param list<string>         $keys
     * @param list<string>         $maps
     *
     * @return array<string, mixed>
     */
    public static function given(array $params, array $keys, array $maps): array
    {
        $body = [];
        foreach ($keys as $key) {
            if (\array_key_exists($key, $params)) {
                $body[$key] = \in_array($key, $maps, true) ? self::object($params[$key]) : $params[$key];
            }
        }

        return $body;
    }

    /**
     * @param array{versionId?: ?string, from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     *
     * @return array<string, mixed>
     */
    private static function periodQuery(array $options): array
    {
        return Referrals::defined([
            'version_id' => $options['versionId'] ?? null,
            'from' => self::day($options['from'] ?? null),
            'to' => self::day($options['to'] ?? null),
        ]);
    }

    /**
     * @param array{move_policy?: ?string, note?: ?string} $params
     *
     * @return array<string, mixed>
     */
    private static function publishBody(array $params): array
    {
        return Referrals::defined(['move_policy' => $params['move_policy'] ?? null, 'note' => $params['note'] ?? null]);
    }

    /** @return list<string> */
    private static function customerIds(mixed $customerIds): array
    {
        if (!\is_array($customerIds) || [] === $customerIds || !array_is_list($customerIds)) {
            throw ErrorMapper::local('invalid_argument', 'customer_ids must be a non-empty list of customer IDs.', 'customer_ids');
        }
        foreach ($customerIds as $id) {
            if (!\is_string($id) || '' === $id) {
                throw ErrorMapper::local('invalid_argument', 'customer_ids must be a non-empty list of customer IDs.', 'customer_ids');
            }
        }

        return $customerIds;
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, mixed> $requestOptions
     */
    private function people(string $path, array $body, array $requestOptions): FlowPeopleResult
    {
        return new FlowPeopleResult($this->send((new ApiRequest('POST', $path))->withBody($body), $requestOptions));
    }

    /**
     * @param array<string, mixed> $query
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed>
     */
    private function report(string $flowId, string $suffix, array $query, array $requestOptions): array
    {
        return $this->send(new ApiRequest('GET', self::path($flowId) . $suffix, $query), $requestOptions);
    }

    /** @param array<string, mixed> $requestOptions */
    private function action(string $flowId, string $action, array $requestOptions): Flow
    {
        return new Flow($this->send(new ApiRequest('POST', self::path($flowId) . '/' . $action), $requestOptions));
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

    private static function path(string $flowId): string
    {
        return '/v1/flows/' . Referrals::id($flowId, 'flow_id');
    }

    private static function versionPath(string $flowId, string $versionId): string
    {
        return self::path($flowId) . '/versions/' . Referrals::id($versionId, 'version_id');
    }

    private static function stepPath(string $flowId, string $stepId): string
    {
        return self::path($flowId) . '/ab-tests/' . Referrals::id($stepId, 'step_id');
    }
}
