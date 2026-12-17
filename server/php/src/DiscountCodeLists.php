<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Model\DiscountCodeList;
use Clikgate\Model\DiscountCodeListList;
use Clikgate\Model\DiscountCodeUpload;

/**
 * Discount code lists (SPEC section 36): codes a flow step gives out, each once. The codes go in request bodies only
 * and are never logged; answers give counts and row numbers, never the codes.
 */
final class DiscountCodeLists
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Every discount code list (not paged).
     *
     * ```php
     * foreach ($clikgate->discountCodeLists->list()->data as $list) { echo $list->name, ' ', $list->available, "\n"; }
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function list(array $requestOptions = []): DiscountCodeListList
    {
        return new DiscountCodeListList($this->send(new ApiRequest('GET', '/v1/discount-code-lists'), $requestOptions));
    }

    /**
     * Fetch a discount code list, with how many codes are left.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function get(string $listId, array $requestOptions = []): DiscountCodeList
    {
        return new DiscountCodeList($this->send(new ApiRequest('GET', self::path($listId)), $requestOptions));
    }

    /**
     * Create a discount code list. `low_codes_alert`: warn when this many codes or fewer are left.
     *
     * ```php
     * $list = $clikgate->discountCodeLists->create(['name' => 'December 10% off', 'low_codes_alert' => 50]);
     * ```
     *
     * @param array<string, mixed> $params         `name` (string), `low_codes_alert` (optional int)
     * @param array<string, mixed> $requestOptions
     */
    public function create(array $params, array $requestOptions = []): DiscountCodeList
    {
        $body = Referrals::defined(['name' => $params['name'] ?? null, 'low_codes_alert' => $params['low_codes_alert'] ?? null]);

        return new DiscountCodeList($this->send((new ApiRequest('POST', '/v1/discount-code-lists'))->withBody($body), $requestOptions));
    }

    /**
     * Rename a list or change its alert. Only the keys given are sent.
     *
     * @param array{name?: string, low_codes_alert?: ?int} $params
     * @param array<string, mixed>                         $requestOptions
     */
    public function update(string $listId, array $params, array $requestOptions = []): DiscountCodeList
    {
        $path = self::path($listId);

        return new DiscountCodeList($this->send((new ApiRequest('PATCH', $path))->withBody(Flows::given($params, ['name', 'low_codes_alert'], [])), $requestOptions));
    }

    /**
     * Delete a discount code list.
     *
     * @param array<string, mixed> $requestOptions
     */
    public function delete(string $listId, array $requestOptions = []): void
    {
        $this->send(new ApiRequest('DELETE', self::path($listId)), $requestOptions);
    }

    /**
     * Add codes to a list: 1 to 10,000 per call, 1 to 64 characters each (letters, digits, `-`, `_`, `.`). Duplicates
     * are skipped and counted; codes that look like an email address or a phone number are refused
     * (`refusedByReason['looks_personal']`).
     *
     * ```php
     * $upload = $clikgate->discountCodeLists->addCodes('dcl_01J…', ['XMAS-7Q2A', 'XMAS-9KD3']);
     * echo $upload->added, ' added, ', $upload->duplicates, ' duplicates';
     * ```
     *
     * @param mixed                $codes          a non-empty list of codes (`list<string>`)
     * @param array<string, mixed> $requestOptions
     */
    public function addCodes(string $listId, mixed $codes, array $requestOptions = []): DiscountCodeUpload
    {
        $path = self::path($listId) . '/codes';
        if (!\is_array($codes) || [] === $codes || !array_is_list($codes)) {
            throw ErrorMapper::local('invalid_argument', 'codes must be a non-empty list of codes.', 'codes');
        }
        foreach ($codes as $code) {
            if (!\is_string($code)) {
                throw ErrorMapper::local('invalid_argument', 'codes must be a non-empty list of codes.', 'codes');
            }
        }

        return new DiscountCodeUpload($this->send((new ApiRequest('POST', $path))->withBody(['codes' => $codes]), $requestOptions));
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

    private static function path(string $listId): string
    {
        return '/v1/discount-code-lists/' . Referrals::id($listId, 'list_id');
    }
}
