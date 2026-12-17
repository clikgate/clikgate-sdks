<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Enum\PushResult;
use Clikgate\Exception\ErrorMapper;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Model\PushResultOutcome;
use Clikgate\Model\PushResults;
use Clikgate\Model\UninstallCheckRequest;
use Clikgate\Model\UninstallTrackingSettings;
use Clikgate\Model\UninstallTrackingStatus;

/**
 * Uninstalls reported by your server (SPEC section 37), scope `installs:write`. Your server sends pushes with its own
 * Apple push key and Firebase service account; when Apple or Firebase answers that a device is gone, tell Clikgate.
 * Clikgate never receives a device token here, and no method takes one. Installation IDs are never logged and never
 * put in the SDK's error messages.
 *
 * Store the installation ID next to each device token: read the `Clikgate-Installation` header
 * ({@see Installation::fromRequest()}) on the call where your app registers its push token.
 *
 * ```php
 * if (PushResult::Unregistered === Installations::pushResultFromApns($status, $body)) {
 *     $clikgate->installations->reportUninstalled($installationId, ['appId' => $appId, 'provider' => 'apns']);
 * }
 * ```
 *
 * @phpstan-type ReportPushResultParams array{appId: string, observedAt?: \DateTimeInterface|string|null, provider?: ?string, checkRequestId?: ?string}
 * @phpstan-type ReportNoPushTokenParams array{appId: string, observedAt?: \DateTimeInterface|string|null, checkRequestId?: ?string}
 * @phpstan-type PushResultItem array{appId: string, installationId: string, result: string, observedAt?: \DateTimeInterface|string|null, provider?: ?string, checkRequestId?: ?string}
 */
final class Installations
{
    /** The most items `reportPushResults()` takes in one call. The SDK never splits a batch on its own. */
    public const MAX_ITEMS = 500;

    private const PATH = '/v1/installations/push-results';

    private const FCM_UNREGISTERED = ['unregistered', 'not_found', 'registration-token-not-registered'];

    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Report that the app was uninstalled: Apple or Firebase answered that the device is gone (`result:
     * "unregistered"`). The same uninstall reported again is `duplicate`, never a second uninstall.
     *
     * ```php
     * $outcome = $clikgate->installations->reportUninstalled($installationId, ['appId' => $appId, 'provider' => 'apns']);
     * echo $outcome->outcome; // applied, duplicate, stale, unknown_installation or route_off
     * ```
     *
     * @param ReportPushResultParams $params         `appId`, and optionally `observedAt` (a `DateTimeInterface` or an
     *                                               RFC 3339 string; default now), `provider` (`apns` or `fcm`) and
     *                                               `checkRequestId`
     * @param array<string, mixed>   $requestOptions
     */
    public function reportUninstalled(string $installationId, array $params, array $requestOptions = []): PushResultOutcome
    {
        return $this->single($installationId, 'unregistered', $params, $requestOptions);
    }

    /**
     * Report that a push was delivered, so the app is still installed (`result: "still_installed"`).
     *
     * ```php
     * $clikgate->installations->reportStillInstalled($installationId, ['appId' => $appId, 'provider' => 'fcm', 'checkRequestId' => $request->id]);
     * ```
     *
     * @param ReportPushResultParams $params
     * @param array<string, mixed>   $requestOptions
     */
    public function reportStillInstalled(string $installationId, array $params, array $requestOptions = []): PushResultOutcome
    {
        return $this->single($installationId, 'still_installed', $params, $requestOptions);
    }

    /**
     * Report that your server has no push token for this installation, so it can't check it (`result:
     * "no_push_token"`).
     *
     * ```php
     * $clikgate->installations->reportNoPushToken($installationId, ['appId' => $appId, 'checkRequestId' => $request->id]);
     * ```
     *
     * @param ReportNoPushTokenParams $params
     * @param array<string, mixed>    $requestOptions
     */
    public function reportNoPushToken(string $installationId, array $params, array $requestOptions = []): PushResultOutcome
    {
        return $this->single($installationId, 'no_push_token', array_diff_key($params, ['provider' => true]), $requestOptions);
    }

    /**
     * Report up to 500 push results in one call. One bad item never fails the batch: each item's outcome says what
     * happened, in order. Items: `appId`, `installationId`, `result` (`unregistered`, `still_installed` or
     * `no_push_token`, sent as given), and optionally `observedAt`, `provider` and `checkRequestId`.
     *
     * ```php
     * $results = $clikgate->installations->reportPushResults([
     *     ['appId' => $appId, 'installationId' => $a, 'result' => 'unregistered', 'provider' => 'apns'],
     *     ['appId' => $appId, 'installationId' => $b, 'result' => 'still_installed', 'provider' => 'apns', 'checkRequestId' => $request->id],
     * ]);
     * foreach ($results->results as $r) { echo $r->index, ' ', $r->outcome, "\n"; }
     * ```
     *
     * @param list<PushResultItem>|mixed $items          1 to 500 items
     * @param array<string, mixed>       $requestOptions
     */
    public function reportPushResults(mixed $items, array $requestOptions = []): PushResults
    {
        if (!\is_array($items) || [] === $items || !array_is_list($items)) {
            throw ErrorMapper::local('invalid_argument', 'Send at least one push result (a list of items).', 'items');
        }
        if (\count($items) > self::MAX_ITEMS) {
            throw ErrorMapper::local('too_many_items', \sprintf('Send at most %d push results per call.', self::MAX_ITEMS), 'items');
        }
        $now = $this->core->requester->nowMs();
        $results = [];
        foreach ($items as $i => $item) {
            $results[] = self::atIndex($i, static function () use ($item, $now): array {
                if (!\is_array($item) || ([] !== $item && array_is_list($item))) {
                    throw ErrorMapper::local('invalid_argument', 'Each push result must be an array of fields.', 'items');
                }

                return self::item($item['installationId'] ?? null, $item['result'] ?? null, $item, $now);
            });
        }

        return new PushResults($this->send($results, $requestOptions));
    }

    /**
     * An uninstall check request, with its status and the answers so far (`GET /v1/uninstall-check-requests/{id}`).
     *
     * ```php
     * $request = $clikgate->installations->getCheckRequest('ucr_01J…');
     * echo $request->status, ' ', $request->answeredCount, '/', $request->installationsCount;
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getCheckRequest(string $requestId, array $requestOptions = []): UninstallCheckRequest
    {
        $req = new ApiRequest('GET', '/v1/uninstall-check-requests/' . Referrals::id($requestId, 'request_id'));
        [, $data] = $this->core->requester->request($req->withOptions($requestOptions));

        return new UninstallCheckRequest(Links::arr($data));
    }

    /**
     * The app's uninstall tracking status: the switch, each route and what arrived (scope `apps:read`).
     *
     * ```php
     * $status = $clikgate->installations->getUninstallTracking($appId);
     * var_dump($status->routes->serverReports, $status->lastReportAt);
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getUninstallTracking(string $appId, array $requestOptions = []): UninstallTrackingStatus
    {
        $req = new ApiRequest('GET', '/v1/apps/' . Referrals::id($appId, 'app_id') . '/uninstall-tracking');
        [, $data] = $this->core->requester->request($req->withOptions($requestOptions));

        return new UninstallTrackingStatus(Links::arr($data));
    }

    /**
     * Turn uninstall tracking and its routes on or off for one app (scope `apps:manage`). Only the settings you give
     * change: `enabled`, `serverReports`, `serverCheckRequests` (booleans) and `clikgatePush` (`on`, `off` or
     * `follow_keys`: on while the app has push keys). Returns the stored settings.
     *
     * ```php
     * $clikgate->installations->updateUninstallTracking($appId, ['enabled' => true, 'serverReports' => true, 'clikgatePush' => 'off']);
     * ```
     *
     * @param array{enabled?: ?bool, serverReports?: ?bool, serverCheckRequests?: ?bool, clikgatePush?: ?string} $settings
     * @param array<string, mixed> $requestOptions
     */
    public function updateUninstallTracking(string $appId, array $settings, array $requestOptions = []): UninstallTrackingSettings
    {
        $path = '/v1/apps/' . Referrals::id($appId, 'app_id') . '/sdk-settings';
        $req = (new ApiRequest('PATCH', $path))->withBody(['uninstall_tracking' => self::trackingBody($settings)]);
        [, $data] = $this->core->requester->request($req->withOptions($requestOptions));
        $sdk = Links::arr($data)['sdk_settings'] ?? null;
        $tracking = \is_array($sdk) && \is_array($sdk['uninstall_tracking'] ?? null) ? $sdk['uninstall_tracking'] : [];

        /** @var array<string, mixed> $tracking */
        return new UninstallTrackingSettings($tracking);
    }

    /**
     * @param array<string, mixed> $settings
     *
     * @return array<string, mixed>
     */
    private static function trackingBody(array $settings): array
    {
        $routes = [];
        foreach (['serverReports' => 'server_reports', 'serverCheckRequests' => 'server_check_requests'] as $key => $wire) {
            if (null !== ($settings[$key] ?? null)) {
                $routes[$wire] = self::flag($settings[$key], $wire);
            }
        }
        $choice = $settings['clikgatePush'] ?? null;
        if (null !== $choice) {
            $choices = ['on' => true, 'off' => false, 'follow_keys' => null];
            if (!\is_string($choice) || !\array_key_exists($choice, $choices)) {
                throw ErrorMapper::local('invalid_argument', 'clikgate_push must be on, off or follow_keys.', 'clikgate_push');
            }
            $routes['clikgate_push'] = $choices[$choice];
        }
        $tracking = [];
        if (null !== ($settings['enabled'] ?? null)) {
            $tracking['enabled'] = self::flag($settings['enabled'], 'enabled');
        }
        if ([] !== $routes) {
            $tracking['routes'] = $routes;
        }
        if ([] === $tracking) {
            throw ErrorMapper::local('invalid_argument', 'Give at least one uninstall tracking setting.', 'settings');
        }

        return $tracking;
    }

    private static function flag(mixed $value, string $param): bool
    {
        if (!\is_bool($value)) {
            throw ErrorMapper::local('invalid_argument', "{$param} must be true or false.", $param);
        }

        return $value;
    }

    /**
     * Read Apple's answer to one push: `$status` is the HTTP status, `$body` the response body (a string, a decoded
     * array, or null). `200` is `delivered`; `410` with reason `Unregistered` is `unregistered`; anything else (a
     * `BadDeviceToken`, another reason, a body that isn't JSON) is `other`. Never throws.
     *
     * ```php
     * if (PushResult::Unregistered === Installations::pushResultFromApns($response->getStatusCode(), (string) $response->getBody())) { … }
     * ```
     *
     * @param string|array<string, mixed>|null $body
     */
    public static function pushResultFromApns(int $status, string|array|null $body = null): string
    {
        if (200 === $status) {
            return PushResult::Delivered;
        }
        if (410 !== $status) {
            return PushResult::Other;
        }
        $parsed = $body;
        if (\is_string($body)) {
            try {
                $parsed = json_decode($body, true, 32, \JSON_THROW_ON_ERROR);
            } catch (\JsonException) {
                return PushResult::Other;
            }
        }

        return \is_array($parsed) && 'Unregistered' === ($parsed['reason'] ?? null) ? PushResult::Unregistered : PushResult::Other;
    }

    /**
     * Read Firebase's answer to one push. Null or `''` is a success (`delivered`). A string is an error code:
     * `UNREGISTERED`, `NOT_FOUND` (any case) or `messaging/registration-token-not-registered` (with or without the
     * `messaging/` prefix) is `unregistered`, any other code is `other`. An array is the FCM HTTP v1 error body
     * (`['error' => ['status' => …, 'details' => [['errorCode' => …]]]]`). Never throws.
     *
     * ```php
     * try {
     *     $messaging->send($message);
     *     $clikgate->installations->reportStillInstalled($installationId, ['appId' => $appId, 'provider' => 'fcm']);
     * } catch (NotFound $e) {
     *     if (PushResult::Unregistered === Installations::pushResultFromFcm('UNREGISTERED')) { … }
     * }
     * ```
     *
     * @param string|array<string, mixed>|null $error
     */
    public static function pushResultFromFcm(string|array|null $error = null): string
    {
        if (null === $error || '' === $error) {
            return PushResult::Delivered;
        }
        if (\is_string($error)) {
            return self::fcmCode($error);
        }
        $inner = $error['error'] ?? null;
        if (!\is_array($inner)) {
            return PushResult::Other;
        }
        foreach (\is_array($inner['details'] ?? null) ? $inner['details'] : [] as $detail) {
            $code = \is_array($detail) ? ($detail['errorCode'] ?? null) : null;
            if (\is_string($code)) {
                return self::fcmCode($code);
            }
        }

        return \is_string($inner['status'] ?? null) ? self::fcmCode($inner['status']) : PushResult::Other;
    }

    /**
     * @internal A time as SPEC section 4 sends it: a `DateTimeInterface` in UTC, a string as given; unset is the SDK
     * clock's now.
     */
    public static function timeWire(mixed $value, int $nowMs, string $param): string
    {
        if (null === $value) {
            $now = \DateTimeImmutable::createFromFormat('U.v', \sprintf('%d.%03d', intdiv($nowMs, 1000), $nowMs % 1000));

            return Requester::formatDate(false === $now ? new \DateTimeImmutable() : $now);
        }
        if ($value instanceof \DateTimeInterface || \is_string($value)) {
            return Requester::formatDate($value);
        }

        throw ErrorMapper::local('invalid_argument', "{$param} must be a DateTimeInterface or an RFC 3339 string.", $param);
    }

    /**
     * @internal Run `$fn`, setting the item's index on a local error.
     *
     * @param callable(): array<string, mixed> $fn
     *
     * @return array<string, mixed>
     */
    public static function atIndex(int $index, callable $fn): array
    {
        try {
            return $fn();
        } catch (InvalidRequestException $e) {
            throw null === $e->getHttpStatus() ? $e->withIndex($index) : $e;
        }
    }

    /**
     * @param array<string, mixed> $params
     * @param array<string, mixed> $requestOptions
     */
    private function single(string $installationId, string $result, array $params, array $requestOptions): PushResultOutcome
    {
        $item = self::item($installationId, $result, $params, $this->core->requester->nowMs());
        $results = new PushResults($this->send([$item], $requestOptions));

        return $results->results[0] ?? new PushResultOutcome([]);
    }

    /**
     * The wire item: the installation ID is checked first, then `appId` and `result`.
     *
     * @param array<mixed> $f
     *
     * @return array<string, mixed>
     */
    private static function item(mixed $installationId, mixed $result, array $f, int $nowMs): array
    {
        $installation = self::nonEmpty($installationId, 'installation_id', 'installationId');
        $app = self::nonEmpty($f['appId'] ?? null, 'app_id', 'appId');

        return Referrals::defined([
            'app_id' => $app,
            'installation_id' => $installation,
            'result' => self::nonEmpty($result, 'result', 'result'),
            'observed_at' => self::timeWire($f['observedAt'] ?? null, $nowMs, 'observed_at'),
            'provider' => $f['provider'] ?? null,
            'check_request_id' => $f['checkRequestId'] ?? null,
        ]);
    }

    private static function nonEmpty(mixed $value, string $param, string $name): string
    {
        if (!\is_string($value) || '' === $value) {
            throw ErrorMapper::local('invalid_argument', "{$name} must be a non-empty string.", $param);
        }

        return $value;
    }

    private static function fcmCode(string $code): string
    {
        $c = strtolower(trim($code));
        if (str_starts_with($c, 'messaging/')) {
            $c = substr($c, \strlen('messaging/'));
        }

        return \in_array($c, self::FCM_UNREGISTERED, true) ? PushResult::Unregistered : PushResult::Other;
    }

    /**
     * @param list<array<string, mixed>> $results
     * @param array<string, mixed>       $requestOptions
     *
     * @return array<string, mixed>
     */
    private function send(array $results, array $requestOptions): array
    {
        $req = (new ApiRequest('POST', self::PATH))->withBody(['results' => $results])->withOptions($requestOptions);
        [, $data] = $this->core->requester->request($req);

        return Links::arr($data);
    }
}
