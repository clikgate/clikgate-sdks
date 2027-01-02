<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** What must be fixed before a website message can be published. */
final class WebsiteMessageChecks extends Model
{
    public readonly string $object;
    public readonly bool $ready;
    public readonly bool $approvalRequired;
    /** @var list<WebsiteMessageProblem> */
    public readonly array $problems;
    public readonly ?string $languageSummary;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->ready = self::bool($data, 'ready') ?? false;
        $this->approvalRequired = self::bool($data, 'approval_required') ?? false;
        $this->problems = \array_map(static fn(array $x): WebsiteMessageProblem => new WebsiteMessageProblem($x), self::maps($data, 'problems'));
        $this->languageSummary = self::str($data, 'language_summary');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if (\array_key_exists('problems', $wire)) {
            $out['problems'] = \array_map(static fn(Model $x): array => $x->toArray(), $this->problems);
        }

        return $out;
    }
}
