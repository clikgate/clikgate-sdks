<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What an approval callback is asked about: the request as Clikgate sent it, with the hash that names its
 * documents, and the two answers that are tied to exactly these documents, ready to return.
 *
 * ```php
 * 'approve' => function (ApprovalRequest $request): array|string {
 *     $decision = $myApprovals->find($request->documentsSha256);   // keep decisions by the hash, never by the ID alone
 *     return match ($decision) {
 *         'yes' => $request->approve('ada@example.com'),
 *         'no' => $request->refuse('ada@example.com'),
 *         default => 'pending',
 *     };
 * },
 * ```
 *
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
     * `['decision' => 'approved', 'documents_sha256' => …]` for exactly these documents.
     *
     * @return array{decision: string, documents_sha256: string, approver?: string}
     */
    public function approve(?string $approver = null): array
    {
        return $this->tied('approved', $approver);
    }

    /**
     * `['decision' => 'refused', 'documents_sha256' => …]` for exactly these documents.
     *
     * @return array{decision: string, documents_sha256: string, approver?: string}
     */
    public function refuse(?string $approver = null): array
    {
        return $this->tied('refused', $approver);
    }

    /** @return array{decision: string, documents_sha256: string, approver?: string} */
    private function tied(string $decision, ?string $approver): array
    {
        $answer = ['decision' => $decision, 'documents_sha256' => $this->documentsSha256];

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
