<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Model\CustomerImport;
use Clikgate\Model\CustomerImportList;

/**
 * Customer imports (SPEC section 36): your existing customers and their past payments, sent from your server. The
 * import runs in the background; `get()` gives its progress. Rows go in request bodies only and are never logged.
 */
final class CustomerImports
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Import customers: 1 to 10,000 rows per call. A row is `customer_id`, and optionally `customer_since`,
     * `attributes` (the Customer Trail rules: no names or contact details) and `payments` (`amount_minor`, `currency`,
     * `paid_at`). `customer_since` and `paid_at` take a `DateTimeInterface` or an RFC 3339 string.
     *
     * ```php
     * $import = $clikgate->customerImports->importRows([
     *     ['customer_id' => 'CUS-1042', 'customer_since' => new DateTimeImmutable('2024-03-01'), 'attributes' => ['plan' => 'gold'],
     *      'payments' => [['amount_minor' => 250000, 'currency' => 'NGN', 'paid_at' => '2026-11-02T10:00:00Z']]],
     * ]);
     * echo $import->status; // queued
     * ```
     *
     * @param mixed                $rows           a non-empty list of rows (`list<array<string, mixed>>`)
     * @param array<string, mixed> $requestOptions
     */
    public function importRows(mixed $rows, array $requestOptions = []): CustomerImport
    {
        if (!\is_array($rows) || [] === $rows || !array_is_list($rows)) {
            throw ErrorMapper::local('invalid_argument', 'rows must be a non-empty list of rows.', 'rows');
        }
        $body = [];
        foreach ($rows as $row) {
            if (!\is_array($row) || ([] !== $row && array_is_list($row))) {
                throw ErrorMapper::local('invalid_argument', 'rows must be a non-empty list of rows.', 'rows');
            }
            if (\array_key_exists('attributes', $row)) {
                $row['attributes'] = Flows::object($row['attributes']);
            }
            $body[] = $row;
        }

        return new CustomerImport($this->send((new ApiRequest('POST', '/v1/customer-imports/rows'))->withBody(['rows' => $body]), $requestOptions));
    }

    /**
     * The 20 newest customer imports (not paged).
     *
     * @param array<string, mixed> $requestOptions
     */
    public function list(array $requestOptions = []): CustomerImportList
    {
        return new CustomerImportList($this->send(new ApiRequest('GET', '/v1/customer-imports'), $requestOptions));
    }

    /**
     * An import's progress: rows processed, customers added and updated, payments added, and the rows refused.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function get(string $importId, array $requestOptions = []): CustomerImport
    {
        return new CustomerImport($this->send(new ApiRequest('GET', '/v1/customer-imports/' . Referrals::id($importId, 'import_id')), $requestOptions));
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
}
