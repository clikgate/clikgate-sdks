<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One page of `websiteMessages->listPage()`. */
final class WebsiteMessagePage extends Model
{
    public readonly string $object;
    /** @var list<WebsiteMessage> */
    public readonly array $data;
    public readonly bool $hasMore;
    public readonly ?string $nextCursor;
    public readonly ?int $liveMessages;
    /** Live messages the plan allows; null when there is no limit. */
    public readonly ?int $liveMessageLimit;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->data = \array_map(static fn(array $x): WebsiteMessage => new WebsiteMessage($x), self::maps($data, 'data'));
        $this->hasMore = self::bool($data, 'has_more') ?? false;
        $this->nextCursor = self::str($data, 'next_cursor');
        $this->liveMessages = self::int($data, 'live_messages');
        $this->liveMessageLimit = self::int($data, 'live_message_limit');
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('data', $wire)) {
            $out['data'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->data);
        }

        return $out;
    }
}
