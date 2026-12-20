<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A segment: a named group of customers defined by rules, or a manual group (`kind` `manual`). */
final class Segment extends Model
{
    /** `seg_…` */
    public readonly string $id;
    public readonly string $name;
    public readonly ?string $description;
    /** `rules` (members follow the rules) or `manual` (people are added and removed by you). */
    public readonly string $kind;
    /** @var array<string, mixed> `match` (all or any) and `conditions`; empty for a manual group */
    public readonly array $rules;
    /** The ready-made segment this started as, or null. */
    public readonly ?string $readyMade;
    /** Rules that change with time alone; rechecked every hour. */
    public readonly bool $timeBased;
    /** Customers in it now: always the exact number. */
    public readonly ?int $size;
    /** "1,204 customers now" or "3 customers now". */
    public readonly string $sizeText;
    public readonly ?string $sizeUpdatedAt;
    public readonly ?string $lastRecountAt;
    public readonly string $createdAt;
    public readonly string $updatedAt;
    public readonly bool $livemode;
    private readonly bool $emptyRules;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->id = self::string($data, 'id');
        $this->name = self::string($data, 'name');
        $this->description = self::str($data, 'description');
        $this->kind = self::str($data, 'kind') ?? 'rules';
        $this->rules = self::map($data, 'rules') ?? [];
        $this->readyMade = self::str($data, 'ready_made');
        $this->timeBased = self::bool($data, 'time_based') ?? false;
        $this->size = self::int($data, 'size');
        $this->sizeText = self::string($data, 'size_text');
        $this->sizeUpdatedAt = self::str($data, 'size_updated_at');
        $this->lastRecountAt = self::str($data, 'last_recount_at');
        $this->createdAt = self::string($data, 'created_at');
        $this->updatedAt = self::string($data, 'updated_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
        $this->emptyRules = \array_key_exists('rules', $data) && [] === $data['rules'];
    }

    /** A manual group's empty `rules` stays a JSON object (`{}`) in `toArray()` and `json_encode`. */
    protected function derived(): array
    {
        return $this->emptyRules ? ['rules' => new \stdClass()] : [];
    }
}
