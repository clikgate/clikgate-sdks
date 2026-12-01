<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The strict reader of {@see Canonical::parse()}. Offsets in errors are byte offsets.
 *
 * @internal
 */
final class CanonicalParser
{
    private int $at = 0;
    private readonly int $length;

    public function __construct(private readonly string $text)
    {
        $this->length = \strlen($text);
    }

    public function parse(): mixed
    {
        $value = $this->value(1);
        if ($this->at !== $this->length) {
            throw new CanonicalException('unexpected_character', $this->at);
        }

        return $value;
    }

    private function char(int $at): ?string
    {
        return $at < $this->length ? $this->text[$at] : null;
    }

    private function value(int $depth): mixed
    {
        $char = $this->char($this->at);
        if (null === $char) {
            throw new CanonicalException('unexpected_end', $this->at);
        }

        return match (true) {
            '{' === $char => $this->object($depth),
            '[' === $char => $this->array($depth),
            '"' === $char => $this->string(false),
            't' === $char => $this->literal('true', true),
            'f' === $char => $this->literal('false', false),
            'n' === $char => $this->literal('null', null),
            '-' === $char || ($char >= '0' && $char <= '9') => $this->number(),
            default => throw new CanonicalException('unexpected_character', $this->at),
        };
    }

    private function literal(string $word, ?bool $value): ?bool
    {
        $length = \strlen($word);
        for ($i = 0; $i < $length; ++$i) {
            $char = $this->char($this->at + $i);
            if (null === $char) {
                throw new CanonicalException('unexpected_end', $this->at + $i);
            }
            if ($char !== $word[$i]) {
                throw new CanonicalException('unexpected_character', $this->at + $i);
            }
        }
        $this->at += $length;

        return $value;
    }

    private function number(): int|Decimal
    {
        $start = $this->at;
        while ($this->at < $this->length && false !== strpos('0123456789+-.eE', $this->text[$this->at])) {
            ++$this->at;
        }
        $literal = substr($this->text, $start, $this->at - $start);
        if (!Canonical::isCanonicalNumber($literal)) {
            throw new CanonicalException('invalid_number', $start);
        }

        return str_contains($literal, '.') ? new Decimal($literal) : (int) $literal;
    }

    private function string(bool $key): string
    {
        $start = $this->at;
        ++$this->at;
        $out = '';
        $from = $this->at;
        for (;;) {
            if ($this->at >= $this->length) {
                throw new CanonicalException('unexpected_end', $this->at);
            }
            $byte = \ord($this->text[$this->at]);
            if (0x22 === $byte) {
                break;
            }
            // A character above U+D7FF starts with a byte from 0xEE (surrogates aren't valid UTF-8)
            if ($key && $byte >= 0xEE) {
                throw new CanonicalException('invalid_key', $start);
            }
            if ($byte < 0x20) {
                throw new CanonicalException('invalid_string', $this->at);
            }
            if (0x5C === $byte) {
                $out .= substr($this->text, $from, $this->at - $from);
                $escape = $this->char($this->at + 1);
                if (null === $escape) {
                    throw new CanonicalException('unexpected_end', $this->at + 1);
                }
                $out .= match ($escape) {
                    '"' => '"',
                    '\\' => '\\',
                    'n' => "\n",
                    'r' => "\r",
                    't' => "\t",
                    default => throw new CanonicalException('invalid_string', $this->at),
                };
                $this->at += 2;
                $from = $this->at;
            } else {
                ++$this->at;
            }
        }
        $out .= substr($this->text, $from, $this->at - $from);
        ++$this->at;

        return $out;
    }

    /** @return list<mixed> */
    private function array(int $depth): array
    {
        if ($depth > Canonical::MAX_DEPTH) {
            throw new CanonicalException('too_deep', $this->at);
        }
        ++$this->at;
        $out = [];
        if (']' === $this->char($this->at)) {
            ++$this->at;

            return $out;
        }
        for (;;) {
            $out[] = $this->value($depth + 1);
            $char = $this->char($this->at);
            if (',' === $char) {
                ++$this->at;
            } elseif (']' === $char) {
                ++$this->at;

                return $out;
            } else {
                throw new CanonicalException(null === $char ? 'unexpected_end' : 'unexpected_character', $this->at);
            }
        }
    }

    private function object(int $depth): JsonObject
    {
        if ($depth > Canonical::MAX_DEPTH) {
            throw new CanonicalException('too_deep', $this->at);
        }
        ++$this->at;
        $out = new JsonObject();
        if ('}' === $this->char($this->at)) {
            ++$this->at;

            return $out;
        }
        $previous = null;
        for (;;) {
            $keyAt = $this->at;
            $quote = $this->char($this->at);
            if (null === $quote) {
                throw new CanonicalException('unexpected_end', $this->at);
            }
            if ('"' !== $quote) {
                throw new CanonicalException('unexpected_character', $this->at);
            }
            $key = $this->string(true);
            if (null !== $previous) {
                if ($key === $previous) {
                    throw new CanonicalException('duplicate_key', $keyAt);
                }
                if (strcmp($key, $previous) < 0) {
                    throw new CanonicalException('unsorted_keys', $keyAt);
                }
            }
            $previous = $key;
            $colon = $this->char($this->at);
            if (null === $colon) {
                throw new CanonicalException('unexpected_end', $this->at);
            }
            if (':' !== $colon) {
                throw new CanonicalException('unexpected_character', $this->at);
            }
            ++$this->at;
            $out->set($key, $this->value($depth + 1));
            $char = $this->char($this->at);
            if (',' === $char) {
                ++$this->at;
            } elseif ('}' === $char) {
                ++$this->at;

                return $out;
            } else {
                throw new CanonicalException(null === $char ? 'unexpected_end' : 'unexpected_character', $this->at);
            }
        }
    }
}
