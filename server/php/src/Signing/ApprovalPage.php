<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The review page: the page an approver opens from the link the signer sent. Your own server serves it at the
 * address in `approval.links.base_url`. It shows everything that would be signed, read from the documents
 * themselves, each picture only after its bytes matched the checksum that would be signed, and turns the
 * approver's decision into a token for Clikgate to carry back to a signer.
 *
 * Opening the link never decides anything: only the form's POST does, so link previews and scanners are harmless.
 * When something that would be signed can't be shown (a picture that can't be fetched, a part that can't be
 * read), the page says so and offers no approval: nobody approves what they couldn't see.
 *
 * The link is all a person needs to decide, for as long as it is valid: serve this page behind your own sign-in,
 * and pass who is signed in as `$approver`.
 *
 * @phpstan-import-type Fills from MessageCheck
 */
final class ApprovalPage
{
    private const HEADERS = [
        'Content-Type' => 'text/html; charset=utf-8',
        'Cache-Control' => 'no-store',
        'Content-Security-Policy' => "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options' => 'nosniff',
        // The link holds a token: it must not travel on in a Referer header
        'Referrer-Policy' => 'no-referrer',
    ];
    private const STYLE = 'body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}'
        . 'table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}'
        . 'code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}'
        // A text of the message is set as a phone sets it: every line from its first letter, with its line breaks
        . '.t{unicode-bidi:plaintext;white-space:pre-wrap;text-align:start;margin:0 0 4px}.l{color:#555;font-size:13px;margin-top:6px}.n{color:#555;font-size:14px;margin:0 0 6px}';
    private const IMAGE_TYPES = ['image/png', 'image/webp', 'image/jpeg', 'image/gif'];
    /**
     * The most pictures one page fetches, the most bytes it reads for each, and for all of them together. They
     * bound what a page costs and are far above what a message holds (a carousel of eight slides in three sizes is
     * 24 pictures), so they never stand between a real message and its approval.
     */
    private const MAX_PICTURES = 60;
    private const MAX_PICTURE_BYTES = 1_048_576;
    private const MAX_PAGE_PICTURE_BYTES = 20_971_520;
    private const KNOWN_PARTS = ['assets', 'content', 'image_overrides', 'links', 'placeholder_fallbacks', 'translations'];
    /** The most characters of a document's own text the page prints. */
    private const MAX_RAW_CHARACTERS = 200_000;

    /** @var array<string, string> pictures already shown on this page, by checksum */
    private array $pictures = [];
    private int $fetched = 0;
    private int $fetchedBytes = 0;
    /** False when something that would be signed couldn't be shown. */
    private bool $complete = true;
    private mixed $assetUrls = null;

    public function __construct(private readonly Signer $signer, private readonly ClikgateApi $api, private readonly ?Http $http = null) {}

    private static function escape(string $value): string
    {
        return str_replace(['&', '<', '>', '"', "'"], ['&amp;', '&lt;', '&gt;', '&quot;', '&#39;'], $value);
    }

    /** @param array<string, string> $extra */
    private static function page(int $status, string $title, string $body, array $extra = []): RouteResponse
    {
        $t = self::escape($title);

        return new RouteResponse($status, self::HEADERS + $extra, "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{$t}</title><style>" . self::STYLE . "</style></head><body><h1>{$t}</h1>{$body}</body></html>");
    }

    private static function time(mixed $seconds): string
    {
        return \is_int($seconds) ? gmdate('Y-m-d\TH:i:s\Z', $seconds) : 'none';
    }

    private static function row(string $name, string $value): string
    {
        return '<tr><th>' . self::escape($name) . "</th><td>{$value}</td></tr>";
    }

    private static function code(string $value): string
    {
        return '<code>' . self::escape($value) . '</code>';
    }

    private static function json(mixed $value): string
    {
        return JsonObject::encode($value);
    }

    /** `String(value)` as JavaScript writes it. */
    private static function text(mixed $value): string
    {
        return match (true) {
            null === $value => 'null',
            true === $value => 'true',
            false === $value => 'false',
            \is_string($value) => $value,
            \is_int($value) => (string) $value,
            $value instanceof Decimal => $value->text,
            $value instanceof JsonObject => '[object Object]',
            \is_array($value) => implode(',', \array_map(static fn(mixed $item): string => null === $item ? '' : self::text($item), $value)),
            default => '',
        };
    }

    /** A part of an action as the page prints it: the text itself, and never the word a missing value turns into. */
    private static function said(mixed $value): string
    {
        return \is_string($value) ? $value : '(not given)';
    }

    /**
     * A page of the app as a button names it. An app link in its web form opens the page that its path and
     * parameters name, whatever its host: the page says both, so nobody takes it for a web page.
     */
    private static function appPage(mixed $value): string
    {
        if (!\is_string($value)) {
            return 'an app page (not given)';
        }
        if (str_starts_with($value, 'https://')) {
            $link = Address::readHttpsAppLink($value);

            return $link['ok'] ? "the app page {$link['value']['path']} (written as the app link {$value})" : "the app link {$value}";
        }

        return "the app page {$value}";
    }

    private static function describe(JsonObject $action, mixed $links): string
    {
        $type = self::said($action->get('type'));
        if ('deep_link' === $type) {
            $other = $action->get('fallback');
            $fallback = $other instanceof JsonObject ? " (if the app doesn't know it: " . (\is_string($other->get('url')) ? "the web page {$other->get('url')}" : self::appPage($other->get('path'))) . ')' : '';

            return 'Opens ' . self::appPage($action->get('path')) . $fallback;
        }
        if ('web' === $type) {
            return 'Opens the web page ' . self::said($action->get('url'));
        }
        if ('clikgate_link' === $type) {
            $link = $links instanceof JsonObject ? $links->get(self::said($action->get('link_id'))) : null;
            $parts = [];
            $deep = $link instanceof JsonObject ? $link->get('deep_link') : null;
            if ($deep instanceof JsonObject) {
                $data = $deep->get('data');
                $parts[] = self::appPage($deep->get('path')) . ($data instanceof JsonObject && \count($data) > 0 ? ' with ' . self::json($data) : '');
            }
            if ($link instanceof JsonObject && \is_string($link->get('web_url'))) {
                $parts[] = 'the web page ' . $link->get('web_url');
            }

            return 'Opens a Clikgate link: ' . ([] === $parts ? 'no destination listed' : implode(', or ', $parts));
        }
        if ('custom' === $type) {
            return "Runs your app's own action " . self::said($action->get('key')) . ' with ' . self::json($action->get('values') ?? new JsonObject());
        }
        if ('message' === $type) {
            return 'Shows another in-app message (' . self::said($action->get('message_id')) . ')';
        }
        if ('referral_invite' === $type) {
            return 'Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed';
        }
        if ('close' === $type) {
            return 'Closes the message';
        }

        return "Unknown action: {$type}";
    }

    /** A text of the message in a cell: set as a phone sets it, each line from its first letter. */
    private static function cell(string $value): string
    {
        return '<div class="t" dir="auto">' . self::escape($value) . '</div>';
    }

    /**
     * One text as the page shows it: the way a phone draws it when it is given no values (its placeholders
     * replaced by the fallback texts of its language), the text as it is written when that differs, and, for a
     * text that mixes writing directions, the order a phone shows it in.
     *
     * @param Fills $fills
     */
    private static function words(string $value, array $fills, ?string $language): string
    {
        $names = Text::placeholdersIn($value);
        $shown = null === $language ? $value : Text::withFallbacks($value, MessageCheck::fallbacksFor($fills, $language));
        $html = self::cell($shown);
        if ($shown !== $value) {
            $html .= '<div class="n">As it is written: ' . self::code($value) . '</div>';
        }
        $left = array_values(array_filter(Text::placeholdersIn($shown), static fn(string $name): bool => \in_array($name, $names, true)));
        if ([] !== $left) {
            $html .= '<div class="n">' . implode(', ', \array_map(static fn(string $name): string => self::code("{{$name}}"), $left)) . ': filled in on the phone with a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>';
        } elseif ($shown !== $value) {
            $html .= '<div class="n">Shown here with its fallback texts. On a phone each name in braces may instead be a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>';
        }
        if ('mixed' === Text::textDirection($shown)) {
            $order = Text::displayOrders($shown)['fromLeft'][0] ?? $shown;
            $html .= '<div class="n">This text holds both writing directions, so a phone may show its parts in another order than they were typed in. Read from the left, it shows: <bdo dir="ltr">' . self::escape($order) . '</bdo></div>';
        }

        return $html;
    }

    /**
     * The layout as an outline, in its own order: every block, and every other part that shows a text, an image
     * or does something when it is tapped. A field of a part names a text when its value is the ID of a text of
     * the message.
     *
     * @param array<string, true>                                                                                                                                         $textIds
     * @param list<array{depth: int, label: string, texts: list<array{field: string, id: string}>, image: ?string, taps: list<array{field: string, action: JsonObject}>, ownText: ?string}> $rows
     */
    private static function outline(mixed $value, string $path, int $depth, array $textIds, array &$rows): void
    {
        if (\is_array($value)) {
            foreach ($value as $index => $item) {
                self::outline($item, "{$path}/{$index}", $depth, $textIds, $rows);
            }

            return;
        }
        if (!$value instanceof JsonObject) {
            return;
        }
        $block = \is_string($value->get('type'));
        $id = $value->get('id');
        $row = [
            'depth' => $depth,
            'label' => $block ? self::said($value->get('type')) . (\is_string($id) ? " {$id}" : '') : ('' === $path ? 'the whole message' : $path),
            'texts' => [],
            'image' => null,
            'taps' => [],
            'ownText' => null,
        ];
        foreach ($value as $key => $item) {
            if (('action' === $key || 'tap_action' === $key) && $item instanceof JsonObject) {
                $row['taps'][] = ['field' => $key, 'action' => $item];
            } elseif (('asset_id' === $key || 'image' === $key) && \is_string($item)) {
                $row['image'] = $item;
            } elseif ('translation_key' === $key && \is_string($item)) {
                $row['ownText'] = $item;
            } elseif ('type' !== $key && 'id' !== $key && \is_string($item) && isset($textIds[$item])) {
                $row['texts'][] = ['field' => $key, 'id' => $item];
            }
        }
        if ($block || [] !== $row['texts'] || null !== $row['image'] || [] !== $row['taps'] || null !== $row['ownText']) {
            $rows[] = $row;
        }
        foreach ($value as $key => $item) {
            if ('action' !== $key && 'tap_action' !== $key) {
                self::outline($item, "{$path}/{$key}", $block ? $depth + 1 : $depth, $textIds, $rows);
            }
        }
    }

    private function missing(string $why): string
    {
        $this->complete = false;

        return '<span class="warn">Not shown: ' . self::escape($why) . '</span>';
    }

    /** Fetches and checks one picture: only from the hosts the settings list, and only with the signed checksum. */
    private function load(string $checksum, ?string $type): string
    {
        $address = $this->assetUrls instanceof JsonObject && \is_string($this->assetUrls->get($checksum)) ? $this->assetUrls->get($checksum) : null;
        if (null === $type) {
            return $this->missing('this is not a kind of picture the page can show.');
        }
        if (null === $address) {
            return $this->missing('Clikgate gave no address for this picture.');
        }
        $hosts = $this->signer->rules->links['imageHosts'] ?? [];
        $read = Address::readWebAddress($address);
        if (!$read['ok'] || !Address::domainAllowed($read['value']['host'], $hosts)) {
            return $this->missing('its address is not on a host listed under approval.links.image_hosts in your signing settings' . ($read['ok'] ? " ({$read['value']['host']})" : '') . '.');
        }
        if ($this->fetched >= self::MAX_PICTURES || $this->fetchedBytes >= self::MAX_PAGE_PICTURE_BYTES) {
            return $this->missing('this page shows at most ' . self::MAX_PICTURES . ' pictures, of 20 MB together.');
        }
        ++$this->fetched;
        try {
            if (null === $this->http) {
                throw new \RuntimeException('no HTTP client');
            }
            $response = Bounded::request($this->http, 'GET', $address, [], null, 10.0, self::MAX_PICTURE_BYTES);
            $bytes = 200 === $response->status ? $response->body : null;
            $this->fetchedBytes += null === $bytes ? 0 : \strlen($bytes);
            // Only the bytes with the signed checksum are the picture phones will show
            if (null === $bytes || \strlen($bytes) > self::MAX_PICTURE_BYTES || hash('sha256', $bytes) !== $checksum) {
                return $this->missing('what was served for this picture does not match the checksum that would be signed.');
            }

            return "<img alt=\"\" src=\"data:{$type};base64," . base64_encode($bytes) . '">';
        } catch (\Throwable) {
            return $this->missing("the picture couldn't be fetched, or is larger than 1 MB.");
        }
    }

    private function picture(string $checksum, ?string $type): string
    {
        return $this->pictures[$checksum] ??= $this->load($checksum, $type);
    }

    /** Every variant of every image: one picture for each distinct checksum, with the sizes that use it. */
    private function images(JsonObject $message): string
    {
        $assets = $message->get('assets');
        if (!$assets instanceof JsonObject || 0 === \count($assets)) {
            return '<p>No images.</p>';
        }
        $rows = [];
        foreach ($assets as $id => $asset) {
            $variants = $asset instanceof JsonObject ? $asset->get('variants') : null;
            /** @var array<string, array{type: ?string, sizes: list<string>}> $byChecksum */
            $byChecksum = [];
            foreach ($variants instanceof JsonObject ? $variants : [] as $density => $variant) {
                $checksum = $variant instanceof JsonObject && \is_string($variant->get('sha256')) ? $variant->get('sha256') : '';
                $contentType = $variant instanceof JsonObject ? $variant->get('content_type') : null;
                $type = \is_string($contentType) && \in_array($contentType, self::IMAGE_TYPES, true) ? $contentType : null;
                $byChecksum[$checksum] ??= ['type' => $type, 'sizes' => []];
                $byChecksum[$checksum]['sizes'][] = (string) $density;
            }
            if ([] === $byChecksum) {
                $this->complete = false;
                $rows[] = '<tr><td>' . self::code($id) . '</td><td><span class="warn">Not shown: this image lists no picture.</span></td></tr>';
            }
            foreach ($byChecksum as $checksum => $entry) {
                $checksum = (string) $checksum;
                $rows[] = '<tr><td>' . self::code($id) . '<br>Sizes: ' . self::escape(implode(', ', $entry['sizes'])) . '<br>' . self::code($checksum) . '</td><td>' . $this->picture($checksum, $entry['type']) . '</td></tr>';
            }
        }

        return '<table><tr><th>Image, the sizes that show this picture, and its checksum</th><th>Picture</th></tr>' . implode('', $rows) . '</table>';
    }

    /** What a settings request would sign: the limits, the quiet screens and the web domains, for every app of the organisation. */
    private function settingsSummary(SigningRequest $request, string $mode, string $who, string $approved): string
    {
        $html = '<table>' . self::row('What this is', 'The delivery settings of your in-app messages') . self::row('Changed in Clikgate by', self::escape($who)) . self::row('Approved in Clikgate by', self::escape($approved))
            . '</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>';
        $text = $request->documents[0] ?? '';
        $read = 1 === \count($request->documents) ? Documents::readSettingsDocument($text) : null;
        $d = null !== $read && $read['ok'] ? $read['document'] : null;
        $settings = $d?->get('settings');
        $limits = $settings instanceof JsonObject ? $settings->get('limits') : null;
        $quiet = $settings instanceof JsonObject ? $settings->get('quiet') : null;
        if (null === $d || $d->get('mode') !== $mode || !$settings instanceof JsonObject || !$limits instanceof JsonObject || !$quiet instanceof JsonObject) {
            $this->complete = false;

            return $html . "<p class=\"warn\">These settings can't be read, or aren't " . self::escape($mode) . ' settings. They would not be signed.</p>';
        }
        $list = static function (mixed $items): string {
            $codes = \array_map(static fn(mixed $item): string => self::code(self::text($item)), \is_array($items) ? $items : []);

            return [] === $codes ? 'none' : implode(', ', $codes);
        };
        $domains = $settings->get('web_domains');
        $html .= '<h2>The settings</h2><table>'
            . self::row('Version', self::escape(self::text($d->get('version'))))
            . self::row('Mode', self::escape(self::text($d->get('mode'))))
            . self::row('Apply to', 'every app of the organisation')
            . self::row('Until', self::escape(self::time($d->get('not_after'))))
            . self::row('Messages a day, at most', self::escape(self::text($limits->get('per_day'))))
            . self::row('Messages a week, at most', self::escape(self::text($limits->get('per_week'))))
            . self::row('Pop-ups in one session, at most', self::escape(self::text($limits->get('overlays_per_session'))))
            . self::row('Built-in quiet screens (sign-in, PIN, one-time code, password, payment)', false !== $quiet->get('defaults') ? 'on' : '<span class="warn">off</span>')
            . self::row('More quiet screens', $list($quiet->get('screens')))
            . self::row('More quiet words', $list($quiet->get('words')))
            . self::row('Web pages may be on', null === $domains ? 'any domain your signing rules allow' : $list($domains))
            . '</table>';
        $cut = Bytes::codePointLength($text) > self::MAX_RAW_CHARACTERS;

        return $html . '<details><summary>The exact text that would be signed' . ($cut ? ' (the first part)' : '') . '</summary><pre>' . self::escape($cut ? Bytes::firstCodePoints($text, self::MAX_RAW_CHARACTERS) : $text) . '</pre></details>';
    }

    /** What a withdrawal request would sign: which message is taken away, and up to which version. */
    private function withdrawalSummary(SigningRequest $request, string $mode, string $name, string $who): string
    {
        $html = '<table>' . self::row('What this is', 'Taking an in-app message away, for good') . self::row('Message, as Clikgate names it', self::escape($name)) . self::row('Ended in Clikgate by', self::escape($who))
            . '</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>';
        $text = $request->documents[0] ?? '';
        $read = 1 === \count($request->documents) ? Documents::readWithdrawalNotice($text) : null;
        $d = null !== $read && $read['ok'] ? $read['document'] : null;
        if (null === $d || $d->get('mode') !== $mode) {
            $this->complete = false;

            return $html . "<p class=\"warn\">This notice can't be read, or isn't a " . self::escape($mode) . ' notice. It would not be signed.</p>';
        }
        $html .= '<h2>The notice</h2><table>' . self::row('Message ID', self::code(self::text($d->get('message_id')))) . self::row('Takes away', self::escape('every version up to ' . self::text($d->get('through_version'))))
            . self::row('Mode', self::escape(self::text($d->get('mode')))) . self::row('Written', self::escape(self::time($d->get('issued_at'))))
            . "</table><p>Phones that receive this notice never show these versions again. It can't be undone; a later version can still be published.</p>";

        return $html . '<details><summary>The exact text that would be signed</summary><pre>' . self::escape($text) . '</pre></details>';
    }

    private function summary(SigningRequest $request, string $mode): string
    {
        $publisher = $request->publisher;
        $who = 'user' === $publisher['type'] ? ($publisher['email'] ?? '') . ' (' . ($publisher['role'] ?? '') . ')' : 'API key ' . ($publisher['api_key_prefix'] ?? '');
        $approver = $request->approver;
        $approved = null === $approver ? 'nobody' : ($approver['email'] ?? $approver['api_key_prefix'] ?? '') . ' (' . ($approver['role'] ?? '') . ')';
        if ('settings' === $request->purpose) {
            return $this->settingsSummary($request, $mode, $who, $approved);
        }
        $messageName = $request->info->get('message_name');
        $name = \is_string($messageName) ? $messageName : $request->id;
        if ('withdraw' === $request->purpose) {
            return $this->withdrawalSummary($request, $mode, $name, $who);
        }
        $html = '<table>' . self::row('Message, as Clikgate names it', self::escape($name)) . self::row('Published in Clikgate by', self::escape($who)) . self::row('Approved in Clikgate by', self::escape($approved))
            . '</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>';
        foreach ($request->documents as $index => $text) {
            $read = Documents::readMessageDocument($text, 'request');
            if (!$read['ok'] || $read['document']->get('mode') !== $mode) {
                $this->complete = false;
                $html .= '<h2>Part ' . ($index + 1) . "</h2><p class=\"warn\">This part can't be read, or isn't a " . self::escape($mode) . ' message. It would not be signed.</p>';
                continue;
            }
            $d = $read['document'];
            $message = $d->get('message');
            if (!$message instanceof JsonObject) {
                continue;
            }
            $apps = $d->get('apps');
            $shows = 'all' === $apps ? 'every app of the organisation' : implode(', ', \array_map(static fn(mixed $app): string => $app instanceof JsonObject ? self::text($app->get('identifier')) . ' (' . self::text($app->get('platform')) . ')' : '', \is_array($apps) ? $apps : []));
            $variant = $d->get('variant');
            $preview = $d->get('preview');
            $html .= '<h2>' . self::escape(null === $variant ? 'The message' : 'Variant ' . self::text($variant)) . '</h2><table>'
                . self::row('Message ID', self::code(self::text($d->get('message_id'))))
                . self::row('Version', self::escape(self::text($d->get('version'))))
                . self::row('Mode', self::escape(self::text($d->get('mode'))))
                . self::row('Shows in', self::escape($shows))
                . self::row('From', self::escape(self::time($d->get('not_before'))))
                . self::row('Until', self::escape(false === $preview ? self::time($d->get('not_after')) : 'half an hour after it is signed'))
                . self::row('Preview', $preview instanceof JsonObject ? 'yes, on the one paired phone ' . self::code(self::text($preview->get('device'))) : 'no')
                . '</table>';
            $other = '';
            foreach ($message as $key => $value) {
                if (!\in_array($key, self::KNOWN_PARTS, true)) {
                    $other .= self::row($key, self::code(self::json($value)));
                }
            }
            $html .= '<h2>Format, place and timing</h2>' . ('' === $other ? '<p>None.</p>' : "<table>{$other}</table>");
            // The layout, block by block: its words in every language, its image, and what a tap does
            $fills = MessageCheck::fillsOf($message);
            $translations = $message->get('translations');
            /** @var array<string, JsonObject> $languages */
            $languages = [];
            foreach ($translations instanceof JsonObject ? $translations : [] as $language => $texts) {
                if ($texts instanceof JsonObject) {
                    $languages[$language] = $texts;
                }
            }
            $textIds = [];
            foreach ($languages as $texts) {
                foreach ($texts->keys() as $id) {
                    $textIds[$id] = true;
                }
            }
            $rows = [];
            self::outline($message->get('content'), '', 0, $textIds, $rows);
            $used = [];
            $assets = $message->get('assets');
            $lines = [];
            foreach ($rows as $item) {
                $parts = [];
                foreach ($item['texts'] as $shown) {
                    $used[$shown['id']] = true;
                    $parts[] = '<div class="l">' . ('text' === $shown['field'] ? 'Words' : 'Words (' . self::escape($shown['field']) . ')') . ', text ' . self::code($shown['id']) . '</div>';
                    foreach ($languages as $language => $texts) {
                        $value = $texts->get($shown['id']);
                        $parts[] = '<div class="l">' . self::escape((string) $language) . '</div>' . (\is_string($value) ? self::words($value, $fills, (string) $language) : '<div class="n">No text in this language.</div>');
                    }
                }
                if (null !== $item['ownText']) {
                    $parts[] = '<div class="l">A text of your own app</div><div class="n">' . self::code($item['ownText']) . ': built into your app. It is not part of the message and is not shown here.</div>';
                }
                if (null !== $item['image']) {
                    // The picture of the first size here; every size is under "Images"
                    $asset = $assets instanceof JsonObject ? $assets->get($item['image']) : null;
                    $variants = $asset instanceof JsonObject ? $asset->get('variants') : null;
                    $first = null;
                    foreach ($variants instanceof JsonObject ? $variants : [] as $variant) {
                        $first = $variant;
                        break;
                    }
                    $checksum = $first instanceof JsonObject && \is_string($first->get('sha256')) ? $first->get('sha256') : null;
                    $contentType = $first instanceof JsonObject ? $first->get('content_type') : null;
                    $type = \is_string($contentType) && \in_array($contentType, self::IMAGE_TYPES, true) ? $contentType : null;
                    $parts[] = '<div class="l">Image ' . self::code($item['image']) . '</div>' . (null === $checksum ? '<div class="n">Not among the images of this message.</div>' : $this->picture($checksum, $type));
                }
                foreach ($item['taps'] as $tap) {
                    $parts[] = '<div class="l">' . ('action' === $tap['field'] ? 'When it is tapped' : 'When the message is tapped') . '</div><div class="n">' . self::escape(self::describe($tap['action'], $message->get('links'))) . '</div>';
                }
                $lines[] = '<tr><td>' . str_repeat('&nbsp;&nbsp;&nbsp;', min($item['depth'], 12)) . self::code($item['label']) . '</td><td>' . ([] === $parts ? '<div class="n">Shows nothing of its own.</div>' : implode('', $parts)) . '</td></tr>';
            }
            $html .= '<h2>What people see and can tap, block by block</h2>' . ([] === $lines ? '<p>The layout has no blocks.</p>' : '<table><tr><th>Block</th><th>Its words, its image and what a tap does</th></tr>' . implode('', $lines) . '</table>');

            // Every other text of the message: signed too, though no block names it
            $unused = '';
            foreach ($languages as $language => $texts) {
                foreach ($texts as $id => $item) {
                    if (!isset($used[$id])) {
                        $unused .= '<tr><td>' . self::escape((string) $language) . '</td><td>' . self::code((string) $id) . '</td><td>' . (\is_string($item) ? self::words($item, $fills, (string) $language) : self::escape(self::json($item))) . '</td></tr>';
                    }
                }
            }
            if ('' !== $unused) {
                $html .= "<h2>Texts that no block names</h2><table><tr><th>Language</th><th>Text</th><th>Words</th></tr>{$unused}</table>";
            }

            $fallbacks = $message->get('placeholder_fallbacks');
            $html .= '<h2>Shown when a value can&#39;t be filled in</h2>';
            if (!$fallbacks instanceof JsonObject || 0 === \count($fallbacks)) {
                $html .= '<p>Nothing.</p>';
            } else {
                $filled = '';
                foreach ($fallbacks as $placeholder => $byLanguage) {
                    foreach ($byLanguage instanceof JsonObject ? $byLanguage : [] as $language => $item) {
                        $filled .= '<tr><td>' . self::code("{{$placeholder}}") . '</td><td>' . self::escape((string) $language) . '</td><td>' . (\is_string($item) ? self::words($item, $fills, null) : self::escape(self::json($item))) . '</td></tr>';
                    }
                }
                $html .= "<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>{$filled}</table>";
            }
            $html .= '<h2>Images</h2>' . $this->images($message);
            $overrides = $message->get('image_overrides');
            if ($overrides instanceof JsonObject && \count($overrides) > 0) {
                $rows = '';
                foreach ($overrides as $language => $blocks) {
                    foreach ($blocks instanceof JsonObject ? $blocks : [] as $block => $asset) {
                        $rows .= '<tr><td>' . self::escape((string) $language) . '</td><td>' . self::code((string) $block) . '</td><td>' . self::code(self::text($asset)) . '</td></tr>';
                    }
                }
                $html .= "<h2>Images that differ by language</h2><table><tr><th>Language</th><th>Block</th><th>Image</th></tr>{$rows}</table>";
            }
            $cut = Bytes::codePointLength($text) > self::MAX_RAW_CHARACTERS;
            $html .= '<details><summary>The exact text that would be signed' . ($cut ? ' (the first part)' : '') . '</summary><pre>' . self::escape($cut ? Bytes::firstCodePoints($text, self::MAX_RAW_CHARACTERS) : $text) . '</pre></details>';
        }

        return $html;
    }

    /**
     * A query or a form body as names and values, the way a browser writes them (`+` is a space; of two equal
     * names the last counts).
     *
     * @return array<string, string>
     */
    private static function query(string $text): array
    {
        $out = [];
        foreach ('' === $text ? [] : explode('&', $text) as $pair) {
            if ('' === $pair) {
                continue;
            }
            $equals = strpos($pair, '=');
            $out[urldecode(false === $equals ? $pair : substr($pair, 0, $equals))] = urldecode(false === $equals ? '' : substr($pair, $equals + 1));
        }

        return $out;
    }

    /**
     * Answers the review page. GET with `?token=` shows the request; POST (the page's own form) records the
     * decision. `$url` is the request's path and query; `$body` the form body of a POST. `$approver` is who is
     * signed in, when the page stands behind the organisation's own sign-in (it should): that name goes into the
     * decision, and the page asks for none.
     */
    public function handle(string $method, string $url, string $body = '', ?string $approver = null): RouteResponse
    {
        // Each answer starts with nothing shown and nothing fetched
        $page = clone $this;
        $page->pictures = [];
        $page->fetched = 0;
        $page->fetchedBytes = 0;
        $page->complete = true;
        $page->assetUrls = null;

        $lower = Bytes::asciiLower($method);

        return $page->answer('get' === $lower ? 'GET' : ('post' === $lower ? 'POST' : ''), $url, $body, null === $approver || '' === $approver ? null : $approver);
    }

    private function answer(string $method, string $url, string $body, ?string $knownApprover): RouteResponse
    {
        if ('GET' !== $method && 'POST' !== $method) {
            return self::page(405, 'Not available', '', ['Allow' => 'GET, POST']);
        }
        $form = 'POST' === $method ? self::query(substr($body, 0, 16_384)) : [];
        $question = strpos($url, '?');
        $token = 'POST' === $method ? ($form['token'] ?? null) : (self::query(false === $question ? '' : substr($url, $question + 1))['token'] ?? null);
        $signed = null === $token ? null : Approval::readSignedToken($token, $this->signer->publicKeys());
        $link = $signed['payload'] ?? null;
        $mode = null !== $link && \in_array($link->get('mode'), ['live', 'test'], true) ? (string) $link->get('mode') : null;
        // A link counts only when a key that signs this mode made it: a test key can never open the door to a Live message
        $keys = null === $mode ? [] : $this->signer->signingKeys($mode);
        $byRightKey = false;
        foreach ($keys as $key) {
            if (null !== $signed && $key->publicKey()->keyId === $signed['keyId']) {
                $byRightKey = true;
            }
        }
        if (null === $link || null === $mode || !$byRightKey || 'approval_link' !== $link->get('type') || !\is_string($link->get('request_id')) || !\is_int($link->get('expires_at'))) {
            return self::page(403, 'This link is not valid', '<p>Ask for a new approval link.</p>');
        }
        if ($link->get('expires_at') < $this->signer->nowSeconds()) {
            return self::page(403, 'This link has expired', '<p>Ask the publisher to publish the message again.</p>');
        }
        try {
            $read = Request::read($this->api->getRequest($link->get('request_id')));
        } catch (\Throwable) {
            return self::page(502, "The message couldn't be loaded", '<p>Clikgate did not return the request. It may already be signed, refused or cancelled.</p>');
        }
        if (!$read['ok']) {
            return self::page(502, "The message couldn't be loaded", '<p>Clikgate returned a request that cannot be read.</p>');
        }
        $request = $read['request'];
        $digest = Documents::documentsDigest($request->documents);
        // The link was made for one exact content and one mode. Anything else is not what was sent for approval
        if ($digest !== $link->get('documents_sha256') || $request->mode !== $mode || $request->id !== $link->get('request_id')) {
            return self::page(409, 'The message has changed', '<p class="warn">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>');
        }
        $this->assetUrls = $request->info->get('asset_urls');
        $shown = $this->summary($request, $mode);
        if ('GET' === $method) {
            $warning = $this->complete ? '' : '<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here. You can refuse it, or fix what is missing and open the link again.</p>';
            $approve = $this->complete ? '<button name="decision" value="approved">Approve and sign</button>' : '';
            $who = null === $knownApprover
                ? '<p><label>Your name or email, for your organisation&#39;s records<br><input name="approver" maxlength="200" required></label></p>'
                : '<p>Deciding as ' . self::escape($knownApprover) . '.</p>';

            return self::page(200, 'Approve an in-app message', "{$shown}<h2>Your decision</h2>{$warning}<form method=\"post\"><input type=\"hidden\" name=\"token\" value=\"" . self::escape((string) $token) . "\">{$who}<p>{$approve}<button name=\"decision\" value=\"refused\">Refuse</button></p></form>");
        }
        $decision = match ($form['decision'] ?? null) {
            'approved' => 'approved',
            'refused' => 'refused',
            default => null,
        };
        // A link is valid only when a key of its mode made it, so there is a key to sign the decision with
        $key = $keys[0];
        if (null === $decision) {
            return self::page(400, 'Nothing was recorded', '<p>Choose Approve or Refuse.</p>');
        }
        if ('approved' === $decision && !$this->complete) {
            return self::page(409, 'Nothing was approved', '<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here.</p>');
        }
        try {
            $this->api->submitApproval($request->id, Approval::decisionToken($key, $request->id, $mode, $digest, $decision, $knownApprover ?? $form['approver'] ?? '', $this->signer->nowSeconds()));
        } catch (\Throwable) {
            return self::page(502, 'Your decision was not recorded', '<p>Clikgate could not be reached. Try again.</p>');
        }

        return 'approved' === $decision
            ? self::page(200, 'Approved', '<p>Your signing service will now sign the message.</p>')
            : self::page(200, 'Refused', '<p>The message will not be signed.</p>');
    }
}
