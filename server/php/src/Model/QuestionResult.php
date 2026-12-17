<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One question's results. Groups of 1 to 9 people are null ("Fewer than 10"). */
final class QuestionResult extends Model
{
    public readonly string $questionId;
    /** People who answered (not skipped); null when fewer than 10. */
    public readonly ?int $responses;
    public readonly string $responsesText;
    public readonly bool $responsesWithheld;
    public readonly ?int $skipped;
    /** @var list<OptionResult> choice questions */
    public readonly array $options;
    /** Rating questions, when 10 or more answered. */
    public readonly ?float $averageRating;
    /** @var list<OptionResult> rating questions: `optionId` "1" to "5" */
    public readonly array $ratings;
    /** Short-text questions: answers with text; null when fewer than 10. */
    public readonly ?int $textAnswers;
    public readonly AnonymousQuestionResult $anonymous;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->questionId = self::string($data, 'question_id');
        $this->responses = self::int($data, 'responses');
        $this->responsesText = self::string($data, 'responses_text');
        $this->responsesWithheld = self::bool($data, 'responses_withheld') ?? false;
        $this->skipped = self::int($data, 'skipped');
        $this->options = OptionResult::listOf($data, 'options');
        $this->averageRating = self::float($data, 'average_rating');
        $this->ratings = OptionResult::listOf($data, 'ratings');
        $this->textAnswers = self::int($data, 'text_answers');
        $this->anonymous = new AnonymousQuestionResult(self::map($data, 'anonymous') ?? []);
    }
}
