<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Messages;

use Clikgate\Exception\InvalidRequestException;
use Clikgate\Exception\MissingVariablesException;
use Clikgate\Messages\ContentRules;
use Clikgate\Messages\Filler;
use Clikgate\Messages\SendRequest;
use Clikgate\Signing\JsonObject;
use Clikgate\Signing\RulesFile;
use PHPUnit\Framework\TestCase;

/** The text rules on a message's content (conformance/vectors/message-content-cases.json), and filling next to what the conformance suite covers. */
final class ContentTest extends TestCase
{
    private static function file(): \stdClass
    {
        $file = json_decode((string) file_get_contents(__DIR__ . '/../../../../conformance/vectors/message-content-cases.json'), false, 512, \JSON_THROW_ON_ERROR);
        self::assertInstanceOf(\stdClass::class, $file);

        return $file;
    }

    private static function check(\stdClass $settings, string $channel, string $style, mixed $variables, mixed $content): ?string
    {
        $request = SendRequest::read(Api::sms('srq_1', ['channel' => $channel, 'variable_style' => $style, 'variables' => $variables, $channel => $content]));
        self::assertNotNull($request, 'the request can be read');

        return ContentRules::refused(RulesFile::load($settings), $request);
    }

    private static function arrays(mixed $value): mixed
    {
        return json_decode(json_encode($value, \JSON_THROW_ON_ERROR), true, 512, \JSON_THROW_ON_ERROR);
    }

    public function testTheSharedContentCases(): void
    {
        $file = self::file();
        self::assertIsArray($file->cases);
        self::assertInstanceOf(\stdClass::class, $file->settings);
        $wrong = [];
        foreach ($file->cases as $item) {
            self::assertInstanceOf(\stdClass::class, $item);
            self::assertIsString($item->id);
            self::assertIsString($item->settings);
            self::assertIsString($item->channel);
            self::assertIsString($item->variable_style);
            $settings = $file->settings->{$item->settings};
            self::assertInstanceOf(\stdClass::class, $settings);
            $found = self::check($settings, $item->channel, $item->variable_style, self::arrays($item->variables), self::arrays($item->content));
            if ($found !== $item->code) {
                $wrong[$item->id] = $found;
            }
        }
        self::assertSame([], $wrong);
        self::assertGreaterThanOrEqual(90, \count($file->cases));
    }

    public function testTheTextRulesTakeALongEmailInReasonableTime(): void
    {
        $settings = self::file()->settings;
        self::assertInstanceOf(\stdClass::class, $settings);
        self::assertInstanceOf(\stdClass::class, $settings->own);
        self::assertInstanceOf(\stdClass::class, $settings->built_in);
        $variables = [['name' => 'first_name', 'source' => 'server', 'kind' => 'text', 'fallback' => 'there']];
        $row = '<table><tr><td style="color:#333">Hi {{first_name}}, your order number 12 is on its way &amp; will be there soon.</td></tr></table>';
        $from = hrtime(true);
        self::assertNull(self::check($settings->own, 'email', '{{ }}', $variables, ['subject' => 'Hello', 'html' => str_repeat($row, 800)]));
        self::assertLessThan(20, (hrtime(true) - $from) / 1e9);
        // Markup that is never closed is read once, not again from every place it starts at
        foreach (['<', '<a ', '<!--', '<a href="', '&#', '{{', '<style>', "\x01", '://', '<a x='] as $piece) {
            $from = hrtime(true);
            self::check($settings->built_in, 'email', '{{ }}', $variables, ['subject' => 'Hello', 'html' => str_repeat($piece, 20_000)]);
            self::assertLessThan(10, (hrtime(true) - $from) / 1e9, $piece);
        }
    }

    private static function fill(mixed $value, string $format = 'text'): string
    {
        return (new Api())->client()->messages->fill('{{first_name}}', ['first_name' => $value], ['format' => $format, 'variables' => [['name' => 'first_name', 'fallback' => '-']]]);
    }

    public function testFillTakesTextsAndWholeNumbersOnly(): void
    {
        self::assertSame('12', self::fill(12));
        self::assertSame('-3', self::fill(-3));
        self::assertSame((string) \PHP_INT_MAX, self::fill(\PHP_INT_MAX));
        foreach ([1.0, 1.5, \NAN, \INF, true, false, null, [], ['a'], "\xC3", new \stdClass(), static fn(): string => 'a', new \ArrayObject(['a']), new \RuntimeException('a'), new \DateTimeImmutable()] as $i => $value) {
            self::assertSame('-', self::fill($value), "value {$i}");
        }
        $broken = new class implements \Stringable {
            public function __toString(): string
            {
                throw new \LogicException('secret');
            }
        };
        self::assertSame('-', self::fill($broken));
    }

    public function testATextThatSaysItIsSafeIsEscapedLikeAnyOther(): void
    {
        $safe = new class implements \Stringable {
            public function toHtml(): string
            {
                return '<i>Ada</i>';
            }

            public function __toString(): string
            {
                return '<i>Ada</i>';
            }
        };
        self::assertSame('&lt;i&gt;Ada&lt;/i&gt;', self::fill($safe, 'html'));
        self::assertSame('<i>Ada</i>', self::fill($safe));
    }

    public function testWhatCleaningRemovesMustNotHideALink(): void
    {
        foreach (["www\u{202E}.bad.example", "https:\u{2066}//bad.example", "www\x00.bad.example", "http:\u{85}//bad.example", "WWW\x7F.bad.example", "www\u{2028}.bad.example"] as $value) {
            foreach (['html', 'text', 'line'] as $format) {
                self::assertSame('-', self::fill($value, $format), bin2hex($value));
            }
        }
    }

    public function testValuesThatMakeLinksWithoutEndAreNotPutIn(): void
    {
        // Each pass finds one link more: the fallback of the variable after it makes it
        $chain = static function (int $length): string {
            $content = 'Hi {{name}}';
            $variables = [['name' => 'name', 'fallback' => 'there']];
            $values = ['name' => 'Ada'];
            for ($i = 1; $i <= $length; ++$i) {
                $content .= " {{v{$i}}}" . ($i === $length ? '.com' : '{{v' . ($i + 1) . '}}');
                $variables[] = ['name' => "v{$i}", 'fallback' => '.com'];
                $values["v{$i}"] = 'bad';
            }

            return (new Api())->client()->messages->fill($content, $values, ['format' => 'text', 'variables' => $variables]);
        };
        self::assertStringStartsWith('Hi Ada .com.com', $chain(19));
        self::assertStringStartsWith('Hi there .com.com', $chain(20));
        self::assertStringStartsWith('Hi there .com.com', $chain(60));
    }

    public function testAValueThatLooksLikeAVariableOrAPatternIsText(): void
    {
        $messages = (new Api())->client()->messages;
        $variables = [['name' => 'a'], ['name' => 'b']];
        self::assertSame('{{b}}\1$0${1}$&{{a}}', $messages->fill('{{a}}{{b}}', ['a' => '{{b}}', 'b' => '\1$0${1}$&{{a}}'], ['format' => 'text', 'variables' => $variables]));
        self::assertSame('{{b}}', $messages->fill('{{a}}b}}', ['a' => '{{', 'b' => 'x'], ['format' => 'text', 'variables' => $variables]));
        self::assertSame('%b%', $messages->fill('%a%b%', ['a' => '%', 'b' => 'x'], ['format' => 'text', 'variables' => $variables, 'style' => '% %']));
        self::assertFalse(Filler::isName("first_name\n"), 'a name ends where the text does');
    }

    public function testLengthsAreCountedInCharacters(): void
    {
        self::assertSame(str_repeat('é', 1_000), self::fill(str_repeat('é', 1_000)));
        self::assertSame('-', self::fill(str_repeat('é', 1_001)));
        self::assertSame(str_repeat('😀', 1_000), self::fill(str_repeat('😀', 1_000)));
    }

    public function testTheErrorsOfFillHoldNamesOnly(): void
    {
        $messages = (new Api())->client()->messages;
        try {
            $messages->fill('Dear {{first_name}}, your balance is {{balance}} and {{first_name}}', ['first_name' => 'https://secret.example', 'balance' => 1.5], ['format' => 'html', 'variables' => [['name' => 'first_name'], ['name' => 'balance']]]);
            self::fail('It must throw.');
        } catch (MissingVariablesException $e) {
            self::assertSame(['first_name', 'balance'], $e->getNames());
            self::assertSame('missing_variable', $e->getErrorCode());
            self::assertNull($e->getHttpStatus());
            foreach (['secret.example', 'Dear', '1.5'] as $secret) {
                self::assertStringNotContainsString($secret, $e->getMessage());
            }
        }
        $bad = [
            'format' => [[], ['format' => 'HTML']],
            'style' => [['format' => 'text', 'style' => '<>']],
            'variables' => [['format' => 'text', 'variables' => 'ab'], ['format' => 'text', 'variables' => [['name' => 'a', 'kind' => 'html']]], ['format' => 'text', 'variables' => [[]]]],
        ];
        foreach ($bad as $param => $all) {
            foreach ($all as $options) {
                try {
                    $messages->fill('x', [], $options);
                    self::fail("{$param} must be refused.");
                } catch (InvalidRequestException $e) {
                    self::assertSame(['invalid_argument', $param], [$e->getErrorCode(), $e->getParam()]);
                }
            }
        }
    }

    public function testLongRunsOfSpacesTakeNoTime(): void
    {
        $from = hrtime(true);
        self::assertSame('-', self::fill('a' . str_repeat(' ', 2_000_000) . 'b'));
        self::assertNotSame('', self::fillContent('{{' . str_repeat(' ', 2_000_000)));
        self::assertNotSame('', self::fillContent(str_repeat('{{ ', 500_000)));
        self::assertLessThan(6, (hrtime(true) - $from) / 1e9);
    }

    private static function fillContent(string $content): string
    {
        return (new Api())->client()->messages->fill($content, [], ['format' => 'text', 'variables' => [['name' => 'first_name']]]);
    }

    public function testFillOfAClientUsesItsStyleAndItsVariables(): void
    {
        $messages = (new Api())->client(['messages' => ['variableStyle' => '*| |*']])->messages;
        $messages->setVariables([['name' => 'first_name', 'description' => 'The first name']]);
        $values = ['first_name' => 'A&B', 'unsubscribe_url' => 'https://shop.example/stop?a=1&b=2'];
        self::assertSame('A&amp;B https://shop.example/stop?a=1&amp;b=2 *|other|*', $messages->fill('*|first_name|* *|unsubscribe_url|* *|other|*', $values, ['format' => 'html']));
    }

    public function testWhatCannotBeReadIsNotARequest(): void
    {
        self::assertNotNull(SendRequest::read(Api::sms('srq_1')));
        self::assertNotNull(SendRequest::read(JsonObject::decode(json_encode(Api::sms('srq_1'), \JSON_THROW_ON_ERROR))));
        $bad = [
            ['sms' => ['text' => "Hi \xED\xA0\x80"]], ['sms' => ['text' => 5]], ['sms' => []], ['protocol' => 2], ['protocol' => 1.0], ['livemode' => 0], ['customer_id' => ''],
            ['expires_at' => '2099-01-01T00:00:00'], ['expires_at' => '2099-02-30T00:00:00Z'], ['expires_at' => "2099-01-01T00:00:00Z\n"], ['variable_style' => '<>'],
        ];
        foreach ($bad as $i => $extra) {
            self::assertNull(SendRequest::read(Api::sms('srq_1', $extra)), "request {$i}");
        }
        $offset = SendRequest::read(Api::sms('srq_1', ['expires_at' => '2026-10-26T14:30:00.5+02:30']));
        self::assertSame(1_793_016_000_500, $offset?->expiresMs);
    }
}
