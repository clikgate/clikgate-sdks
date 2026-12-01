<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What an approval callback is asked about: the request as Clikgate sent it, with the hash that names its
 * documents, and the two ways to answer for the documents a person decided about.
 *
 * ```php
 * 'approve' => function (ApprovalRequest $request): array|string {
 *     // Your tool keeps each decision with the hash of the documents the person saw, never by the ID alone
 *     $decision = $myApprovals->find($request->id);
 *     return match ($decision?->answer) {
 *         'yes' => $request->approve($decision->documentsSha256, $decision->by),
 *         'no' => $request->refuse($decision->documentsSha256, $decision->by),
 *         default => 'pending',
 *     };
 * },
 * ```
 *
 * `approve()` and `refuse()` take the hash your tool stored when the person decided: the answer counts only when
 * it is the hash of the documents in front of the signer now, so a decision can never move to other documents.
 * The bare words `approved` and `refused`, and an answer for other documents, count as `pending`. Reading it as an
 * array (`$request['documents_sha256']`) gives the fields by their names in the request.
 *
 * @phpstan-import-type Person from SigningRequest
 *
 * @implements \ArrayAccess<string, mixed>
 */
final class ApprovalRequest implements \ArrayAccess, \JsonSerializable
{
    /**
     * @param Person               $publisher
     * @param Person|null          $approver
     * @param array<string, mixed> $info
     * @param list<string>         $documents the canonical text of each document
     */
    public function __construct(
        public readonly string $id,
        public readonly string $purpose,
        public readonly string $mode,
        public readonly string $organizationId,
        public readonly array $publisher,
        public readonly ?array $approver,
        public readonly array $info,
        public readonly array $documents,
        public readonly string $documentsSha256,
    ) {}

    /**
     * `['decision' => 'approved', 'documents_sha256' => …]` for the documents your tool approved: `$documentsSha256`
     * is the hash it stored when the person decided. Without a hash the answer names nothing and counts for nothing.
     *
     * @return array{decision: string, documents_sha256?: string, approver?: string}
     */
    public function approve(?string $documentsSha256, ?string $approver = null): array
    {
        return self::tied('approved', $documentsSha256, $approver);
    }

    /**
     * `['decision' => 'refused', 'documents_sha256' => …]`, in the same way.
     *
     * @return array{decision: string, documents_sha256?: string, approver?: string}
     */
    public function refuse(?string $documentsSha256, ?string $approver = null): array
    {
        return self::tied('refused', $documentsSha256, $approver);
    }

    /** @return array{decision: string, documents_sha256?: string, approver?: string} */
    private static function tied(string $decision, ?string $documentsSha256, ?string $approver): array
    {
        $answer = ['decision' => $decision];
        if (null !== $documentsSha256) {
            $answer['documents_sha256'] = $documentsSha256;
        }

        return null === $approver ? $answer : $answer + ['approver' => $approver];
    }

    /**
     * The request as the approval webhook is sent it.
     *
     * @return array{id: string, purpose: string, mode: string, organization_id: string, publisher: Person, approver: Person|null, info: array<string, mixed>, documents: list<string>, documents_sha256: string}
     */
    public function toArray(): array
    {
        return [
            'id' => $this->id,
            'purpose' => $this->purpose,
            'mode' => $this->mode,
            'organization_id' => $this->organizationId,
            'publisher' => $this->publisher,
            'approver' => $this->approver,
            'info' => $this->info,
            'documents' => $this->documents,
            'documents_sha256' => $this->documentsSha256,
        ];
    }

    /** @return array<string, mixed> */
    public function jsonSerialize(): array
    {
        return $this->toArray();
    }

    public function offsetExists(mixed $offset): bool
    {
        return \array_key_exists((string) $offset, $this->toArray());
    }

    public function offsetGet(mixed $offset): mixed
    {
        return $this->toArray()[(string) $offset] ?? null;
    }

    public function offsetSet(mixed $offset, mixed $value): void
    {
        throw new \LogicException('An approval request is read-only');
    }

    public function offsetUnset(mixed $offset): void
    {
        throw new \LogicException('An approval request is read-only');
    }
}
