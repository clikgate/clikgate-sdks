<?php

declare(strict_types=1);

// Writes src/Signing/Data.php from the shared signing tables (server/conformance/vectors/signing/data.json and
// fold.json), so every SDK uses the same tables and never its runtime's own Unicode data. `--check` fails when the
// file is stale. Two parts of data.json are left out because the core makes them itself, and the tests hold them to
// the file: the bases of `value_letters` (folding gives them) and the value word lists (the word lists give them).

$root = dirname(__DIR__);
// CLIKGATE_SIGNING_VECTORS points at another copy of the vector files, such as an export of one commit
$vectors = is_string(getenv('CLIKGATE_SIGNING_VECTORS')) && '' !== getenv('CLIKGATE_SIGNING_VECTORS') ? (string) getenv('CLIKGATE_SIGNING_VECTORS') : $root . '/../conformance/vectors/signing';
$target = $root . '/src/Signing/Data.php';
$data = json_decode((string) file_get_contents($vectors . '/data.json'), true, 512, JSON_THROW_ON_ERROR);
$fold = json_decode((string) file_get_contents($vectors . '/fold.json'), true, 512, JSON_THROW_ON_ERROR);
if ($fold['unicode_version'] !== $data['unicode_version'] || $fold['table_version'] !== $data['table_version']) {
    fwrite(STDERR, "data.json and fold.json are of different versions\n");
    exit(1);
}

/** One code point as UTF-8. */
$utf8 = static function (int $code): string {
    if ($code < 0x80) {
        return chr($code);
    }
    if ($code < 0x800) {
        return chr(0xC0 | ($code >> 6)) . chr(0x80 | ($code & 0x3F));
    }
    if ($code < 0x10000) {
        return chr(0xE0 | ($code >> 12)) . chr(0x80 | (($code >> 6) & 0x3F)) . chr(0x80 | ($code & 0x3F));
    }

    return chr(0xF0 | ($code >> 18)) . chr(0x80 | (($code >> 12) & 0x3F)) . chr(0x80 | (($code >> 6) & 0x3F)) . chr(0x80 | ($code & 0x3F));
};

/** A PHP literal for a text: plain ASCII in single quotes, anything else written out by code point. */
$text = static function (string $value): string {
    if (1 === preg_match('/^[\x20-\x7e]*$/D', $value) && !str_contains($value, "'") && !str_contains($value, '\\')) {
        return "'{$value}'";
    }
    $out = '';
    $length = strlen($value);
    for ($i = 0; $i < $length;) {
        $byte = ord($value[$i]);
        $size = $byte < 0x80 ? 1 : ($byte < 0xE0 ? 2 : ($byte < 0xF0 ? 3 : 4));
        $code = 1 === $size ? $byte : ($byte & (0xFF >> ($size + 1)));
        for ($j = 1; $j < $size; ++$j) {
            $code = ($code << 6) | (ord($value[$i + $j]) & 0x3F);
        }
        $char = substr($value, $i, $size);
        $i += $size;
        $out .= match (true) {
            '"' === $char => '\\"',
            '\\' === $char => '\\\\',
            '$' === $char => '\\$',
            $code >= 0x20 && $code <= 0x7e => $char,
            default => sprintf('\\u{%X}', $code),
        };
    }

    return "\"{$out}\"";
};

$export = static function (mixed $value, string $indent) use (&$export, $text): string {
    if (is_string($value)) {
        return $text($value);
    }
    if (!is_array($value)) {
        return var_export($value, true);
    }
    if ([] === $value) {
        return '[]';
    }
    $list = array_is_list($value);
    $scalars = array_reduce($value, static fn(bool $carry, mixed $item): bool => $carry && !is_array($item), true);
    if ($list && $scalars) {
        $line = '[' . implode(', ', array_map(static fn(mixed $item): string => $export($item, ''), $value)) . ']';
        if (strlen($line) + strlen($indent) <= 110) {
            return $line;
        }
    }
    $out = "[\n";
    foreach ($value as $key => $item) {
        $out .= $indent . '    ' . ($list ? '' : (is_int($key) ? $key : $text((string) $key)) . ' => ') . $export($item, $indent . '    ') . ",\n";
    }

    return $out . $indent . ']';
};

$php = "<?php\n\ndeclare(strict_types=1);\n\nnamespace Clikgate\\Signing;\n\n"
    . "/**\n * The fixed tables of the text and address rules, the same in every Clikgate SDK: everything decides with these\n"
    . " * and never with the runtime's own Unicode data. Ranges are inclusive pairs of code points. Generated from the\n"
    . " * shared signing tables (data.json and fold.json) by scripts/signing-data.php: don't edit by hand.\n *\n * @internal\n */\n"
    . "final class Data\n{\n";
foreach ($data as $key => $value) {
    if (in_array($key, ['description', 'value_letters', 'value_secret_words', 'value_request_words', 'value_contact_words'], true)) {
        continue;
    }
    $php .= '    public const ' . strtoupper($key) . ' = ' . $export($value, '    ') . ";\n";
}
// The letters a filled-in value may hold, by script; what each letter is read as comes from folding
$scripts = array_map(static fn(array $script): array => [
    'name' => $script['script'],
    'ranges' => array_map(static fn(array $range): array => [$range['from'], $range['to']], $script['ranges']),
    'marks' => $script['marks'],
], $data['value_letters']);
$php .= '    public const VALUE_SCRIPTS = ' . $export($scripts, '    ') . ";\n";
$php .= '    public const FOLD_REMOVE = ' . $export($fold['remove'], '    ') . ";\n";
$map = [];
foreach ($fold['map'] as $from => $to) {
    $map[(int) hexdec((string) $from)] = implode('', array_map(static fn(string $item): string => $utf8((int) hexdec($item)), explode(' ', $to)));
}
ksort($map);
$php .= '    public const FOLD_MAP = ' . $export($map, '    ') . ";\n";
$php .= "}\n";

if (in_array('--check', $argv, true)) {
    if (!is_file($target) || file_get_contents($target) !== $php) {
        fwrite(STDERR, "src/Signing/Data.php is stale: run php scripts/signing-data.php\n");
        exit(1);
    }
    echo "src/Signing/Data.php is up to date\n";
    exit(0);
}
file_put_contents($target, $php);
echo "Wrote src/Signing/Data.php\n";
