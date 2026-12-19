<?php

declare(strict_types=1);

namespace Clikgate\Exception;

/**
 * `messages->fill()`: variables of the content have neither a value nor a fallback (`missing_variable`). It holds the
 * names only, never the content or a value.
 */
final class MissingVariablesException extends ClikgateException
{
    /** @param list<string> $names */
    public function __construct(private readonly array $names)
    {
        parent::__construct(\sprintf('No value and no fallback for %s.', implode(', ', $names)), 'missing_variable');
    }

    /**
     * Every such name once, in order of first use.
     *
     * @return list<string>
     */
    public function getNames(): array
    {
        return $this->names;
    }
}
