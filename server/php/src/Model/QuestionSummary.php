<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The results of a message's questions. */
final class QuestionSummary extends Model
{
    public readonly string $messageId;
    /** People who answered at least one question; null when fewer than 10. */
    public readonly ?int $people;
    public readonly string $peopleText;
    /** @var list<QuestionResult> */
    public readonly array $questions;
    /** Reveals by people Clikgate doesn't know; null when 1 to 9. */
    public readonly ?int $anonymousReveals;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->messageId = self::string($data, 'message_id');
        $this->people = self::int($data, 'people');
        $this->peopleText = self::string($data, 'people_text');
        $this->questions = \array_map(static fn(array $m): QuestionResult => new QuestionResult($m), self::maps($data, 'questions'));
        $this->anonymousReveals = self::int($data, 'anonymous_reveals');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
