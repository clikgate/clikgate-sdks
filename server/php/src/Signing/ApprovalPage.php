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
        . 'code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}';
    private const IMAGE_TYPES = ['image/png', 'image/webp', 'image/jpeg', 'image/gif'];
    /** The most pictures one page fetches, and the most bytes it reads for each. */
    private const MAX_PICTURES = 12;
    private const MAX_PICTURE_BYTES = 1_048_576;
    private const KNOWN_PARTS = ['assets', 'content', 'image_overrides', 'links', 'placeholder_fallbacks', 'translations'];
    /** The most characters of a document's own text the page prints. */
    private const MAX_RAW_CHARACTERS = 200_000;

    /** @var array<string, string> pictures already shown on this page, by checksum */
    private array $pictures = [];
    private int $fetched = 0;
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
            \is_array($value) => implode(',', array_map(static fn(mixed $item): string => null === $item ? '' : self::text($item), $value)),
            default => '',
        };
    }

    /**
     * Every action in a layout, with where it is.
     *
     * @param list<array{path: string, action: JsonObject}> $out
     */
    private static function actions(mixed $value, string $path, array &$out): void
    {
        if (\is_array($value)) {
            foreach ($value as $index => $item) {
                self::actions($item, "{$path}/{$index}", $out);
            }
        } elseif ($value instanceof JsonObject) {
            foreach ($value as $key => $item) {
                if (('action' === $key || 'tap_action' === $key) && $item instanceof JsonObject) {
                    $out[] = ['path' => "{$path}/{$key}", 'action' => $item];
                } else {
                    self::actions($item, "{$path}/{$key}", $out);
                }
            }
        }
    }

    /**
     * Every text of the app's own that a layout names (`translation_key`), with where it is.
     *
     * @param list<array{path: string, key: string}> $out
     */
    private static function translationKeys(mixed $value, string $path, array &$out): void
    {
        if (\is_array($value)) {
            foreach ($value as $index => $item) {
                self::translationKeys($item, "{$path}/{$index}", $out);
            }
        } elseif ($value instanceof JsonObject) {
            foreach ($value as $key => $item) {
                if ('translation_key' === $key && \is_string($item)) {
                    $out[] = ['path' => "{$path}/{$key}", 'key' => $item];
                } else {
                    self::translationKeys($item, "{$path}/{$key}", $out);
                }
            }
        }
    }

    private static function describe(JsonObject $action, mixed $links): string
    {
        $type = self::text($action->get('type'));
        if ('deep_link' === $type) {
            $fallback = $action->get('fallback');
            $tail = $fallback instanceof JsonObject ? " (if the app doesn't know it: " . self::text($fallback->get('path') ?? $fallback->get('url')) . ')' : '';

            return 'Opens the app page ' . self::text($action->get('path')) . $tail;
        }
        if ('web' === $type) {
            return 'Opens the web page ' . self::text($action->get('url'));
        }
        if ('clikgate_link' === $type) {
            $link = $links instanceof JsonObject ? $links->get(self::text($action->get('link_id'))) : null;
            $parts = [];
            $deep = $link instanceof JsonObject ? $link->get('deep_link') : null;
            if ($deep instanceof JsonObject) {
                $parts[] = 'the app page ' . self::text($deep->get('path')) . ' with ' . ($deep->has('data') ? self::json($deep->get('data')) : '');
            }
            if ($link instanceof JsonObject && \is_string($link->get('web_url'))) {
                $parts[] = 'the web page ' . $link->get('web_url');
            }

            return 'Opens a Clikgate link: ' . ([] === $parts ? 'no destination listed' : implode(', or ', $parts));
        }
        if ('custom' === $type) {
            return "Runs your app's own action " . self::text($action->get('key')) . ' with ' . self::json($action->get('values') ?? new JsonObject());
        }
        if ('message' === $type) {
            return 'Shows another in-app message (' . self::text($action->get('message_id')) . ')';
        }
        if ('referral_invite' === $type) {
            return 'Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed';
        }
        if ('close' === $type) {
            return 'Closes the message';
        }

        return "Unknown action: {$type}";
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
        if ($this->fetched >= self::MAX_PICTURES) {
            return $this->missing('this page shows at most ' . self::MAX_PICTURES . ' pictures.');
        }
        ++$this->fetched;
        try {
            if (null === $this->http) {
                throw new \RuntimeException('no HTTP client');
            }
            $response = Bounded::request($this->http, 'GET', $address, [], null, 10.0, self::MAX_PICTURE_BYTES);
            $bytes = 200 === $response->status ? $response->body : null;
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

    private function summary(SigningRequest $request, string $mode): string
    {
        $publisher = $request->publisher;
        $who = 'user' === $publisher['type'] ? ($publisher['email'] ?? '') . ' (' . ($publisher['role'] ?? '') . ')' : 'API key ' . ($publisher['api_key_prefix'] ?? '');
        $approver = $request->approver;
        $approved = null === $approver ? 'nobody' : ($approver['email'] ?? $approver['api_key_prefix'] ?? '') . ' (' . ($approver['role'] ?? '') . ')';
        $messageName = $request->info->get('message_name');
        $name = \is_string($messageName) ? $messageName : $request->id;
        $html = '<table>' . self::row('Message, as Clikgate names it', self::escape($name)) . self::row('Published in Clikgate by', self::escape($who)) . self::row('Approved in Clikgate by', self::escape($approved))
            . '</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>';
        foreach ($request->documents as $index => $text) {
            $read = Documents::readMessageDocument($text);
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
            $shows = 'all' === $apps ? 'every app of the organisation' : implode(', ', array_map(static fn(mixed $app): string => $app instanceof JsonObject ? self::text($app->get('identifier')) . ' (' . self::text($app->get('platform')) . ')' : '', \is_array($apps) ? $apps : []));
            $variant = $d->get('variant');
            $preview = $d->get('preview');
            $html .= '<h2>' . self::escape(null === $variant ? 'The message' : 'Variant ' . self::text($variant)) . '</h2><table>'
                . self::row('Message ID', self::code(self::text($d->get('message_id'))))
                . self::row('Version', self::escape(self::text($d->get('version'))))
                . self::row('Mode', self::escape(self::text($d->get('mode'))))
                . self::row('Shows in', self::escape($shows))
                . self::row('From', self::escape(self::time($d->get('not_before'))))
                . self::row('Until', self::escape(self::time($d->get('not_after'))))
                . self::row('Preview', $preview instanceof JsonObject ? 'yes, on the one paired phone ' . self::code(self::text($preview->get('device'))) : 'no')
                . '</table>';
            $other = '';
            foreach ($message as $key => $value) {
                if (!\in_array($key, self::KNOWN_PARTS, true)) {
                    $other .= self::row($key, self::code(self::json($value)));
                }
            }
            $html .= '<h2>Format, place and timing</h2>' . ('' === $other ? '<p>None.</p>' : "<table>{$other}</table>");
            $translations = $message->get('translations');
            foreach ($translations instanceof JsonObject ? $translations : [] as $language => $texts) {
                $rows = '';
                foreach ($texts instanceof JsonObject ? $texts : [] as $id => $item) {
                    $rows .= '<tr><td>' . self::code((string) $id) . '</td><td>' . self::escape(self::text($item)) . '</td></tr>';
                }
                $html .= '<h2>Text: ' . self::escape((string) $language) . "</h2><table>{$rows}</table>";
            }
            $fallbacks = $message->get('placeholder_fallbacks');
            $html .= '<h2>Shown when a value can&#39;t be filled in</h2>';
            if (!$fallbacks instanceof JsonObject || 0 === \count($fallbacks)) {
                $html .= '<p>Nothing.</p>';
            } else {
                $rows = '';
                foreach ($fallbacks as $placeholder => $byLanguage) {
                    foreach ($byLanguage instanceof JsonObject ? $byLanguage : [] as $language => $item) {
                        $rows .= '<tr><td>' . self::code("{{$placeholder}}") . '</td><td>' . self::escape((string) $language) . '</td><td>' . self::escape(self::text($item)) . '</td></tr>';
                    }
                }
                $html .= "<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>{$rows}</table>";
            }
            $keys = [];
            self::translationKeys($message->get('content'), '', $keys);
            if ([] !== $keys) {
                $html .= '<h2>Texts of your own app</h2><p>These blocks show a text that is built into your app. It is not part of the message and is not shown here.</p><table>'
                    . implode('', array_map(static fn(array $item): string => '<tr><td>' . self::code($item['path']) . '</td><td>' . self::code($item['key']) . '</td></tr>', $keys)) . '</table>';
            }
            $found = [];
            self::actions($message->get('content'), '', $found);
            $html .= '<h2>Buttons and taps</h2>' . ([] === $found ? '<p>None.</p>' : '<table>' . implode('', array_map(static fn(array $item): string => '<tr><td>' . self::code($item['path']) . '</td><td>' . self::escape(self::describe($item['action'], $message->get('links'))) . '</td></tr>', $found)) . '</table>');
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
        $page->complete = true;
        $page->assetUrls = null;

        return $page->answer(strtoupper($method), $url, $body, null === $approver || '' === $approver ? null : $approver);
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
