<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Enum\ExportColumn;
use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Model\Customer;
use Clikgate\Model\CustomerDeletion;
use Clikgate\Model\CustomerPage;
use Clikgate\Model\CustomerTimeline;
use Clikgate\Model\TagList;

/**
 * The Customer Trail (SPEC section 34): each customer's first arrival, everything they did since and what they have
 * paid so far, by your own customer ID. Customer IDs are always sent in the request body, never in a URL, and the SDK
 * never logs them. Growth plan and above.
 *
 * @phpstan-type CustomerFilters array{status?: ?list<string>, first_channel?: ?list<string>, campaign_id?: ?list<string>, link_id?: ?list<string>, partner_id?: ?list<string>, referred?: ?bool, referrer_id?: ?list<string>, app_installed?: ?bool, platform?: ?list<string>, country?: ?list<string>, segment_id?: ?string, tag?: ?list<string>, first_seen_from?: ?string, first_seen_to?: ?string, last_activity_from?: ?string, last_activity_to?: ?string, payments_min?: ?int, payments_max?: ?int, paid_min_minor?: ?int, paid_max_minor?: ?int}
 * @phpstan-type CustomerListParams array{customerId?: ?string, filters?: ?CustomerFilters, viewId?: ?string, sort?: ?string, limit?: ?int, cursor?: ?string}
 * @phpstan-type CustomerExportParams array{customerId?: ?string, filters?: ?CustomerFilters, viewId?: ?string, columns?: ?list<ExportColumn|string>}
 */
final class Customers
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Look a customer up by your own customer ID (the one identify sent): their first arrival, status, payments so
     * far, segments and attributes. Throws `NotFoundException` (`customer_not_found`) for an ID nobody identified.
     *
     * ```php
     * $customer = $clikgate->customers->get((string) $user->id);
     * echo $customer->status['name'], ' ', $customer->paidSoFar['amount_minor'];
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function get(string $customerId, array $requestOptions = []): Customer
    {
        return new Customer($this->post('/v1/customers/lookup', self::body($customerId), $requestOptions));
    }

    /**
     * One page of customers, filtered and sorted. The next page: `listPage([...$params, 'cursor' => $page->nextCursor])`.
     *
     * ```php
     * $page = $clikgate->customers->listPage(['filters' => ['status' => ['repeat']], 'sort' => '-paid_minor', 'limit' => 50]);
     * ```
     *
     * @param CustomerListParams   $params         `filters` uses the API's wire names
     * @param array<string, mixed> $requestOptions
     */
    public function listPage(array $params = [], array $requestOptions = []): CustomerPage
    {
        $filters = $params['filters'] ?? null;
        $body = Referrals::defined([
            'customer_id' => $params['customerId'] ?? null,
            'filters' => \is_array($filters) ? ([] === $filters ? new \stdClass() : $filters) : null,
            'view_id' => $params['viewId'] ?? null,
            'sort' => $params['sort'] ?? null,
            'limit' => $params['limit'] ?? null,
            'cursor' => $params['cursor'] ?? null,
        ]);

        return new CustomerPage($this->post('/v1/customers/search', $body, $requestOptions));
    }

    /**
     * Iterate over every customer matching the filters, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->customers->list(['filters' => ['segment_id' => 'seg_01J…']]) as $customer) {
     *     echo $customer->customerId, ' ', $customer->status['key'], "\n";
     * }
     * ```
     *
     * @param CustomerListParams   $params
     * @param array<string, mixed> $requestOptions
     *
     * @return \Generator<int, Customer>
     */
    public function list(array $params = [], array $requestOptions = []): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->listPage(['cursor' => $cursor] + $params, $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /**
     * One page of a customer's timeline, newest first. The next page: `timeline($id, ['before' => $page->nextCursor])`.
     *
     * ```php
     * $timeline = $clikgate->customers->timeline((string) $user->id, ['limit' => 50]);
     * foreach ($timeline->data as $entry) { echo $entry->day, ' ', $entry->type, "\n"; }
     * ```
     *
     * @param array{before?: \DateTimeInterface|string|null, limit?: ?int} $options
     * @param array<string, mixed>                                         $requestOptions
     */
    public function timeline(string $customerId, array $options = [], array $requestOptions = []): CustomerTimeline
    {
        $before = $options['before'] ?? null;
        $body = self::body($customerId, Referrals::defined([
            'before' => null === $before ? null : Requester::formatDate($before),
            'limit' => $options['limit'] ?? null,
        ]));

        return new CustomerTimeline($this->post('/v1/customers/timeline', $body, $requestOptions));
    }

    /**
     * Set up to 50 custom attributes on a customer; `null` removes one. Names are short code names
     * (`^[a-z][a-z0-9_]{0,39}$`); values are text up to 100 characters, numbers or true/false.
     *
     * The API refuses (`InvalidRequestException`, `attribute_not_allowed`) values that look like an email address, a
     * phone number, a BVN or NIN, a card or bank account number, and names that name a person or contact details
     * (`name`, `email`, `phone`, `address`, …). Never store names or contact details here.
     *
     * ```php
     * $clikgate->customers->setAttributes((string) $user->id, ['plan' => 'gold', 'orders_this_year' => 3, 'trial_source' => null]);
     * ```
     *
     * @param mixed                $attributes     an array of attribute names to values (`array<string, string|int|float|bool|null>`)
     * @param array<string, mixed> $requestOptions
     */
    public function setAttributes(string $customerId, mixed $attributes, array $requestOptions = []): Customer
    {
        Requester::requireId($customerId, 'customer_id');
        if (!\is_array($attributes) || ([] !== $attributes && array_is_list($attributes))) {
            throw ErrorMapper::local('invalid_argument', 'attributes must be an array of attribute names to values.', 'attributes');
        }

        return new Customer($this->post('/v1/customers/attributes', self::body($customerId, ['attributes' => (object) $attributes]), $requestOptions));
    }

    /**
     * Add and remove a customer's tags in one call (up to 50 per customer; 40 characters each). The API refuses
     * (`InvalidRequestException`, `tag_not_allowed`) tags that look like an email address, a phone number or another
     * contact detail. Never store names or contact details as tags.
     *
     * ```php
     * $customer = $clikgate->customers->setTags((string) $user->id, ['add' => ['vip'], 'remove' => ['trial']]);
     * print_r($customer->tags);
     * ```
     *
     * @param array{add?: ?list<string>, remove?: ?list<string>} $tags
     * @param array<string, mixed>                               $requestOptions
     */
    public function setTags(string $customerId, array $tags, array $requestOptions = []): Customer
    {
        $body = self::body($customerId, Referrals::defined(['add' => $tags['add'] ?? null, 'remove' => $tags['remove'] ?? null]));

        return new Customer($this->post('/v1/customers/tags', $body, $requestOptions));
    }

    /**
     * The tags your customers have, most used first (up to 200), with how many customers have each (null when fewer
     * than 10). No customer IDs. Find the customers with a tag with `'filters' => ['tag' => [...]]` in `list()` and
     * `export()`.
     *
     * ```php
     * foreach ($clikgate->customers->listTags()->data as $t) { echo $t->tag, ' ', $t->customersText, "\n"; }
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function listTags(array $requestOptions = []): TagList
    {
        [, $data] = $this->core->requester->request((new ApiRequest('GET', '/v1/customers/tags'))->withOptions($requestOptions));

        return new TagList(Links::arr($data));
    }

    /**
     * The Customer Trail as a CSV file (the file's text): a saved view's filters with `filters` on top, the customer ID
     * search if any, and `columns` in order. Recorded in your organisation's audit log.
     *
     * ```php
     * $csv = $clikgate->customers->export([
     *     'filters' => ['status' => ['repeat'], 'tag' => ['vip']],
     *     'columns' => [ExportColumn::CustomerId, ExportColumn::Status, ExportColumn::PaidSoFarMinor],
     * ]);
     * file_put_contents('repeat-customers.csv', $csv);
     * ```
     *
     * @param CustomerExportParams $params
     * @param array<string, mixed> $requestOptions
     */
    public function export(array $params = [], array $requestOptions = []): string
    {
        $filters = $params['filters'] ?? null;
        $body = Referrals::defined([
            'customer_id' => $params['customerId'] ?? null,
            'filters' => \is_array($filters) ? ([] === $filters ? new \stdClass() : $filters) : null,
            'view_id' => $params['viewId'] ?? null,
            'columns' => isset($params['columns'])
                ? \array_map(static fn(ExportColumn|string $c): string => $c instanceof ExportColumn ? $c->value : $c, $params['columns'])
                : null,
        ]);
        $req = (new ApiRequest('POST', '/v1/customers/export'))->withBody($body)->withOptions($requestOptions);

        return $this->core->requester->send($req)->body;
    }

    /**
     * Delete a customer from the Customer Trail: their trail, attributes and segment memberships go at once, and a
     * confirmation record (without the ID) is kept. To erase their clicks, installs and goal events too, use
     * `$clikgate->privacy->createRequest()`.
     *
     * ```php
     * $deletion = $clikgate->customers->delete((string) $user->id);
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function delete(string $customerId, array $requestOptions = []): CustomerDeletion
    {
        return new CustomerDeletion($this->post('/v1/customer-deletions', self::body($customerId), $requestOptions));
    }

    /**
     * Fetch a deletion's confirmation record.
     *
     * ```php
     * $deletion = $clikgate->customers->getDeletion('ctd_01J…');
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getDeletion(string $deletionId, array $requestOptions = []): CustomerDeletion
    {
        $req = (new ApiRequest('GET', '/v1/customer-deletions/' . Referrals::id($deletionId, 'deletion_id')))->withOptions($requestOptions);
        [, $data] = $this->core->requester->request($req);

        return new CustomerDeletion(Links::arr($data));
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed>
     */
    private function post(string $path, array $body, array $requestOptions): array
    {
        [, $data] = $this->core->requester->request((new ApiRequest('POST', $path))->withBody($body)->withOptions($requestOptions));

        return Links::arr($data);
    }

    /**
     * @param array<string, mixed> $extra
     *
     * @return array<string, mixed>
     */
    private static function body(string $customerId, array $extra = []): array
    {
        return ['customer_id' => Requester::requireId($customerId, 'customer_id')] + $extra;
    }
}
