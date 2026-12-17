<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Answers from people Clikgate doesn't know: totals only, never their words. */
final class AnonymousQuestionResult extends Model
{
    public readonly ?int $responses;
    public readonly string $responsesText;
    public readonly bool $responsesWithheld;
    public readonly ?int $skipped;
    /** @var list<OptionResult> */
    public readonly array $options;
    /** @var list<OptionResult> */
    public readonly array $ratings;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->responses = self::int($data, 'responses');
        $this->responsesText = self::string($data, 'responses_text');
        $this->responsesWithheld = self::bool($data, 'responses_withheld') ?? false;
        $this->skipped = self::int($data, 'skipped');
        $this->options = OptionResult::listOf($data, 'options');
        $this->ratings = OptionResult::listOf($data, 'ratings');
    }
}
