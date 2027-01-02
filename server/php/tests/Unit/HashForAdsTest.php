<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit;

use Clikgate\Clikgate;
use Clikgate\ErrorContext;
use Clikgate\Exception\ClikgateException;
use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\PrivateModeFieldRejectedException;
use Clikgate\HashForAds;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class HashForAdsTest extends TestCase
{
    private const KEY = 'cg_test_unit000000000000';
    // The website's vectors (the ads-hashing samples, SPEC 25)
    private const H_EMAIL = '0f096d5de5ccb3a1e50f34246aab7d9c539de7bd63498d5fae420ecfba31aaed';
    private const H_E164 = '6b39248188406864f30420963a3e793bf8571e2fa733f767889f9fa882b5d14c';
    private const H_DIGITS = 'fe144b034b54f22ea55473f479fe83b2ccbc55af8cdb280ef65ef280bcd4bf17';
    private const CLICK = 'clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6';

    protected function setUp(): void
    {
        putenv('CLIKGATE_API_KEY');
        putenv('CLIKGATE_BASE_URL');
    }

    /** @param array<string, mixed> $options */
    private function client(RecordingClient $http, array $options = []): Clikgate
    {
        return new Clikgate($options + ['apiKey' => self::KEY, 'httpClient' => $http, 'shutdownHooks' => false, 'privateMode' => false]);
    }

    public function testVectors(): void
    {
        self::assertSame(
            ['hashedEmail' => self::H_EMAIL, 'hashedPhoneE164' => self::H_E164, 'hashedPhoneDigits' => self::H_DIGITS],
            HashForAds::hash('  Ada.Obi@Example.com ', '+234 803 123 4567'),
        );
        self::assertSame(['hashedPhoneE164' => self::H_E164, 'hashedPhoneDigits' => self::H_DIGITS], HashForAds::hash(phone: '00234 (803) 123-4567'));
        self::assertSame(['hashedPhoneE164' => self::H_E164, 'hashedPhoneDigits' => self::H_DIGITS], HashForAds::hash(null, "\t+2348031234567\n"));
        self::assertSame(['hashedEmail' => self::H_EMAIL], HashForAds::hash("\u{00A0}ADA.OBI@EXAMPLE.COM\u{2003}", null));
        self::assertSame([], HashForAds::hash());
    }

    /** The shared case ads_matching.hash_for_ads.final_sigma: a word-final capital sigma lowercases to ς. */
    public function testFinalSigmaHashesAsInTheOtherSdks(): void
    {
        self::assertSame(['hashedEmail' => '5275af8a7ea0dd27f22f530f43cbfb3b7c9b884852d9e5feb27369c2aaac5df5'], HashForAds::hash('ΟΔΟΣ@EXAMPLE.COM'));
        self::assertSame(['hashedEmail' => 'b9d231ae398776181c7ed7b21aa220050a51ef881d5e48a638805995d35269e5'], HashForAds::hash('ΣΑΣ.ΒΑΣ@EXAMPLE.GR'));
    }

    /** The shared case ads_matching.hash_for_ads.dotted_capital_i: İ lowercases to i + U+0307. */
    public function testDottedCapitalIHashesAsInTheOtherSdks(): void
    {
        self::assertSame(['hashedEmail' => '21b3d4ad954ffe193659bcdcff92053ab646244b3898969a09265d00b2af7ba4'], HashForAds::hash('İSTANBUL@EXAMPLE.COM'));
        self::assertSame(['hashedEmail' => '7aa9679736a8573a924d89e7dcc0ccbc16be1a1ce3ffa31431d08735aff7859c'], HashForAds::hash('İΣ@EXAMPLE.COM'));
    }

    /** @return iterable<string, array{string, string}> what JavaScript's toLowerCase() and Python's lower() give */
    public static function lowered(): iterable
    {
        yield 'end of a word' => ['ΟΔΟΣ@EXAMPLE.COM', 'οδος@example.com'];
        yield 'across a dot' => ['ΣΑΣ.ΒΑΣ@EXAMPLE.GR', 'σασ.βας@example.gr'];
        yield 'no letter before' => ['Σ@EXAMPLE.COM', 'σ@example.com'];
        yield 'combining mark after' => ["ΑΣ\u{0301}@X", "ας\u{0301}@x"];
        yield 'combining mark then letter' => ["ΑΣ\u{0301}Β@X", "ασ\u{0301}β@x"];
        yield 'cased modifier letter is skipped before' => ["\u{02B0}Σ@X", "\u{02B0}σ@x"];
        yield 'cased modifier letter is skipped after' => ["ΑΣ\u{02B0}@X", "ας\u{02B0}@x"];
        yield 'two sigmas' => ['ΑΣ.Σ@X', 'ασ.ς@x'];
        yield 'soft hyphen' => ["Α\u{00AD}Σ@X", "α\u{00AD}ς@x"];
        yield 'astral letter before' => ["\u{1D400}Σ@X", "\u{1D400}ς@x"];
        yield 'astral letter after' => ["ΑΣ\u{1D400}@X", "ασ\u{1D400}@x"];
        yield 'digit before' => ['1Σ@X', '1σ@x'];
        yield 'dotted capital i' => ['İSTANBUL@X', "i\u{0307}stanbul@x"];
        yield 'sigma after a dotted capital i' => ['İΣ@X', "i\u{0307}ς@x"];
        yield 'sigmas around a dotted capital i' => ['ΣİΣ@X', "σi\u{0307}ς@x"];
    }

    #[DataProvider('lowered')]
    public function testLowercasingAppliesFinalSigma(string $email, string $lowered): void
    {
        self::assertSame(['hashedEmail' => hash('sha256', $lowered)], HashForAds::hash($email));
    }

    /** @return iterable<string, array{string, string}> */
    public static function refused(): iterable
    {
        yield 'national' => ['phone', '0803 123 4567'];
        yield 'no plus' => ['phone', '2348031234567'];
        yield 'too short' => ['phone', '+12345'];
        yield 'leading zero' => ['phone', '+0803 123 4567'];
        yield 'too long' => ['phone', '+1234567890123456'];
        yield 'empty phone' => ['phone', ''];
        yield 'no at' => ['email', 'ada.obi.example.com'];
        yield 'blank email' => ['email', '   '];
    }

    #[DataProvider('refused')]
    public function testRefusedWithoutEchoing(string $field, string $input): void
    {
        try {
            'email' === $field ? HashForAds::hash($input) : HashForAds::hash(null, $input);
            self::fail('expected InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('invalid_argument', $e->getErrorCode());
            self::assertSame($field, $e->getParam());
            self::assertNull($e->getHttpStatus());
            if ('' !== trim($input)) {
                self::assertStringNotContainsString(trim($input), $e->getMessage());
            }
        }
    }

    public function testGoalWireAndLocalRefusal(): void
    {
        $http = new RecordingClient();
        $c = $this->client($http);
        $c->goals->send('account_opened', ['reference' => 'APP-1', 'clickId' => self::CLICK] + HashForAds::hash('ada.obi@example.com', '+2348031234567'));
        self::assertEquals([[
            'goal' => 'account_opened',
            'reference' => 'APP-1',
            'click_id' => self::CLICK,
            'hashed_email' => self::H_EMAIL,
            'hashed_phone_e164' => self::H_E164,
            'hashed_phone_digits' => self::H_DIGITS,
        ]], $http->bodies());
        foreach ([['hashedEmail', 'hashed_email', strtoupper(self::H_EMAIL)], ['hashedPhoneE164', 'hashed_phone_e164', '+2348031234567'], ['hashedPhoneDigits', 'hashed_phone_digits', substr(self::H_DIGITS, 1)]] as [$option, $field, $value]) {
            try {
                $c->goals->send('account_opened', ['reference' => 'APP-2', $option => $value]);
                self::fail('expected InvalidRequestException');
            } catch (InvalidRequestException $e) {
                self::assertSame('invalid_hashed_identifier', $e->getErrorCode());
                self::assertSame($field, $e->getParam());
                self::assertStringNotContainsString($value, $e->getMessage());
            }
        }
        try {
            $c->goals->sendBatch([['goal' => 'account_opened', 'reference' => 'APP-1'], ['goal' => 'account_opened', 'reference' => 'APP-2', 'hashedPhoneDigits' => 'abc']]);
            self::fail('expected InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('invalid_hashed_identifier', $e->getErrorCode());
            self::assertSame(1, $e->getIndex());
        }
        try {
            $c->conversions->create(['external_id' => 'ORD-1', 'hashed_email' => 'ada@example.com']);
            self::fail('expected InvalidRequestException');
        } catch (InvalidRequestException $e) {
            self::assertSame('invalid_hashed_identifier', $e->getErrorCode());
            self::assertSame('hashed_email', $e->getParam());
        }
        self::assertCount(1, $http->requests);
    }

    public function testGoalNeverLogsHashes(): void
    {
        $http = new RecordingClient();
        $logger = new class extends \Psr\Log\AbstractLogger {
            public string $text = '';

            public function log($level, string|\Stringable $message, array $context = []): void
            {
                $this->text .= $message . json_encode($context) . "\n";
            }
        };
        $seen = [];
        $c = $this->client($http, ['logger' => $logger, 'onError' => static function (ClikgateException $e, ErrorContext $ctx) use (&$seen): void {
            $seen[] = [$e->getErrorCode(), $e->getMessage(), json_encode($ctx->events)];
        }]);
        $c->goal('account_opened', ['reference' => 'APP-1', 'hashedEmail' => self::H_EMAIL, 'hashedPhoneE164' => strtoupper(self::H_E164)]);
        $c->goal('account_opened', ['reference' => 'APP-2', 'hashedEmail' => self::H_EMAIL, 'hashedPhoneDigits' => self::H_DIGITS]);
        self::assertSame(['invalid_hashed_identifier'], \array_map(static fn(array $s): mixed => $s[0], $seen));
        self::assertSame(self::H_DIGITS, $http->bodies()[0]['hashed_phone_digits'] ?? null);
        $shown = $logger->text . json_encode($seen);
        foreach ([self::H_EMAIL, self::H_E164, strtoupper(self::H_E164), self::H_DIGITS] as $h) {
            self::assertStringNotContainsString($h, $shown);
        }
    }

    public function testPrivateModeGuardAllowsHashesNotCustomer(): void
    {
        $http = new RecordingClient();
        $c = $this->client($http, ['privateMode' => true]);
        $c->goals->send('account_opened', ['reference' => 'APP-1', 'hashedEmail' => self::H_EMAIL]);
        $c->goals->sendBatch([['goal' => 'account_opened', 'reference' => 'APP-2', 'hashedPhoneE164' => self::H_E164, 'hashedPhoneDigits' => self::H_DIGITS]]);
        $c->conversions->create(['external_id' => 'ORD-1', 'goal' => 'order_paid', 'hashed_phone_e164' => self::H_E164, 'hashed_phone_digits' => self::H_DIGITS]);
        try {
            $c->conversions->create(['external_id' => 'ORD-2', 'customer' => ['email' => 'ada@example.com']]);
            self::fail('expected PrivateModeFieldRejectedException');
        } catch (PrivateModeFieldRejectedException $e) {
            self::assertSame('customer', $e->getParam());
        }
        self::assertCount(3, $http->requests);
        self::assertSame(self::H_DIGITS, $http->bodies()[2]['hashed_phone_digits'] ?? null);
    }
}
