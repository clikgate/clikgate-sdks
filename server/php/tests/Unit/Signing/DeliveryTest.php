<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\ApprovalPage;
use Clikgate\Signing\ApprovalRequest;
use Clikgate\Signing\AppState;
use Clikgate\Signing\Canonical;
use Clikgate\Signing\Documents;
use Clikgate\Signing\HttpApi;
use Clikgate\Signing\HttpResponse;
use Clikgate\Signing\RulesException;
use Clikgate\Signing\RulesFile;
use Clikgate\Signing\Signatures;
use Clikgate\Signing\Signer;
use Clikgate\Signing\Verify;
use PHPUnit\Framework\TestCase;

/**
 * The signed delivery settings and withdrawal notices: what the signer signs and refuses, what waits for a person,
 * and what an app does with them.
 */
final class DeliveryTest extends TestCase
{
    private const NOW = Fixtures::NOW;

    /**
     * @param array<string, mixed> $change
     * @param array<string, mixed> $inner
     */
    private static function settings(array $change = [], array $inner = []): string
    {
        return Canonical::canonicalize($change + [
            'v' => 1,
            'type' => 'inapp_settings',
            'org' => Fixtures::ORG,
            'mode' => 'live',
            'version' => 7,
            'not_after' => self::NOW + 30 * 86_400,
            'settings' => $inner + ['limits' => ['per_day' => 1, 'per_week' => 3, 'overlays_per_session' => 1], 'quiet' => ['defaults' => true, 'screens' => ['checkout'], 'words' => []], 'web_domains' => null],
        ]);
    }

    /**
     * @param list<string>         $documents
     * @param array<string, mixed> $change
     *
     * @return array<string, mixed>
     */
    private static function request(string $purpose, array $documents, array $change = []): array
    {
        return $change + ['purpose' => $purpose, 'documents' => $documents] + Fixtures::request('sgr_01JE0000000000000000000061');
    }

    /**
     * A withdrawal request that brings the message it takes away, as the named key signed it.
     *
     * @return array<string, mixed>
     */
    private static function withdrawal(string $notice, ?string $shown = null, string $key = 'ed25519 live key 1', string $purpose = 'inapp-message'): array
    {
        $text = $shown ?? Fixtures::document('live', 4, 'iam_1');

        return self::request('withdraw', [$notice], ['withdraws' => ['documents' => [$text], 'signatures' => [[Signatures::signDocument(Vectors::key($key)['signingKey'], $purpose, $text)]]]]);
    }

    /** @param array<string, mixed> $extra */
    private static function signer(array $extra = []): Signer
    {
        $signer = Signer::create($extra + ['key' => Fixtures::secret('ed25519 live key 1'), 'env' => [], 'now' => static fn(): int => self::NOW * 1000, 'logger' => Fixtures::logger()]);
        self::assertNotNull($signer);

        return $signer;
    }

    /**
     * @param array<string, mixed> $response
     *
     * @return list<string>
     */
    private static function codes(array $response): array
    {
        return \array_map(static fn(array $reason): string => $reason['code'], $response['reasons'] ?? []);
    }

    /** @return array{keys: list<\Clikgate\Signing\PublicKey>, mode: string, platform: string, identifier: string} */
    private static function app(): array
    {
        return ['keys' => Verify::trustedKeys([Fixtures::publicText('ed25519 live key 1'), Fixtures::publicText('ed25519 backup key 1'), Fixtures::publicText('ed25519 test key 1')]), 'mode' => 'live', 'platform' => 'android', 'identifier' => 'com.payease.app'];
    }

    /** @return array{signed: string, signatures: list<mixed>} */
    private static function sign(string $text, string $purpose, string $key = 'ed25519 live key 1'): array
    {
        return ['signed' => $text, 'signatures' => [Signatures::signDocument(Vectors::key($key)['signingKey'], $purpose, $text)]];
    }

    public function testTheTwoPurposesArePurposesOfTheirOwn(): void
    {
        $text = self::settings();
        $public = Vectors::key('ed25519 live key 1')['publicKey'];
        $signature = self::sign($text, 'inapp-settings')['signatures'][0];
        self::assertTrue(Signatures::verifyDocument($public, 'inapp-settings', $text, $signature));
        foreach (['inapp-message', 'withdrawal', 'revocation', 'setup-check', 'approval'] as $other) {
            self::assertFalse(Signatures::verifyDocument($public, $other, $text, $signature), $other);
        }
    }

    public function testSettingsAreSignedForTheirOwnPurposeWithEveryKeyOfTheMode(): void
    {
        $signer = self::signer(['backupKey' => Fixtures::secret('ed25519 backup key 1')]);
        $text = self::settings();
        $response = $signer->handle(self::request('settings', [$text]));
        self::assertSame('signed', $response['status']);
        $live = Vectors::key('ed25519 live key 1')['publicKey'];
        self::assertSame([$live->keyId, Vectors::key('ed25519 backup key 1')['publicKey']->keyId], array_column($response['signatures'][0], 'kid'));
        self::assertTrue(Signatures::verifyDocument($live, 'inapp-settings', $text, $response['signatures'][0][0]));
        self::assertFalse(Signatures::verifyDocument($live, 'inapp-message', $text, $response['signatures'][0][0]));
        self::assertArrayNotHasKey('signed_documents', $response);
    }

    public function testTheCeilingsOfTheSettingsFileBoundTheSignedSettingsInEveryMode(): void
    {
        foreach (['rules', 'approval', 'automatic'] as $mode) {
            $signer = self::signer([
                'rules' => ['mode' => $mode, 'delivery' => ['max_per_day' => 2, 'max_per_week' => 5, 'max_overlays_per_session' => 1]],
                'approve' => static fn(ApprovalRequest $view): mixed => $view->approve($view->documentsSha256, 'ngozi'),
            ]);
            $over = $signer->handle(self::request('settings', [self::settings([], ['limits' => ['per_day' => 3, 'per_week' => 6, 'overlays_per_session' => 2]])]));
            self::assertSame([
                ['code' => 'limit_too_high', 'message' => 'Your signing rules allow at most 2 a day', 'document' => 0, 'path' => '/settings/limits/per_day', 'value' => '2'],
                ['code' => 'limit_too_high', 'message' => 'Your signing rules allow at most 5 a week', 'document' => 0, 'path' => '/settings/limits/per_week', 'value' => '5'],
                ['code' => 'limit_too_high', 'message' => 'Your signing rules allow at most 1 a session', 'document' => 0, 'path' => '/settings/limits/overlays_per_session', 'value' => '1'],
            ], $over['reasons'] ?? null, $mode);
            self::assertSame('signed', $signer->handle(self::request('settings', [self::settings([], ['limits' => ['per_day' => 2, 'per_week' => 5, 'overlays_per_session' => 1]])]))['status'], $mode);
        }
    }

    public function testTheBuiltInQuietWordsStayOnUnlessTheSettingsFileSaysOtherwise(): void
    {
        $off = self::settings([], ['quiet' => ['defaults' => false, 'screens' => [], 'words' => []]]);
        foreach ([[], ['rules' => ['delivery' => ['allow_quiet_defaults_off' => false]]], ['rules' => ['mode' => 'automatic']]] as $extra) {
            self::assertSame(
                [['code' => 'quiet_defaults_required', 'message' => 'Your signing rules keep the built-in quiet screens on', 'document' => 0, 'path' => '/settings/quiet/defaults']],
                self::signer($extra)->handle(self::request('settings', [$off]))['reasons'] ?? null,
            );
        }
        self::assertSame('signed', self::signer(['rules' => ['delivery' => ['allow_quiet_defaults_off' => true]]])->handle(self::request('settings', [$off]))['status']);
    }

    public function testTheDeliveryCeilingsReadFromAFileAndFromCode(): void
    {
        $none = RulesFile::load(null);
        self::assertSame([50, 200, 5, false], [$none->maxPerDay, $none->maxPerWeek, $none->maxOverlaysPerSession, $none->allowQuietDefaultsOff]);
        $some = RulesFile::parse("delivery:\n  max_per_day: 2\n  allow_quiet_defaults_off: true\n");
        self::assertSame([2, 200, 5, true], [$some->maxPerDay, $some->maxPerWeek, $some->maxOverlaysPerSession, $some->allowQuietDefaultsOff]);
        foreach (["delivery:\n  max_per_day: 51\n", "delivery:\n  max_per_week: 0\n", "delivery:\n  max_overlays_per_session: 6\n", "delivery:\n  allow_quiet_defaults_off: maybe\n", "delivery:\n  per_day: 1\n"] as $yaml) {
            try {
                RulesFile::parse($yaml);
                self::fail($yaml);
            } catch (RulesException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function testLiveSettingsWaitForAPersonAndAWithdrawalNeverDoes(): void
    {
        $asked = 0;
        $signer = self::signer(['testKey' => Fixtures::secret('ed25519 test key 1'), 'rules' => ['mode' => 'approval'], 'approve' => static function () use (&$asked): string {
            ++$asked;

            return 'pending';
        }]);
        self::assertSame('held', $signer->handle(self::request('settings', [self::settings()]))['status']);
        self::assertSame(1, $asked);
        // Test settings wait only when Test messages do
        self::assertSame('signed', $signer->handle(self::request('settings', [self::settings(['mode' => 'test'])], ['mode' => 'test']))['status']);
        self::assertSame(1, $asked);
        $notice = Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 4, self::NOW);
        $response = $signer->handle(self::withdrawal($notice));
        self::assertSame('signed', $response['status']);
        self::assertSame(1, $asked);
        self::assertTrue(Signatures::verifyDocument(Vectors::key('ed25519 live key 1')['publicKey'], 'withdrawal', $notice, $response['signatures'][0][0]));
    }

    public function testAWithdrawalMustShowTheMessageThisSignerSigned(): void
    {
        $signer = self::signer();
        $notice = Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 4, self::NOW);
        $codes = static fn(array $request): array => self::codes($signer->handle($request));
        self::assertSame(['withdrawal_not_proven'], $codes(self::request('withdraw', [$notice])));
        // Another key's signature, another purpose, and a later version than the one shown
        self::assertSame(['withdrawal_not_proven'], $codes(self::withdrawal($notice, null, 'ed25519 live key 2')));
        self::assertSame(['withdrawal_not_proven'], $codes(self::withdrawal($notice, null, 'ed25519 live key 1', 'withdrawal')));
        self::assertSame(['withdrawal_not_proven'], $codes(self::withdrawal(Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 5, self::NOW))));
        self::assertSame(['withdrawal_not_proven'], $codes(self::withdrawal(Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_2', 4, self::NOW))));
        self::assertSame('signed', $signer->handle(self::withdrawal(Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 3, self::NOW)))['status']);
        self::assertSame('signed', $signer->handle(self::withdrawal($notice))['status']);
    }

    public function testWithdrawalsHaveAnHourlyCeilingAndCanWaitForAPerson(): void
    {
        $notice = Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 4, self::NOW);
        $limited = self::signer(['rules' => ['limits' => ['withdrawals_per_hour' => 1]]]);
        self::assertSame('signed', $limited->handle(self::withdrawal($notice))['status']);
        $second = ['id' => 'sgr_01JE0000000000000000000062'] + self::withdrawal(Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 3, self::NOW));
        self::assertSame(['rate_limited'], self::codes($limited->handle($second)));
        // Settings are still signed: the ceiling counts withdrawals only
        self::assertSame('signed', $limited->handle(self::request('settings', [self::settings()]))['status']);
        $asked = 0;
        $waits = self::signer(['rules' => ['mode' => 'approval', 'approval' => ['withdrawals' => true]], 'approve' => static function () use (&$asked): string {
            ++$asked;

            return 'pending';
        }]);
        self::assertSame('held', $waits->handle(self::withdrawal($notice))['status']);
        self::assertSame(1, $asked);
        // Without what it takes away it is refused and nobody is asked
        self::assertSame(['withdrawal_not_proven'], self::codes($waits->handle(self::request('withdraw', [$notice]))));
        self::assertSame(1, $asked);
    }

    public function testSettingsThatAllowEveryDomainAreRefusedWhenTheRulesListDomains(): void
    {
        $signer = self::signer(['rules' => ['mode' => 'rules', 'web' => ['domains' => ['payease.com']]]]);
        self::assertSame(['domain_not_allowed'], self::codes($signer->handle(self::request('settings', [self::settings()]))));
        self::assertSame('signed', $signer->handle(self::request('settings', [self::settings([], ['web_domains' => ['payease.com']])]))['status']);
        self::assertSame('signed', $signer->handle(self::request('settings', [self::settings([], ['web_domains' => []])]))['status']);
    }

    public function testAWithdrawalIsSignedWhoeverAskedAndRefusedOnlyForWhatItIs(): void
    {
        $signer = self::signer(['rules' => ['publishers' => ['email_domains' => ['payease.com'], 'roles' => ['admin']]]]);
        $notice = Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 4, self::NOW);
        // The same account may not publish a message or settings
        self::assertSame(['publisher_not_allowed'], self::codes($signer->handle(self::request('settings', [self::settings()]))));
        self::assertSame('signed', $signer->handle(self::withdrawal($notice))['status']);
        $codes = static fn(array $documents, array $change = []): array => self::codes($signer->handle(self::request('withdraw', $documents, $change)));
        self::assertSame(['invalid_request'], $codes([$notice, $notice]));
        self::assertSame(['organization_mismatch'], $codes([Documents::writeWithdrawalNotice('org_other', 'live', 'iam_1', 4, self::NOW)]));
        self::assertSame(['mode_mismatch'], $codes([Documents::writeWithdrawalNotice(Fixtures::ORG, 'test', 'iam_1', 4, self::NOW)]));
        self::assertSame(['unsupported_document'], $codes([Fixtures::document()]));
        self::assertSame(['request_expired'], $codes([$notice], ['expires_at' => self::NOW - 1, 'created_at' => self::NOW - 10]));
        try {
            Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', Documents::MAX_SIGNED_VERSION + 1, self::NOW);
            self::fail('a version past the highest one was written');
        } catch (\InvalidArgumentException) {
            $this->addToAssertionCount(1);
        }
    }

    public function testADocumentOfOneKindIsNeverSignedAsAnother(): void
    {
        $signer = self::signer();
        $notice = Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', 'iam_1', 4, self::NOW);
        $codes = static fn(string $purpose, string $text): array => self::codes($signer->handle(self::request($purpose, [$text])));
        self::assertSame(['unsupported_document'], $codes('publish', self::settings()));
        self::assertSame(['unsupported_document'], $codes('publish', $notice));
        self::assertSame(['unsupported_document'], $codes('settings', $notice));
        self::assertSame(['unsupported_document'], $codes('settings', Fixtures::document()));
        self::assertSame(['unsupported_document'], $codes('withdraw', self::settings()));
        self::assertSame(['unsupported_document'], $codes('setup_check', self::settings()));
        // A purpose the signer doesn't know is a request it can't read
        self::assertSame(['invalid_request'], $codes('unpublish', $notice));
        self::assertTrue(Documents::readSettingsDocument(self::settings())['ok'] && Documents::readWithdrawalNotice($notice)['ok']);
    }

    public function testAWithdrawnVersionIsNeverShownAgainAndALaterOneIs(): void
    {
        $id = 'iam_01JE0000000000000000000010';
        $entry = static fn(int $version): array => ['id' => $id, 'version' => $version, 'variant' => null] + self::sign(Fixtures::document('live', $version), 'inapp-message');
        $app = self::app();
        $state = new AppState();
        self::assertTrue(Verify::verifyMessage($entry(4), $app, $state, self::NOW)['ok']);
        $notice = self::sign(Documents::writeWithdrawalNotice(Fixtures::ORG, 'live', $id, 4, self::NOW), 'withdrawal');
        // Through a manifest: the withdrawal is taken in before the messages beside it
        $results = Verify::verifyManifest(['withdrawals' => [$notice], 'messages' => [$entry(4), $entry(3)]], $app, $state, self::NOW);
        self::assertSame(['older_version', 'older_version'], \array_map(static fn(array $result): string => $result['ok'] ? 'ok' : $result['failure'], $results));
        // Withheld later, it still counts
        self::assertFalse(Verify::verifyMessage($entry(4), $app, $state, self::NOW)['ok']);
        self::assertTrue(Verify::verifyMessage($entry(5), $app, $state, self::NOW)['ok']);
        // A notice signed as a message, or by a key of the other mode, counts for nothing
        $fresh = new AppState();
        self::assertNull(Verify::acceptWithdrawal(self::sign($notice['signed'], 'inapp-message'), $app, $fresh));
        self::assertNull(Verify::acceptWithdrawal(self::sign($notice['signed'], 'withdrawal', 'ed25519 test key 1'), $app, $fresh));
        self::assertSame([], $fresh->versions);
    }

    public function testSignedSettingsReplaceTheUnsignedOnesAndLeaveAFloorWhenTheyEnd(): void
    {
        $loose = ['limits' => ['per_day' => 50, 'per_week' => 200, 'overlays_per_session' => 5], 'quiet_screens' => [], 'quiet_words' => ['promo'], 'web_domains' => null];
        $app = self::app();
        $state = new AppState();
        self::assertSame(['unsigned', true], [Verify::settingsInForce($loose, $app, $state, self::NOW)['source'], Verify::settingsInForce($loose, $app, $state, self::NOW)['quiet_defaults']]);
        self::assertTrue(Verify::acceptSettings(self::sign(self::settings(['not_after' => self::NOW + 100]), 'inapp-settings'), $app, $state, self::NOW)['ok']);
        self::assertSame(7, $state->versions[Verify::SETTINGS_NAME]);
        self::assertSame(['per_day' => 1, 'per_week' => 3, 'overlays_per_session' => 1], Verify::settingsInForce($loose, $app, $state, self::NOW)['limits']);
        $older = Verify::acceptSettings(self::sign(self::settings(['version' => 6], ['limits' => ['per_day' => 50, 'per_week' => 200, 'overlays_per_session' => 5]]), 'inapp-settings'), $app, $state, self::NOW);
        self::assertSame(['ok' => false, 'failure' => 'older_version'], $older);
        self::assertSame('signed', Verify::settingsInForce($loose, $app, $state, self::NOW)['source']);
        // Once they end, and nothing newer came, the unsigned settings don't come back
        $later = Verify::settingsInForce($loose, $app, $state, self::NOW + 100);
        self::assertSame(['floor', Verify::FLOOR_LIMITS, true], [$later['source'], $later['limits'], $later['quiet_defaults']]);
    }

    public function testTheReviewPageShowsSettingsAsWhatTheyAre(): void
    {
        $text = self::settings([], ['quiet' => ['defaults' => true, 'screens' => ['<b>checkout</b>'], 'words' => []], 'web_domains' => ['payease.com']]);
        $asked = self::request('settings', [$text]);
        $slack = new FakeHttp(static fn(): HttpResponse => new HttpResponse(200, 'ok'));
        $signer = self::signer([
            'rules' => RulesFile::parse("mode: approval\napproval:\n  links:\n    base_url: https://admin.payease.example/clikgate/approvals\n    slack_webhook_env: SLACK_HOOK\n"),
            'env' => ['SLACK_HOOK' => 'https://hooks.slack.example/T1/B1/x'],
            'http' => $slack,
        ]);
        self::assertSame('held', $signer->handle($asked)['status']);
        $sent = json_decode((string) $slack->calls[0][3], true);
        self::assertIsArray($sent);
        $chat = (string) $sent['text'];
        self::assertStringStartsWith('The delivery settings of your in-app messages (live) are waiting for your approval', $chat);
        self::assertSame(1, preg_match('#https://admin\.payease\.example(/clikgate/approvals\?token=\S+)#', $chat, $m));
        $fake = new FakeClikgate([Fixtures::publicText('ed25519 live key 1')], [$asked], static fn(): int => self::NOW);
        $shown = (new ApprovalPage($signer, new HttpApi('cg_live_review', 'https://api.clikgate.com', $fake, 'tests')))->handle('GET', $m[1]);
        self::assertSame(200, $shown->status);
        foreach (['<th>Version</th><td>7</td>', '<th>Messages a day, at most</th><td>1</td>', '&lt;b&gt;checkout&lt;/b&gt;', '<code>payease.com</code>', 'Approve and sign'] as $part) {
            self::assertStringContainsString($part, $shown->body);
        }
        self::assertStringNotContainsString('<b>checkout</b>', $shown->body);
    }
}
