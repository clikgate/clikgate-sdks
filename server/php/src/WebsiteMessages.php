<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Model\WebsiteMessage;
use Clikgate\Model\WebsiteMessageAbBreakdown;
use Clikgate\Model\WebsiteMessageChecks;
use Clikgate\Model\WebsiteMessagePage;
use Clikgate\Model\WebsiteMessageResults;
use Clikgate\Model\WebsiteMessageVersionList;

/**
 * Website messages (SPEC section 36): bars, pop-ups, corners and inline messages the web script shows on your website.
 * Website messages need the plan that includes them.
 *
 * `create()` and `update()` take the wire fields: `name`, `format` (`top_bar`, `bottom_bar`, `popup`, `corner`,
 * `inline`, `inline_carousel`), `place_key`, `content`, `translations`, `default_language`, `placeholder_fallbacks`,
 * `trigger`, `audience`, `schedule`, `limits`, `experiment`, `show_on_checkout`, `domains`, and on `create()` also
 * `template_id` and `design_mode` (`match_site`, `custom`, `image_banner`). The maps are sent as given; keys not set
 * are not sent.
 */
final class WebsiteMessages
{
    private const FIELDS = ['name', 'format', 'place_key', 'content', 'translations', 'default_language', 'placeholder_fallbacks', 'trigger', 'audience', 'schedule', 'limits', 'experiment', 'show_on_checkout', 'domains'];
    private const MAPS = ['content', 'translations', 'placeholder_fallbacks', 'trigger', 'audience', 'schedule', 'limits', 'experiment'];

    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Iterate over every website message, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->websiteMessages->list(['status' => 'live']) as $message) { echo $message->name, "\n"; }
     * ```
     *
     * @param array{status?: ?string, q?: ?string, limit?: ?int} $options
     * @param array<string, mixed>                               $requestOptions
     *
     * @return \Generator<int, WebsiteMessage>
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
     * One page of website messages, with how many are live and the plan's limit.
     *
     * `q`: the messages whose name contains the text, in any case (sent as given).
     *
     * @param array{status?: ?string, q?: ?string, limit?: ?int, startingAfter?: ?string, endingBefore?: ?string} $options
     * @param array<string, mixed>                                                                                 $requestOptions
     */
    public function listPage(array $options = [], array $requestOptions = []): WebsiteMessagePage
    {
        $query = Referrals::defined([
            'status' => $options['status'] ?? null,
            'q' => $options['q'] ?? null,
            'limit' => $options['limit'] ?? null,
            'starting_after' => $options['startingAfter'] ?? null,
            'ending_before' => $options['endingBefore'] ?? null,
        ]);

        return new WebsiteMessagePage($this->send(new ApiRequest('GET', '/v1/website-messages', $query), $requestOptions));
    }

    /**
     * Fetch a website message.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function get(string $messageId, array $requestOptions = []): WebsiteMessage
    {
        return new WebsiteMessage($this->send(new ApiRequest('GET', self::path($messageId)), $requestOptions));
    }

    /**
     * Create a website message (a draft).
     *
     * ```php
     * $message = $clikgate->websiteMessages->create([
     *     'name' => 'Free delivery bar',
     *     'format' => 'top_bar',
     *     'content' => ['blocks' => [['type' => 'text', 'text' => 'Free delivery over {{amount}}']]],
     *     'trigger' => ['type' => 'page_load'],
     * ]);
     * ```
     *
     * @param array<string, mixed> $params         the wire fields (see the class description), with `template_id` and `design_mode`
     * @param array<string, mixed> $requestOptions
     */
    public function create(array $params, array $requestOptions = []): WebsiteMessage
    {
        $body = Referrals::defined(Flows::given($params, [...self::FIELDS, 'template_id', 'design_mode'], self::MAPS));

        return new WebsiteMessage($this->send((new ApiRequest('POST', '/v1/website-messages'))->withBody($body), $requestOptions));
    }

    /**
     * Change a website message's draft. Only the keys given are sent (`null` clears a field).
     *
     * ```php
     * $clikgate->websiteMessages->update('iam_01J…', ['show_on_checkout' => true]);
     * ```
     *
     * @param array<string, mixed> $params         the wire fields (see the class description)
     * @param array<string, mixed> $requestOptions
     */
    public function update(string $messageId, array $params, array $requestOptions = []): WebsiteMessage
    {
        $path = self::path($messageId);

        return new WebsiteMessage($this->send((new ApiRequest('PATCH', $path))->withBody(Flows::given($params, self::FIELDS, self::MAPS)), $requestOptions));
    }

    /**
     * Archive a website message.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function archive(string $messageId, array $requestOptions = []): WebsiteMessage
    {
        return new WebsiteMessage($this->send(new ApiRequest('DELETE', self::path($messageId)), $requestOptions));
    }

    /**
     * Every version of a website message (not paged).
     *
     * @param array<string, mixed> $requestOptions
     */
    public function versions(string $messageId, array $requestOptions = []): WebsiteMessageVersionList
    {
        return new WebsiteMessageVersionList($this->send(new ApiRequest('GET', self::path($messageId) . '/versions'), $requestOptions));
    }

    /**
     * What must be fixed before the message can be published.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function checks(string $messageId, array $requestOptions = []): WebsiteMessageChecks
    {
        return new WebsiteMessageChecks($this->send(new ApiRequest('GET', self::path($messageId) . '/checks'), $requestOptions));
    }

    /**
     * Publish a website message. When your organisation needs approval, it waits for it (`waiting_for_approval`).
     *
     * @param array<string, mixed> $requestOptions
     */
    public function publish(string $messageId, array $requestOptions = []): WebsiteMessage
    {
        return $this->action($messageId, 'publish', $requestOptions);
    }

    /**
     * Approve a website message waiting for approval.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function approve(string $messageId, array $requestOptions = []): WebsiteMessage
    {
        return $this->action($messageId, 'approve', $requestOptions);
    }

    /**
     * Pause a live website message.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function pause(string $messageId, array $requestOptions = []): WebsiteMessage
    {
        return $this->action($messageId, 'pause', $requestOptions);
    }

    /**
     * End a website message: it stops showing for good.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function end(string $messageId, array $requestOptions = []): WebsiteMessage
    {
        return $this->action($messageId, 'end', $requestOptions);
    }

    /**
     * Copy a website message into a new draft; returns the copy.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function duplicate(string $messageId, array $requestOptions = []): WebsiteMessage
    {
        return $this->action($messageId, 'duplicate', $requestOptions);
    }

    /**
     * Reject a website message waiting for approval, with the reason its author sees.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function reject(string $messageId, string $reason, array $requestOptions = []): WebsiteMessage
    {
        $path = self::path($messageId) . '/reject';
        $reason = Requester::requireId($reason, 'reason');

        return new WebsiteMessage($this->send((new ApiRequest('POST', $path))->withBody(['reason' => $reason]), $requestOptions));
    }

    /**
     * Pick the winning variant of a website message's A/B test.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function pickWinner(string $messageId, string $variant, array $requestOptions = []): WebsiteMessage
    {
        $path = self::path($messageId) . '/winner';
        $variant = Requester::requireId($variant, 'variant');

        return new WebsiteMessage($this->send((new ApiRequest('POST', $path))->withBody(['variant' => $variant]), $requestOptions));
    }

    /**
     * A website message's results for a period (dates, `YYYY-MM-DD` or a `DateTimeInterface`; the last 30 days by
     * default): totals, by variant and by page. Counts of 1 to 9 people are null.
     *
     * ```php
     * $results = $clikgate->websiteMessages->results('iam_01J…');
     * echo $results->totals?->clicks;
     * ```
     *
     * @param array{from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                                                              $requestOptions
     */
    public function results(string $messageId, array $options = [], array $requestOptions = []): WebsiteMessageResults
    {
        $path = self::path($messageId) . '/results';

        return new WebsiteMessageResults($this->send(new ApiRequest('GET', $path, self::period($options)), $requestOptions));
    }

    /**
     * A website message's A/B test split by a category (`source`, `campaign`, `partner`, `agent`, `segment`,
     * `platform`, `app_language`, `country`, `has_app`, `paid_before` or `customer_kind`).
     *
     * @param array{from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     * @param array<string, mixed>                                                              $requestOptions
     */
    public function abBreakdown(string $messageId, string $category, array $options = [], array $requestOptions = []): WebsiteMessageAbBreakdown
    {
        $path = self::path($messageId) . '/results/breakdown';
        $query = ['category' => Requester::requireId($category, 'category')] + self::period($options);

        return new WebsiteMessageAbBreakdown($this->send(new ApiRequest('GET', $path, $query), $requestOptions));
    }

    /**
     * @param array{from?: \DateTimeInterface|string|null, to?: \DateTimeInterface|string|null} $options
     *
     * @return array<string, mixed>
     */
    private static function period(array $options): array
    {
        return Referrals::defined(['from' => Flows::day($options['from'] ?? null), 'to' => Flows::day($options['to'] ?? null)]);
    }

    /** @param array<string, mixed> $requestOptions */
    private function action(string $messageId, string $action, array $requestOptions): WebsiteMessage
    {
        return new WebsiteMessage($this->send(new ApiRequest('POST', self::path($messageId) . '/' . $action), $requestOptions));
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

    private static function path(string $messageId): string
    {
        return '/v1/website-messages/' . Referrals::id($messageId, 'message_id');
    }
}
