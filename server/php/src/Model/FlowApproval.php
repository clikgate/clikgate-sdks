<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A flow's approval: whether publishing needs one, who asked and who approved or rejected. */
final class FlowApproval extends Model
{
    public readonly bool $required;
    public readonly ?string $submittedBy;
    public readonly ?string $submittedAt;
    public readonly ?string $approvedBy;
    public readonly ?string $approvedAt;
    public readonly ?string $rejectionReason;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->required = self::bool($data, 'required') ?? false;
        $this->submittedBy = self::str($data, 'submitted_by');
        $this->submittedAt = self::str($data, 'submitted_at');
        $this->approvedBy = self::str($data, 'approved_by');
        $this->approvedAt = self::str($data, 'approved_at');
        $this->rejectionReason = self::str($data, 'rejection_reason');
    }
}
