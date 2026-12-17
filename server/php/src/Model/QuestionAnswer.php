<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One answer to a question block of an in-app message. */
final class QuestionAnswer extends Model
{
    /** `qan_…` */
    public readonly string $id;
    /** The message (`iam_…`). */
    public readonly string $messageId;
    /** The question block's id inside the message. */
    public readonly string $questionId;
    /** @var list<string> chosen options (single or multiple choice); empty otherwise */
    public readonly array $optionIds;
    /** 1 to 5 for a rating question. */
    public readonly ?int $rating;
    /** A short-text answer, masked (`[phone]`, `[email]`, `[number]`); null when not allowed. */
    public readonly ?string $text;
    /** The person skipped this (optional) question. */
    public readonly bool $skipped;
    /** `inapp` or `web`. */
    public readonly string $channel;
    /** The Customer Trail id (`ctm_…`) when the person has one. */
    public readonly ?string $customer;
    /** Your customer ID; null for anonymous people and in private mode. */
    public readonly ?string $customerId;
    public readonly string $answeredAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->messageId = self::string($data, 'message_id');
        $this->questionId = self::string($data, 'question_id');
        $this->optionIds = self::strings($data, 'option_ids');
        $this->rating = self::int($data, 'rating');
        $this->text = self::str($data, 'text');
        $this->skipped = self::bool($data, 'skipped') ?? false;
        $this->channel = self::string($data, 'channel');
        $this->customer = self::str($data, 'customer');
        $this->customerId = self::str($data, 'customer_id');
        $this->answeredAt = self::string($data, 'answered_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
