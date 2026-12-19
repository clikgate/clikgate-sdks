<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Messages\Note;
use Clikgate\Messages\SendOutcome;

/**
 * What became of one call, and what this server's log says about it: a status and a code, never a text.
 *
 * @internal
 */
final class Result
{
    private const CODE = '/\A[A-Za-z0-9_.-]{1,60}\z/';

    /**
     * @param bool $gone the device token it was for is gone for good
     * @param bool $last nothing can be sent to the devices after this one either
     */
    private function __construct(public readonly SendOutcome $outcome, public readonly string $note, public readonly bool $gone = false, public readonly bool $last = false) {}

    public static function of(SendOutcome $outcome, int|string $status, #[\SensitiveParameter] mixed $code = null, bool $gone = false): self
    {
        $shown = \is_int($code) ? (string) $code : $code;

        return new self($outcome, \is_string($shown) && 1 === preg_match(self::CODE, $shown) ? "{$status} {$shown}" : (string) $status, $gone);
    }

    public function last(): self
    {
        return new self($this->outcome, $this->note, $this->gone, true);
    }

    /** There was a 2xx, and whether it was taken can't be read from it. */
    public static function unreadable(): self
    {
        return self::of(SendOutcome::failed('internal'), 'unreadable');
    }

    /** The outcome a connector gives back, with its note for the log. */
    public function told(string $connector): SendOutcome
    {
        return 'accepted' === $this->outcome->status ? $this->outcome : Note::add($this->outcome, "{$connector}: {$this->note}");
    }
}
