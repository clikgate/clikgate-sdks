<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The review page: the page an approver opens from the link the signer sent. Your own server serves it at the
 * address in `approval.links.base_url`. It shows the whole message as it would be signed, each image only after
 * its bytes matched the checksum that would be signed, and turns the approver's decision into a token for
 * Clikgate to carry back to a signer. Opening the link never decides anything: only the form's POST does.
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
        . 'code{font-size:14px}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}';
    private const IMAGE_TYPES = ['image/png', 'image/webp', 'image/jpeg', 'image/gif'];

    public function __construct(private readonly Signer $signer, private readonly ClikgateApi $api, private readonly ?Http $http = null) {}

    private static function escape(string $value): string
    {
        return str_replace(['&', '<', '>', '"', "'"], ['&amp;', '&lt;', '&gt;', '&quot;', '&#39;'], $value);
    }

    private static function page(int $status, string $title, string $body): RouteResponse
    {
        $t = self::escape($title);

        return new RouteResponse($status, self::HEADERS, "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{$t}</title><style>" . self::STYLE . "</style></head><body><h1>{$t}</h1>{$body}</body></html>");
    }

    private static function time(mixed $seconds): string
    {
        return \is_int($seconds) ? gmdate('Y-m-d\TH:i:s\Z', $seconds) : 'none';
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
                $parts[] = 'the app page ' . self::text($deep->get('path')) . ' with ' . JsonObject::encode($deep->get('data'));
            }
            if ($link instanceof JsonObject && \is_string($link->get('web_url'))) {
                $parts[] = 'the web page ' . $link->get('web_url');
            }

            return 'Opens a Clikgate link: ' . ([] === $parts ? 'no destination listed' : implode(', or ', $parts));
        }
        if ('custom' === $type) {
            return "Runs your app's own action " . self::text($action->get('key')) . ' with ' . JsonObject::encode($action->get('values') ?? new JsonObject());
        }
        if ('message' === $type) {
            return 'Shows another in-app message (' . self::text($action->get('message_id')) . ')';
        }
        if ('referral_invite' === $type) {
            return 'Opens the referral share sheet';
        }
        if ('close' === $type) {
            return 'Closes the message';
        }

        return "Unknown action: {$type}";
    }

    private function images(JsonObject $message, mixed $urls): string
    {
        $assets = $message->get('assets');
        if (!$assets instanceof JsonObject || 0 === \count($assets)) {
            return '<p>No images.</p>';
        }
        $rows = [];
        $shown = 0;
        foreach ($assets as $id => $asset) {
            $variants = [];
            $listed = $asset instanceof JsonObject ? $asset->get('variants') : null;
            if ($listed instanceof JsonObject) {
                foreach ($listed as $variant) {
                    $variants[] = $variant;
                }
            }
            // The largest variant is the one to look at
            usort($variants, static fn(mixed $a, mixed $b): int => (int) (($b instanceof JsonObject && \is_int($b->get('bytes')) ? $b->get('bytes') : 0) <=> ($a instanceof JsonObject && \is_int($a->get('bytes')) ? $a->get('bytes') : 0)));
            $variant = ($variants[0] ?? null) instanceof JsonObject ? $variants[0] : null;
            $checksum = null !== $variant && \is_string($variant->get('sha256')) ? $variant->get('sha256') : '';
            $address = $urls instanceof JsonObject && \is_string($urls->get($checksum)) ? $urls->get($checksum) : null;
            $picture = '<span class="warn">Not shown: no address was given for this image.</span>';
            if (null !== $address && null !== $this->http && $shown < 12 && str_starts_with($address, 'https://')) {
                ++$shown;
                try {
                    $response = $this->http->request('GET', $address, [], null, 10.0);
                    $bytes = 200 === $response->status ? $response->body : null;
                    $type = null !== $variant && \in_array($variant->get('content_type'), self::IMAGE_TYPES, true) ? (string) $variant->get('content_type') : null;
                    // Only the bytes with the signed checksum are the image phones will show
                    if (null !== $bytes && null !== $type && \strlen($bytes) <= 1_048_576 && hash('sha256', $bytes) === $checksum) {
                        $picture = "<img alt=\"\" src=\"data:{$type};base64," . base64_encode($bytes) . '">';
                    } else {
                        $picture = '<span class="warn">Not shown: what Clikgate served for this image does not match the checksum that would be signed.</span>';
                    }
                } catch (\Throwable) {
                    $picture = "<span class=\"warn\">Not shown: the image couldn't be fetched.</span>";
                }
            }
            $rows[] = '<tr><td><code>' . self::escape($id) . '</code><br><code>' . self::escape($checksum) . "</code></td><td>{$picture}</td></tr>";
        }

        return '<table><tr><th>Image and checksum</th><th>Picture</th></tr>' . implode('', $rows) . '</table>';
    }

    private function summary(SigningRequest $request): string
    {
        $publisher = $request->publisher;
        $who = 'user' === $publisher['type'] ? ($publisher['email'] ?? '') . ' (' . ($publisher['role'] ?? '') . ')' : 'API key ' . ($publisher['api_key_prefix'] ?? '');
        $approver = $request->approver;
        $approved = null === $approver ? 'nobody' : ($approver['email'] ?? $approver['api_key_prefix'] ?? '') . ' (' . ($approver['role'] ?? '') . ')';
        $messageName = $request->info->get('message_name');
        $name = \is_string($messageName) ? $messageName : $request->id;
        $html = '<table><tr><th>Message</th><td>' . self::escape($name) . '</td></tr><tr><th>Mode</th><td>' . self::escape($request->mode) . '</td></tr><tr><th>Published in Clikgate by</th><td>' . self::escape($who) . '</td></tr><tr><th>Approved in Clikgate by</th><td>' . self::escape($approved) . '</td></tr></table><p>The names above are what Clikgate reports. Everything below is exactly what would be signed.</p>';
        foreach ($request->documents as $index => $text) {
            $read = Documents::readMessageDocument($text);
            if (!$read['ok']) {
                $html .= '<h2>Version ' . ($index + 1) . "</h2><p class=\"warn\">This part can't be read and would not be signed.</p>";
                continue;
            }
            $d = $read['document'];
            $message = $d->get('message');
            if (!$message instanceof JsonObject) {
                continue;
            }
            $apps = $d->get('apps');
            $shows = 'all' === $apps ? 'every app' : implode(', ', array_map(static fn(mixed $app): string => $app instanceof JsonObject ? self::text($app->get('identifier')) . ' (' . self::text($app->get('platform')) . ')' : '', \is_array($apps) ? $apps : []));
            $variant = $d->get('variant');
            $heading = null === $variant ? 'The message' : 'Variant ' . self::text($variant);
            $place = $message->get('place_key') ?? $message->get('screen') ?? '';
            $html .= '<h2>' . self::escape($heading) . '</h2><table><tr><th>Shows in</th><td>' . self::escape($shows) . '</td></tr><tr><th>From</th><td>' . self::escape(self::time($d->get('not_before'))) . '</td></tr><tr><th>Until</th><td>' . self::escape(self::time($d->get('not_after'))) . '</td></tr><tr><th>Format and place</th><td>' . self::escape(self::text($message->get('format') ?? '')) . ' ' . self::escape(self::text($place)) . '</td></tr></table>';
            $translations = $message->get('translations');
            foreach ($translations instanceof JsonObject ? $translations : [] as $language => $texts) {
                $rows = [];
                foreach ($texts instanceof JsonObject ? $texts : [] as $id => $value) {
                    $rows[] = '<tr><td><code>' . self::escape((string) $id) . '</code></td><td>' . self::escape(self::text($value)) . '</td></tr>';
                }
                $html .= '<h2>Text: ' . self::escape((string) $language) . '</h2><table>' . implode('', $rows) . '</table>';
            }
            $found = [];
            self::actions($message->get('content'), '', $found);
            $html .= '<h2>Buttons and taps</h2>' . ([] === $found ? '<p>None.</p>' : '<table>' . implode('', array_map(static fn(array $item): string => '<tr><td><code>' . self::escape($item['path']) . '</code></td><td>' . self::escape(self::describe($item['action'], $message->get('links'))) . '</td></tr>', $found)) . '</table>');
            $html .= '<h2>Images</h2>' . $this->images($message, $request->info->get('asset_urls'));
        }

        return $html;
    }

    /** @return array<string, string> */
    private static function query(string $text): array
    {
        parse_str($text, $values);
        $out = [];
        foreach ($values as $name => $value) {
            if (\is_string($value)) {
                $out[(string) $name] = $value;
            }
        }

        return $out;
    }

    /**
     * Answers the review page. GET with `?token=` shows the request; POST (the page's own form) records the
     * decision. `$url` is the request's path and query; `$body` the form body of a POST.
     */
    public function handle(string $method, string $url, string $body = ''): RouteResponse
    {
        $method = strtoupper($method);
        if ('GET' !== $method && 'POST' !== $method) {
            $page = self::page(405, 'Not available', '');

            return new RouteResponse(405, self::HEADERS + ['Allow' => 'GET, POST'], $page->body);
        }
        $form = 'POST' === $method ? self::query(substr($body, 0, 16_384)) : [];
        $question = strpos($url, '?');
        $token = 'POST' === $method ? ($form['token'] ?? null) : (self::query(false === $question ? '' : substr($url, $question + 1))['token'] ?? null);
        $link = null === $token ? null : Approval::readToken($token, $this->signer->publicKeys());
        if (null === $link || 'approval_link' !== $link->get('type') || !\is_string($link->get('request_id')) || !\is_int($link->get('expires_at'))) {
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
        // The link was made for one exact content. Anything else is not what was sent for approval
        if ($digest !== $link->get('documents_sha256')) {
            return self::page(409, 'The message has changed', '<p class="warn">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>');
        }
        if ('GET' === $method) {
            $form = '<h2>Your decision</h2><form method="post"><input type="hidden" name="token" value="' . self::escape((string) $token) . "\"><p><label>Your name or email, for your organisation's records<br><input name=\"approver\" maxlength=\"200\" required></label></p><p><button name=\"decision\" value=\"approved\">Approve and sign</button><button name=\"decision\" value=\"refused\">Refuse</button></p></form>";

            return self::page(200, 'Approve an in-app message', $this->summary($request) . $form);
        }
        $decision = match ($form['decision'] ?? null) {
            'approved' => 'approved',
            'refused' => 'refused',
            default => null,
        };
        $key = $this->signer->signingKeys($request->mode)[0] ?? null;
        if (null === $decision || null === $key) {
            return self::page(400, 'Nothing was recorded', '<p>Choose Approve or Refuse.</p>');
        }
        try {
            $this->api->submitApproval($request->id, Approval::decisionToken($key, $request->id, $digest, $decision, $form['approver'] ?? '', $this->signer->nowSeconds()));
        } catch (\Throwable) {
            return self::page(502, 'Your decision was not recorded', '<p>Clikgate could not be reached. Try again.</p>');
        }

        return 'approved' === $decision
            ? self::page(200, 'Approved', '<p>Your signing service will now sign the message.</p>')
            : self::page(200, 'Refused', '<p>The message will not be signed.</p>');
    }
}
