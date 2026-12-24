<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Signing;

use Clikgate\Signing\Approval;
use Clikgate\Signing\Canonical;
use Clikgate\Signing\Request;
use Clikgate\Signing\Signatures;
use Clikgate\Signing\Signer;
use Clikgate\Signing\SigningConfigurationException;
use PHPUnit\Framework\TestCase;

/**
 * Renewing what was approved: in approval mode a renewal of what this signer signed, with nothing changed but its
 * end, is signed without a second approval. Anything else about it waits for a person like any request.
 */
final class RenewalTest extends TestCase
{
    private const NOW = Fixtures::NOW;
    private const DAY = 86_400;

    private static function document(int $notAfter): string
    {
        return Canonical::canonicalize([
            'v' => 1,
            'type' => 'inapp_message',
            'org' => Fixtures::ORG,
            'mode' => 'live',
            'apps' => 'all',
            'message_id' => 'iam_1',
            'version' => 3,
            'variant' => null,
            'preview' => false,
            'not_before' => null,
            'not_after' => $notAfter,
            'message' => [
                'schema_version' => 1,
                'content' => ['schema_version' => 1, 'root' => ['id' => 'r', 'type' => 'container', 'children' => []]],
                'translations' => new \stdClass(),
                'assets' => new \stdClass(),
                'links' => new \stdClass(),
            ],
        ]);
    }

    /**
     * @param list<string>         $documents
     * @param array<string, mixed> $change
     *
     * @return array<string, mixed>
     */
    private static function request(array $documents, array $change = []): array
    {
        return $change + ['documents' => $documents] + Fixtures::request('sgr_1');
    }

    /** @return array{documents: list<string>, signatures: list<list<array{kid: string, sig: string}>>} */
    private static function proof(string $previous): array
    {
        return ['documents' => [$previous], 'signatures' => [[Signatures::signDocument(Vectors::key('ed25519 live key 1')['signingKey'], 'inapp-message', $previous)]]];
    }

    /** @param array<string, mixed> $rules */
    private static function signer(array $rules, int &$asked, ?MemoryLogger $logger = null, ?\Closure $now = null): Signer
    {
        $signer = Signer::create([
            'key' => Fixtures::secret('ed25519 live key 1'),
            'env' => [],
            'now' => $now ?? static fn(): int => self::NOW * 1000,
            'logger' => $logger ?? Fixtures::logger(),
            'rules' => $rules,
            'approve' => static function () use (&$asked): string {
                ++$asked;

                return 'pending';
            },
        ]);
        self::assertNotNull($signer);

        return $signer;
    }

    public function testARenewalOfUnchangedContentIsSignedWithoutTheApprover(): void
    {
        $asked = 0;
        $logger = Fixtures::logger();
        $signer = self::signer(['mode' => 'approval'], $asked, $logger);
        $before = self::document(self::NOW + 10 * self::DAY);
        $after = self::document(self::NOW + 40 * self::DAY);
        $response = $signer->handle(self::request([$after], ['renews' => self::proof($before)]));
        self::assertSame('signed', $response['status']);
        self::assertSame(0, $asked);
        $told = array_values(array_filter($logger->lines, static fn(array $line): bool => 'signing_renewed_unchanged' === $line['code']));
        self::assertCount(1, $told);
        self::assertSame('info', $told[0]['level']);
        self::assertStringContainsString('sgr_1', $told[0]['message']);
        self::assertStringNotContainsString('inapp_message', $logger->text());
        self::assertStringNotContainsString(Fixtures::secret('ed25519 live key 1'), $logger->text());
        self::assertSame(['clikgate_code' => 'signing_renewed_unchanged', 'request_id' => 'sgr_1'], $told[0]['context']);
        // The same request without what it renews waits, and then the approver is asked
        self::assertSame('held', $signer->handle(self::request([$after]))['status']);
        self::assertSame(1, $asked);
    }

    public function testTheSwitchInSettingsGivenInCode(): void
    {
        $before = self::document(self::NOW + 10 * self::DAY);
        $after = self::document(self::NOW + 40 * self::DAY);
        foreach ([[false, 'held'], [true, 'signed'], [null, 'signed']] as [$given, $status]) {
            $asked = 0;
            $signer = self::signer(['mode' => 'approval'] + (null === $given ? [] : ['approval' => ['renew_unchanged' => $given]]), $asked);
            self::assertSame($status, $signer->handle(self::request([$after], ['renews' => self::proof($before)]))['status']);
            self::assertSame($given ?? true, $signer->rules->approvalRenewUnchanged);
        }
        $this->expectException(SigningConfigurationException::class);
        Signer::create(['key' => Fixtures::secret('ed25519 live key 1'), 'env' => [], 'logger' => Fixtures::logger(), 'rules' => ['mode' => 'approval', 'approval' => ['renew_unchanged' => 'no']]]);
    }

    public function testASignatureThatRanOutASecondAgoRenewsNothing(): void
    {
        $asked = 0;
        $clock = self::NOW;
        $signer = self::signer(['mode' => 'approval'], $asked, null, static function () use (&$clock): int {
            return $clock * 1000;
        });
        $before = self::document(self::NOW + 10 * self::DAY);
        $after = self::document(self::NOW + 40 * self::DAY);
        $body = ['renews' => self::proof($before), 'expires_at' => self::NOW + 20 * self::DAY];
        $clock = self::NOW + 10 * self::DAY - 1;
        self::assertSame('signed', $signer->handle(self::request([$after], ['id' => 'sgr_a'] + $body))['status']);
        $clock = self::NOW + 10 * self::DAY;
        self::assertSame('held', $signer->handle(self::request([$after], ['id' => 'sgr_b'] + $body))['status']);
    }

    public function testWhatARenewalBringsIsReadStrictlyAndNeverRefusesTheRequest(): void
    {
        $signature = ['kid' => 'k', 'sig' => 's'];
        $read = static fn(mixed $value): ?array => Request::readRenews(\Clikgate\Signing\JsonObject::from($value), 1);
        self::assertSame(['documents' => ['a'], 'signatures' => [[$signature]]], $read(['documents' => ['a'], 'signatures' => [[$signature]]]));
        $wrong = [
            'nothing' => null,
            'a number' => 7,
            'a text' => 'x',
            'a list' => [],
            'no signatures' => ['documents' => ['a']],
            'documents not a list' => ['documents' => 'a', 'signatures' => [[$signature]]],
            'signatures not nested' => ['documents' => ['a'], 'signatures' => [$signature]],
            'an empty list' => ['documents' => ['a'], 'signatures' => [[]]],
            'a key ID not a text' => ['documents' => ['a'], 'signatures' => [[['kid' => 1, 'sig' => 's']]]],
            'too many documents' => ['documents' => ['a', 'b'], 'signatures' => [[$signature], [$signature]]],
            'nine signatures' => ['documents' => ['a'], 'signatures' => [array_fill(0, 9, $signature)]],
        ];
        foreach ($wrong as $name => $value) {
            self::assertNull($read($value), $name);
        }
        $request = Request::read(self::request([self::document(self::NOW + 40 * self::DAY)], ['renews' => ['documents' => 7]]));
        self::assertTrue($request['ok']);
        self::assertNull($request['request']->renews);
    }

    public function testTheProofIsHeldToTheKeysThePurposeAndTheClock(): void
    {
        $before = self::document(self::NOW + 10 * self::DAY);
        $after = self::document(self::NOW + 40 * self::DAY);
        $mine = [Vectors::key('ed25519 live key 1')['publicKey']];
        $read = static function (array $change = []) use ($before, $after) {
            $request = Request::read(self::request([$after], $change + ['renews' => self::proof($before)]));
            self::assertTrue($request['ok']);

            return $request['request'];
        };
        self::assertTrue(Approval::renewsWhatWasSigned($read(), $mine, self::NOW));
        self::assertFalse(Approval::renewsWhatWasSigned($read(), [], self::NOW));
        self::assertFalse(Approval::renewsWhatWasSigned($read(), [Vectors::key('ed25519 live key 2')['publicKey']], self::NOW));
        self::assertFalse(Approval::renewsWhatWasSigned($read(), $mine, self::NOW + 10 * self::DAY));
        foreach (['preview', 'withdraw', 'settings', 'setup_check'] as $purpose) {
            self::assertFalse(Approval::renewsWhatWasSigned($read(['purpose' => $purpose]), $mine, self::NOW), $purpose);
        }
        self::assertFalse(Approval::renewsWhatWasSigned($read(['renews' => null]), $mine, self::NOW));
    }
}
