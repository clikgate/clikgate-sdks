<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Http\ApiRequest;
use Clikgate\Http\Requester;
use Clikgate\Model\QuestionAnswer;
use Clikgate\Model\QuestionAnswerPage;
use Clikgate\Model\QuestionSummary;

/**
 * Answers to the question blocks of your in-app messages (SPEC section 35): choices, ratings, short text (masked) and
 * skips, by message or by your own customer ID, and the results per question. Groups of 1 to 9 people are never
 * shown as numbers. Customer IDs are sent in the request body, never in a URL, and the SDK never logs them.
 */
final class QuestionAnswers
{
    /** @internal */
    public function __construct(private readonly Core $core) {}

    /**
     * One page of a message's answers, newest first. The next page: `listPage($messageId, ['startingAfter' => $page->nextCursor])`.
     *
     * ```php
     * $page = $clikgate->questionAnswers->listPage('iam_01J…', ['questionId' => 'q_size', 'limit' => 200]);
     * ```
     *
     * @param array{questionId?: ?string, limit?: ?int, startingAfter?: ?string} $options
     * @param array<string, mixed>                                              $requestOptions
     */
    public function listPage(string $messageId, array $options = [], array $requestOptions = []): QuestionAnswerPage
    {
        $query = Referrals::defined([
            'message_id' => Requester::requireId($messageId, 'message_id'),
            'question_id' => $options['questionId'] ?? null,
            'limit' => $options['limit'] ?? null,
            'starting_after' => $options['startingAfter'] ?? null,
        ]);

        return new QuestionAnswerPage($this->send(new ApiRequest('GET', '/v1/question-answers', $query), $requestOptions));
    }

    /**
     * Iterate over every answer to a message, newest first, fetching pages lazily.
     *
     * ```php
     * foreach ($clikgate->questionAnswers->list('iam_01J…') as $answer) {
     *     echo $answer->questionId, ' ', implode(',', $answer->optionIds), ' ', $answer->customerId, "\n";
     * }
     * ```
     *
     * @param array{questionId?: ?string, limit?: ?int} $options
     * @param array<string, mixed>                      $requestOptions
     *
     * @return \Generator<int, QuestionAnswer>
     */
    public function list(string $messageId, array $options = [], array $requestOptions = []): \Generator
    {
        Requester::requireId($messageId, 'message_id');

        return $this->iterate($messageId, $options, $requestOptions);
    }

    /**
     * One page of a customer's answers by your own customer ID (sent in the body, never in a URL), newest first. The
     * next page: `lookupPage($customerId, [...$options, 'startingAfter' => $page->nextCursor])`.
     *
     * ```php
     * $page = $clikgate->questionAnswers->lookupPage((string) $user->id, ['messageId' => 'iam_01J…']);
     * ```
     *
     * @param array{messageId?: ?string, limit?: ?int, startingAfter?: ?string} $options
     * @param array<string, mixed>                                             $requestOptions
     */
    public function lookupPage(string $customerId, array $options = [], array $requestOptions = []): QuestionAnswerPage
    {
        $body = ['customer_id' => Requester::requireId($customerId, 'customer_id')] + Referrals::defined([
            'message_id' => $options['messageId'] ?? null,
            'limit' => $options['limit'] ?? null,
            'starting_after' => $options['startingAfter'] ?? null,
        ]);

        return new QuestionAnswerPage($this->send((new ApiRequest('POST', '/v1/question-answers/lookup'))->withBody($body), $requestOptions));
    }

    /**
     * Iterate over every answer of one customer, newest first, fetching pages lazily (each page is a POST with the
     * previous page's cursor in the body).
     *
     * ```php
     * foreach ($clikgate->questionAnswers->lookup((string) $user->id) as $answer) { echo $answer->messageId, "\n"; }
     * ```
     *
     * @param array{messageId?: ?string, limit?: ?int} $options
     * @param array<string, mixed>                     $requestOptions
     *
     * @return \Generator<int, QuestionAnswer>
     */
    public function lookup(string $customerId, array $options = [], array $requestOptions = []): \Generator
    {
        Requester::requireId($customerId, 'customer_id');

        return $this->iterateLookup($customerId, $options, $requestOptions);
    }

    /**
     * @param array{messageId?: ?string, limit?: ?int} $options
     * @param array<string, mixed>                     $requestOptions
     *
     * @return \Generator<int, QuestionAnswer>
     */
    private function iterateLookup(string $customerId, array $options, array $requestOptions): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->lookupPage($customerId, ['messageId' => $options['messageId'] ?? null, 'limit' => $options['limit'] ?? null, 'startingAfter' => $cursor], $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /**
     * The results of a message's questions: responses, count and share per option, average rating, and the anonymous
     * totals. Groups of 1 to 9 are null ("Fewer than 10").
     *
     * ```php
     * $summary = $clikgate->questionAnswers->summary('iam_01J…');
     * foreach ($summary->questions as $q) { echo $q->questionId, ' ', $q->responsesText, "\n"; }
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function summary(string $messageId, array $requestOptions = []): QuestionSummary
    {
        $query = ['message_id' => Requester::requireId($messageId, 'message_id')];

        return new QuestionSummary($this->send(new ApiRequest('GET', '/v1/question-answers/summary', $query), $requestOptions));
    }

    /**
     * A message's answers as a CSV file (the file's text). The `text` column is filled only for Owners and Admins.
     * Recorded in your organisation's audit log.
     *
     * ```php
     * file_put_contents('answers.csv', $clikgate->questionAnswers->export('iam_01J…'));
     * ```
     *
     * @param array<string, mixed> $requestOptions
     */
    public function export(string $messageId, array $requestOptions = []): string
    {
        $query = ['message_id' => Requester::requireId($messageId, 'message_id')];

        return $this->core->requester->send((new ApiRequest('GET', '/v1/question-answers/export', $query))->withOptions($requestOptions))->body;
    }

    /**
     * @param array{questionId?: ?string, limit?: ?int} $options
     * @param array<string, mixed>                      $requestOptions
     *
     * @return \Generator<int, QuestionAnswer>
     */
    private function iterate(string $messageId, array $options, array $requestOptions): \Generator
    {
        $cursor = null;
        while (true) {
            $page = $this->listPage($messageId, ['questionId' => $options['questionId'] ?? null, 'limit' => $options['limit'] ?? null, 'startingAfter' => $cursor], $requestOptions);
            yield from $page->data;
            if (!$page->hasMore || null === $page->nextCursor || '' === $page->nextCursor) {
                return;
            }
            $cursor = $page->nextCursor;
        }
    }

    /**
     * @param array<string, mixed> $requestOptions
     *
     * @return array<string, mixed>
     */
    private function send(ApiRequest $req, array $requestOptions): array
    {
        [, $data] = $this->core->requester->request($req->withOptions($requestOptions));

        return Links::arr($data);
    }
}
