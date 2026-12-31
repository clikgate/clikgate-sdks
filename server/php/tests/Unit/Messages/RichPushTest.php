<?php

declare(strict_types=1);

namespace Clikgate\Tests\Unit\Messages;

use Clikgate\Messages\Filler;
use Clikgate\Messages\PushContent;
use Clikgate\Messages\PushMessage;
use Clikgate\Messages\RichPush;
use Clikgate\Messages\RichPushData;
use Clikgate\Messages\SendRequest;
use Clikgate\Tests\Unit\Connectors\Cases;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/** Rich push from your own server: the shared vectors (conformance/vectors/rich-push-cases.json), the helper and what a dump shows. */
final class RichPushTest extends TestCase
{
    /** @return list<array<string, mixed>> */
    private static function cases(): array
    {
        $file = json_decode((string) file_get_contents(__DIR__ . '/../../../../conformance/vectors/rich-push-cases.json'), true, 512, \JSON_THROW_ON_ERROR);
        self::assertIsArray($file);
        self::assertIsArray($file['cases']);

        /** @var list<array<string, mixed>> */
        return $file['cases'];
    }

    /** @return array<string, mixed>|null */
    private static function richWire(?RichPush $r): ?array
    {
        return null === $r ? null : [
            'design_id' => $r->designId, 'version' => $r->version, 'variant' => $r->variant, 'group' => $r->group, 'template' => $r->template,
            'android_data' => $r->androidData, 'values' => $r->values, 'expires_at' => $r->expiresAt,
        ];
    }

    /** @return array<string, mixed>|null */
    private static function helperWire(?RichPushData $d): ?array
    {
        return null === $d ? null : ['data' => $d->data, 'data_only' => $d->dataOnly, 'apns' => $d->apns, 'collapse_id' => $d->collapseId, 'expires_at' => $d->expiresAt];
    }

    private static function plain(?RichPush $rich = null): PushMessage
    {
        return new PushMessage('srq_1', 'c', false, null, null, null, '2026-10-27T11:59:00Z', null, new PushContent(null, 'Hi', 'Hi', null, null, $rich));
    }

    public function testThereAreCases(): void
    {
        self::assertGreaterThanOrEqual(30, \count(self::cases()));
    }

    /** @return iterable<string, array{array<string, mixed>}> */
    public static function vectors(): iterable
    {
        foreach (self::cases() as $case) {
            yield Cases::text($case['id']) => [$case];
        }
    }

    /** @param array<string, mixed> $case */
    #[DataProvider('vectors')]
    public function testVector(array $case): void
    {
        $id = Cases::text($case['id']);
        $request = SendRequest::read($case['request']);
        self::assertNotNull($request, $id);
        $values = $case['values'];
        self::assertIsArray($values);
        $filler = new Filler($request->variables, $values, $request->style);
        $content = $request->filled($filler);
        self::assertSame([], $filler->missing(), $id);
        self::assertInstanceOf(PushContent::class, $content);
        Cases::same($case['rich'], self::richWire($content->rich), "{$id}: rich");
        Cases::same($case['helper'], self::helperWire(RichPush::data($request->message(null, $content))), "{$id}: helper");
    }

    public function testCgXIsWrittenByHand(): void
    {
        self::assertSame('{"ends_at":5,"reward_amount":"a\"b\\\\c é <&/>"}', RichPush::valuesJson(['reward_amount' => 'a"b\c é <&/>', 'ends_at' => 5]));
        self::assertSame('{}', RichPush::valuesJson([]));
    }

    public function testAPlainPushHasNoRichData(): void
    {
        $plain = self::plain();
        self::assertNull($plain->push->rich);
        self::assertNull(RichPush::data($plain));
    }

    public function testAMissingValueSkipsTheMessageAsInAnyOtherField(): void
    {
        $case = self::cases()[3];
        $request = SendRequest::read($case['request']);
        self::assertNotNull($request);
        $filler = new Filler($request->variables, [], $request->style);
        $request->filled($filler);
        self::assertSame(['due_at', 'amount_due'], $filler->missing());
    }

    public function testValuesAreNeverShown(): void
    {
        $rich = new RichPush('iam_1', 1, null, 'pug_1', 'countdown', true, ['reward_amount' => 'secret amount'], null);
        $message = self::plain($rich);
        $data = RichPush::data($message);
        self::assertNotNull($data);
        foreach ([$rich, $message->push, $message, $data] as $value) {
            ob_start();
            var_dump($value);
            $shown = (string) ob_get_clean() . print_r($value, true) . json_encode($value);
            self::assertStringNotContainsString('secret', $shown);
        }
    }
}
