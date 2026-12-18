<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Http\ApiRequest;
use Clikgate\Model\PushCredential;
use Clikgate\Model\PushCredentialList;
use Clikgate\Model\PushSendingSettings;
use Clikgate\Model\PushSendingStatus;
use Clikgate\Model\PushTestResult;

/**
 * Push sent by Clikgate (SPEC section 39): upload an app's Apple push key (APNs `.p8`) or Firebase service account
 * once, then let Clikgate send the app's flow push messages. The same keys serve Clikgate's uninstall checks
 * (`installations->updateUninstallTracking()`); `updateSending()` is the separate switch for flow push messages, off
 * until you turn it on.
 *
 * The keys are encrypted at rest and never returned: a `PushCredential` says which key is stored and whether it works.
 * The `p8` key, the service account and device tokens are never logged and never put in the SDK's error messages.
 *
 * ```php
 * $clikgate->push->setApnsCredentials($appId, ['keyId' => $keyId, 'teamId' => $teamId, 'topic' => 'com.shop.app', 'p8' => $p8]);
 * $clikgate->push->updateSending($appId, ['clikgateSends' => true]);
 * ```
 *
 * @phpstan-type ApnsCredentialsParams array{keyId: string, teamId: string, topic: string, p8: string, environment?: ?string}
 * @phpstan-type FcmCredentialsParams array{projectId: string, serviceAccountJson: string|array<string, mixed>}
 * @phpstan-type TestPushCredentialsParams array{provider: string, token: string, validateOnly?: ?bool}
 */
final class Push
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * Whether Clikgate sends the app's flow push messages, its stored keys, devices with a push token and the last
     * 7 days (scope `apps:read`).
     *
     * ```php
     * $status = $clikgate->push->getSendingStatus($appId);
     * var_dump($status->clikgateSends, $status->canTurnOn, $status->last7Days->delivered);
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function getSendingStatus(string $appId, array $requestOptions = []): PushSendingStatus
    {
        return new PushSendingStatus($this->send(new ApiRequest('GET', self::app($appId) . '/push-sending'), $requestOptions));
    }

    /**
     * Turn Clikgate's sending of the app's flow push messages on or off (scope `apps:manage`). Only the settings you
     * give change: today `clikgateSends` (a boolean). Turning it on needs a stored key that isn't marked invalid
     * (otherwise `push_credentials_missing`); turning it off keeps the keys. Returns the stored settings.
     *
     * ```php
     * $clikgate->push->updateSending($appId, ['clikgateSends' => true]);
     * ```
     *
     * @param array{clikgateSends?: ?bool} $settings
     * @param array<string, mixed>         $requestOptions
     */
    public function updateSending(string $appId, array $settings, array $requestOptions = []): PushSendingSettings
    {
        $path = self::app($appId) . '/sdk-settings';
        $data = $this->send((new ApiRequest('PATCH', $path))->withBody(['push_sending' => self::sendingBody($settings)]), $requestOptions);
        $sdk = $data['sdk_settings'] ?? null;
        $sending = \is_array($sdk) && \is_array($sdk['push_sending'] ?? null) ? $sdk['push_sending'] : [];

        /** @var array<string, mixed> $sending */
        return new PushSendingSettings($sending);
    }

    /**
     * Upload the app's Apple push key (scope `apps:manage`); a stored APNs key is replaced. `keyId` and `teamId` are
     * Apple's 10-character IDs, `topic` the app's bundle ID, `p8` the private key text and `environment`
     * `production` or `sandbox` (unset: the API picks `production` for live keys and `sandbox` for test keys).
     *
     * ```php
     * $credential = $clikgate->push->setApnsCredentials($appId, ['keyId' => 'ABC123DEFG', 'teamId' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => $p8]);
     * ```
     *
     * @param ApnsCredentialsParams $params
     * @param array<string, mixed>  $requestOptions
     */
    public function setApnsCredentials(string $appId, array $params, array $requestOptions = []): PushCredential
    {
        $path = self::app($appId) . '/push-credentials/apns';

        return new PushCredential($this->send((new ApiRequest('PUT', $path))->withBody(self::apnsBody($params)), $requestOptions));
    }

    /**
     * Upload the app's Firebase service account (scope `apps:manage`); a stored FCM key is replaced.
     * `serviceAccountJson` is the service account file from the Firebase console: its text (a string) or the parsed
     * file (an array), sent as given.
     *
     * ```php
     * $credential = $clikgate->push->setFcmCredentials($appId, ['projectId' => 'shop-prod', 'serviceAccountJson' => file_get_contents($path)]);
     * ```
     *
     * @param FcmCredentialsParams $params
     * @param array<string, mixed> $requestOptions
     */
    public function setFcmCredentials(string $appId, array $params, array $requestOptions = []): PushCredential
    {
        $path = self::app($appId) . '/push-credentials/fcm';

        return new PushCredential($this->send((new ApiRequest('PUT', $path))->withBody(self::fcmBody($params)), $requestOptions));
    }

    /**
     * The app's stored push keys: which ones and whether they work, never the keys (scope `apps:manage`).
     *
     * @param array<string, mixed> $requestOptions
     */
    public function listCredentials(string $appId, array $requestOptions = []): PushCredentialList
    {
        return new PushCredentialList($this->send(new ApiRequest('GET', self::app($appId) . '/push-credentials'), $requestOptions));
    }

    /**
     * Delete the app's stored key for one provider, `apns` or `fcm` (`Clikgate\Enum\PushProvider`; scope
     * `apps:manage`). Returns nothing.
     *
     * ```php
     * $clikgate->push->deleteCredentials($appId, PushProvider::Fcm);
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function deleteCredentials(string $appId, string $provider, array $requestOptions = []): void
    {
        $path = self::app($appId) . '/push-credentials/' . Referrals::id($provider, 'provider');
        $this->send((new ApiRequest('DELETE', $path)), $requestOptions);
    }

    /**
     * Send one silent check push with the stored key to `token`, a device push token of your own test device, and
     * get Apple's or Firebase's answer (scope `apps:manage`). `validateOnly` (Firebase only) asks Firebase to check
     * the push without delivering it.
     *
     * ```php
     * $result = $clikgate->push->testCredentials($appId, ['provider' => PushProvider::Fcm, 'token' => $testDeviceToken]);
     * echo $result->result; // accepted, unregistered, bad_token, auth_error, rate_limited or error
     * ```
     *
     * @param TestPushCredentialsParams $params
     * @param array<string, mixed>      $requestOptions
     */
    public function testCredentials(string $appId, array $params, array $requestOptions = []): PushTestResult
    {
        $path = self::app($appId) . '/push-credentials/test';

        return new PushTestResult($this->send((new ApiRequest('POST', $path))->withBody(self::testBody($params)), $requestOptions));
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

    private static function app(string $appId): string
    {
        return '/v1/apps/' . Referrals::id($appId, 'app_id');
    }

    /**
     * @param array<string, mixed> $settings
     *
     * @return array<string, mixed>
     */
    private static function sendingBody(array $settings): array
    {
        $sends = $settings['clikgateSends'] ?? null;
        if (null === $sends) {
            throw ErrorMapper::local('invalid_argument', 'Give at least one push sending setting.', 'settings');
        }

        return ['clikgate_sends' => self::flag($sends, 'clikgate_sends')];
    }

    /**
     * @param array<string, mixed> $params
     *
     * @return array<string, mixed>
     */
    private static function apnsBody(array $params): array
    {
        $body = [
            'key_id' => self::text($params['keyId'] ?? null, 'key_id'),
            'team_id' => self::text($params['teamId'] ?? null, 'team_id'),
            'topic' => self::text($params['topic'] ?? null, 'topic'),
            'p8' => self::text($params['p8'] ?? null, 'p8'),
        ];
        $environment = $params['environment'] ?? null;
        if (null !== $environment) {
            $body['environment'] = self::text($environment, 'environment');
        }

        return $body;
    }

    /**
     * @param array<string, mixed> $params
     *
     * @return array<string, mixed>
     */
    private static function fcmBody(array $params): array
    {
        $projectId = self::text($params['projectId'] ?? null, 'project_id');
        $account = $params['serviceAccountJson'] ?? null;
        if (!(\is_string($account) || \is_array($account)) || '' === $account || [] === $account) {
            throw ErrorMapper::local('invalid_argument', 'service_account_json must be the service account file as a non-empty string or array.', 'service_account_json');
        }

        return ['project_id' => $projectId, 'service_account_json' => $account];
    }

    /**
     * @param array<string, mixed> $params
     *
     * @return array<string, mixed>
     */
    private static function testBody(array $params): array
    {
        $body = [
            'provider' => self::text($params['provider'] ?? null, 'provider'),
            'token' => self::text($params['token'] ?? null, 'token'),
        ];
        $validateOnly = $params['validateOnly'] ?? null;
        if (null !== $validateOnly) {
            $body['validate_only'] = self::flag($validateOnly, 'validate_only');
        }

        return $body;
    }

    private static function flag(mixed $value, string $param): bool
    {
        if (!\is_bool($value)) {
            throw ErrorMapper::local('invalid_argument', "{$param} must be true or false.", $param);
        }

        return $value;
    }

    /** A required non-empty string; the error names the field, never its value. */
    private static function text(mixed $value, string $param): string
    {
        if (!\is_string($value) || '' === $value) {
            throw ErrorMapper::local('invalid_argument', "{$param} must be a non-empty string.", $param);
        }

        return $value;
    }
}
