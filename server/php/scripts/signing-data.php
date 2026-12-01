<?php

declare(strict_types=1);

// Writes src/Signing/Data.php from the shared signing tables (server/conformance/vectors/signing/data.json), so
// every SDK uses the same tables and never its runtime's own Unicode data. `--check` fails when the file is stale.

$root = dirname(__DIR__);
$source = $root . '/../conformance/vectors/signing/data.json';
$target = $root . '/src/Signing/Data.php';
$data = json_decode((string) file_get_contents($source), true, 512, JSON_THROW_ON_ERROR);

$names = [
    'ignorable' => 'IGNORABLE', 'marks' => 'MARKS', 'lowercase' => 'LOWERCASE', 'digit_zeros' => 'DIGIT_ZEROS',
    'lookalikes' => 'LOOKALIKES', 'leet' => 'LEET', 'separators' => 'SEPARATORS', 'unspaced_scripts' => 'UNSPACED_SCRIPTS',
    'clause_ends' => 'CLAUSE_ENDS', 'question_marks' => 'QUESTION_MARKS', 'commas' => 'COMMAS',
    'request_reach' => 'REQUEST_REACH', 'request_gap' => 'REQUEST_GAP', 'report_reach' => 'REPORT_REACH',
    'secret_words' => 'SECRET_WORDS', 'request_words' => 'REQUEST_WORDS', 'request_languages' => 'REQUEST_LANGUAGES',
    'currency_signs' => 'CURRENCY_SIGNS', 'currency_words' => 'CURRENCY_WORDS', 'top_level_domains' => 'TOP_LEVEL_DOMAINS',
    'word_like_domains' => 'WORD_LIKE_DOMAINS', 'placeholders' => 'PLACEHOLDERS', 'utm_parameters' => 'UTM_PARAMETERS',
    'schema_versions' => 'SCHEMA_VERSIONS', 'language_names' => 'LANGUAGE_NAMES',
];

$export = static function (mixed $value, string $indent) use (&$export): string {
    if (!is_array($value)) {
        return var_export($value, true);
    }
    if ([] === $value) {
        return '[]';
    }
    $list = array_is_list($value);
    $scalars = array_reduce($value, static fn(bool $carry, mixed $item): bool => $carry && !is_array($item), true);
    if ($list && $scalars) {
        $line = '[' . implode(', ', array_map(static fn(mixed $item): string => var_export($item, true), $value)) . ']';
        if (strlen($line) <= 100) {
            return $line;
        }
    }
    $out = "[\n";
    foreach ($value as $key => $item) {
        $out .= $indent . '    ' . ($list ? '' : var_export((string) $key, true) . ' => ') . $export($item, $indent . '    ') . ",\n";
    }

    return $out . $indent . ']';
};

$php = "<?php\n\ndeclare(strict_types=1);\n\nnamespace Clikgate\\Signing;\n\n"
    . "/**\n * The fixed tables of the text and address rules, the same in every Clikgate SDK. Ranges are inclusive pairs of\n"
    . " * code points. Generated from the shared signing tables by scripts/signing-data.php: don't edit by hand.\n *\n * @internal\n */\n"
    . "final class Data\n{\n";
foreach ($names as $key => $constant) {
    if (!array_key_exists($key, $data)) {
        fwrite(STDERR, "data.json has no {$key}\n");
        exit(1);
    }
    $php .= "    public const {$constant} = " . $export($data[$key], '    ') . ";\n";
}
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
