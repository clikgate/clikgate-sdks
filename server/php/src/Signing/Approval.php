<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Approval: in approval mode a request waits until a person in the organisation's own system says yes. The signer
 * keeps nothing between requests: what it must remember travels in tokens that it signs with its own key, which
 * Clikgate stores and sends back but can't make or change.
 *
 * Every decision, however it arrives, names the exact documents it is for (`documents_sha256`). A decision that
 * doesn't is no decision: whoever controls Clikgate could otherwise send a harmless message, wait for the
 * approval, and offer the same request ID again with other documents.
 *
 * The approval callback is `function (ApprovalRequest $request): array|string`. It answers
 * `$request->approve($storedHash, $who)`, `$request->refuse($storedHash, $who)`, `['decision' => …, 'documents_sha256' => …, 'approver' => …]`
 * or `pending`.
 *
 * @phpstan-import-type ApprovalLinks from Rules
 *
 * @phpstan-type Outcome array{outcome: string, approver?: ?string, state?: string, retryAfter?: int}
 * @phpstan-type Answer array{decision: string, documents_sha256?: string, approver?: string}
 */
final class Approval
{
    private const LINK_HOURS = 168;
    /** The longest an approval tool may take to answer, in seconds, and the most it may answer with, in bytes. */
    private const WEBHOOK_TIMEOUT_SECONDS = 10.0;
    private const WEBHOOK_MAX_BYTES = 65_536;

    // TOKENS

    /** `<base64url of canonical JSON>.<key ID>.<signature>`, signed for the purpose `approval`. */
    public static function makeToken(SigningKey $key, mixed $payload): string
    {
        $text = Canonical::canonicalize($payload);
        $signature = Signatures::signDocument($key, 'approval', $text);

        return Bytes::base64UrlEncode($text) . ".{$signature['kid']}.{$signature['sig']}";
    }

    /**
     * The payload of a token and the key that signed it, only when one of `$keys` did, for the purpose `approval`.
     * Never throws.
     *
     * @param list<PublicKey> $keys
     *
     * @return array{payload: JsonObject, keyId: string}|null
     */
    public static function readSignedToken(string $token, array $keys): ?array
    {
        $parts = explode('.', $token);
        if (3 !== \count($parts)) {
            return null;
        }
        $bytes = Bytes::base64UrlDecode($parts[0]);
        $key = null;
        foreach ($keys as $item) {
            if ($item->keyId === $parts[1]) {
                $key = $item;
                break;
            }
        }
        if (null === $bytes || null === $key) {
            return null;
        }
        if (!Signatures::verifyDocument($key, 'approval', $bytes, ['kid' => $parts[1], 'sig' => $parts[2]])) {
            return null;
        }
        try {
            $value = Canonical::parse(Bytes::isUtf8($bytes) ? $bytes : '');
        } catch (CanonicalException) {
            return null;
        }

        return $value instanceof JsonObject && 1 === $value->get('v') ? ['payload' => $value, 'keyId' => $key->keyId] : null;
    }

    /**
     * The payload of a token, only when one of `$keys` signed it for the purpose `approval`. Never throws.
     *
     * @param list<PublicKey> $keys
     */
    public static function readToken(string $token, array $keys): ?JsonObject
    {
        return self::readSignedToken($token, $keys)['payload'] ?? null;
    }

    /**
     * What an approver is asked about, as the webhooks are sent it.
     *
     * @return array<string, mixed>
     */
    public static function view(SigningRequest $request, string $digest): array
    {
        return [
            'id' => $request->id,
            'purpose' => $request->purpose,
            'mode' => $request->mode,
            'organization_id' => $request->organizationId,
            'publisher' => $request->publisher,
            'approver' => $request->approver,
            'info' => $request->info,
            'documents' => $request->documents,
            'documents_sha256' => $digest,
        ];
    }

    /** The request as an approval callback gets it, with the two answers tied to these documents. */
    public static function callbackView(SigningRequest $request, string $digest): ApprovalRequest
    {
        return new ApprovalRequest($request->id, $request->purpose, $request->mode, $request->organizationId, $request->publisher, $request->approver, $request->info->toArray(), $request->documents, $digest);
    }

    /** A name as it is kept: control characters as spaces, and at most 200 code points. */
    private static function approverName(string $value): string
    {
        return Bytes::firstCodePoints((string) preg_replace('/[\x00-\x1f\x7f]/', ' ', $value), 200);
    }

    /**
     * An answer as the step uses it. Anything that isn't a decision is `pending`, and so is a decision that doesn't
     * name the documents in front of the signer.
     *
     * @param callable(string, string): void $warn
     *
     * @return Answer
     */
    private static function normalise(mixed $answer, string $digest, callable $warn): array
    {
        if ('pending' === $answer) {
            return ['decision' => 'pending'];
        }
        if ('approved' === $answer || 'refused' === $answer) {
            $warn('approval_answer_not_tied', "an approval answer said \"{$answer}\" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for");

            return ['decision' => 'pending'];
        }
        if (!\is_array($answer) && !$answer instanceof JsonObject && !$answer instanceof \stdClass) {
            return ['decision' => 'pending'];
        }
        $decision = Signatures::field($answer, 'decision');
        if ('approved' !== $decision && 'refused' !== $decision) {
            return ['decision' => 'pending'];
        }
        $given = Signatures::field($answer, 'documents_sha256');
        if ($given !== $digest) {
            $warn(
                'approval_answer_not_tied',
                \is_string($given)
                    ? "an approval answer said \"{$decision}\" for other documents than the ones in this request: it doesn't count"
                    : "an approval answer said \"{$decision}\" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for",
            );

            return ['decision' => 'pending'];
        }
        $approver = Signatures::field($answer, 'approver');
        $out = ['decision' => $decision, 'documents_sha256' => $digest];

        return \is_string($approver) && Bytes::isUtf8($approver) ? $out + ['approver' => self::approverName($approver)] : $out;
    }

    /** The header an approval webhook can check: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>`. */
    public static function webhookSignature(string $body, #[\SensitiveParameter] string $secret, int $timestamp): string
    {
        return "t={$timestamp},v1=" . hash_hmac('sha256', "{$timestamp}.{$body}", $secret);
    }

    /**
     * One call to an approval tool: the whole call within 10 seconds, the answer at most 64 KiB, no redirects.
     *
     * @param array<string, string> $headers
     */
    private static function post(ApprovalContext $context, string $url, array $headers, string $body): HttpResponse
    {
        return Bounded::request($context->http, 'POST', $url, $headers, $body, self::WEBHOOK_TIMEOUT_SECONDS, self::WEBHOOK_MAX_BYTES);
    }

    /**
     * @param array{url: string, secretEnv: string} $webhook
     *
     * @return Answer
     */
    private static function askWebhook(ApprovalContext $context, array $webhook): array
    {
        $secret = $context->secret($webhook['secretEnv']);
        if (null === $secret) {
            ($context->warn)('approval_webhook_secret_missing', "the approval webhook's secret ({$webhook['secretEnv']}) isn't set: nothing can be approved");

            return ['decision' => 'pending'];
        }
        $body = JsonObject::encode(['type' => 'clikgate.signing.approval_request', 'request' => self::view($context->request, $context->digest)]);
        try {
            $response = self::post($context, $webhook['url'], ['Content-Type' => 'application/json', 'Clikgate-Signing-Signature' => self::webhookSignature($body, $secret, $context->nowSeconds)], $body);
            if (200 !== $response->status) {
                ($context->warn)('approval_webhook_failed', "the approval webhook answered {$response->status}");

                return ['decision' => 'pending'];
            }
            $answer = JsonObject::decode($response->body);
        } catch (\Throwable) {
            ($context->warn)('approval_webhook_failed', "the approval webhook couldn't be reached or didn't answer JSON");

            return ['decision' => 'pending'];
        }

        return self::normalise($answer, $context->digest, $context->warn);
    }

    /**
     * The address of the review page for a request: the organisation's own address with a signed link token.
     *
     * @param list<SigningKey> $keys
     */
    public static function reviewUrl(SigningRequest $request, string $digest, array $keys, int $nowSeconds, string $baseUrl): string
    {
        $token = self::makeToken($keys[0], [
            'v' => 1,
            'type' => 'approval_link',
            'request_id' => $request->id,
            'mode' => $request->mode,
            'documents_sha256' => $digest,
            'expires_at' => $nowSeconds + self::LINK_HOURS * 3600,
        ]);

        return $baseUrl . (str_contains($baseUrl, '?') ? '&' : '?') . 'token=' . self::encodeUriComponent($token);
    }

    /** JavaScript's `encodeURIComponent()`. */
    public static function encodeUriComponent(string $text): string
    {
        return strtr(rawurlencode($text), ['%21' => '!', '%2A' => '*', '%27' => "'", '%28' => '(', '%29' => ')']);
    }

    /**
     * Text from Clikgate for a chat message: no control characters, no backtick, no invisible character (the
     * `remove` ranges of the folding table, which hold the marks that turn a line around), and none of the three
     * characters a chat tool reads as markup (`<https://…|Review it>`, `<!channel>`). It is then shown as code, not
     * as a message. A text of spaces only is `-`.
     */
    public static function chatText(string $value): string
    {
        $visible = '';
        foreach (Bytes::isUtf8($value) ? Bytes::chars($value) : [] as $char) {
            $codePoint = Bytes::codePoint($char);
            if ($codePoint < 0x80 || !Bytes::inRanges($codePoint, Data::FOLD_REMOVE)) {
                $visible .= $char;
            }
        }
        $clean = Bytes::firstCodePoints((string) preg_replace('/[\x00-\x1f\x7f`]/', ' ', $visible), 120);
        if ('' === str_replace(' ', '', $clean)) {
            return '`-`';
        }

        return '`' . str_replace(['&', '<', '>'], ['&amp;', '&lt;', '&gt;'], $clean) . '`';
    }

    /** @param ApprovalLinks $links */
    private static function sendLinks(ApprovalContext $context, array $links): bool
    {
        $request = $context->request;
        $url = self::reviewUrl($request, $context->digest, $context->keys, $context->nowSeconds, $links['baseUrl']);
        $messageName = $request->info->get('message_name');
        $name = \is_string($messageName) ? $messageName : $request->id;
        $who = $request->publisher['email'] ?? ('API key ' . ($request->publisher['api_key_prefix'] ?? ''));
        try {
            if (null !== $links['slackWebhookEnv']) {
                $hook = $context->secret($links['slackWebhookEnv']);
                if (null === $hook) {
                    ($context->warn)('approval_notify_failed', "{$links['slackWebhookEnv']} isn't set: the approval link can't be sent");

                    return false;
                }
                if (!Address::readServiceAddress($hook)['ok']) {
                    ($context->warn)('approval_notify_failed', "{$links['slackWebhookEnv']} isn't an https address: the approval link can't be sent");

                    return false;
                }
                $text = 'withdraw' === $request->purpose
                    ? 'Taking an in-app message away is waiting for your approval before it is signed: ' . self::chatText($name) . " ({$request->mode}), ended in Clikgate by " . self::chatText($who) . ". Review it: {$url}"
                    : ('settings' === $request->purpose
                    ? "The delivery settings of your in-app messages ({$request->mode}) are waiting for your approval before they are signed. They were changed in Clikgate by " . self::chatText($who) . ". Review them: {$url}"
                    : 'An in-app message is waiting for your approval before it is signed: ' . self::chatText($name) . " ({$request->mode}), published in Clikgate by " . self::chatText($who) . ". Review it: {$url}");
                $response = self::post($context, $hook, ['Content-Type' => 'application/json'], JsonObject::encode(['text' => $text]));
                if ($response->status < 200 || $response->status >= 300) {
                    throw new \RuntimeException((string) $response->status);
                }
            }
            if (null !== $links['notifyWebhook']) {
                $secret = null === $links['notifySecretEnv'] ? null : $context->secret($links['notifySecretEnv']);
                if (null === $secret) {
                    ($context->warn)('approval_notify_failed', "the notify webhook's secret (" . ($links['notifySecretEnv'] ?? '') . ") isn't set: the approval link can't be sent");

                    return false;
                }
                $view = self::view($request, $context->digest);
                unset($view['documents']);
                $body = JsonObject::encode(['type' => 'clikgate.signing.approval_requested', 'request' => $view, 'review_url' => $url]);
                $response = self::post($context, $links['notifyWebhook'], ['Content-Type' => 'application/json', 'Clikgate-Signing-Signature' => self::webhookSignature($body, $secret, $context->nowSeconds)], $body);
                if ($response->status < 200 || $response->status >= 300) {
                    throw new \RuntimeException((string) $response->status);
                }
            }

            return true;
        } catch (\Throwable) {
            ($context->warn)('approval_notify_failed', "the approval link couldn't be sent; it will be tried again");

            return false;
        }
    }

    /**
     * True when a request is a renewal of what this signer signed: for every document, `renews` holds a signed
     * document that is the same but for its end, which hasn't passed, and a signature of it by one of `$keys`, the
     * keys this request would be signed with. Only `publish` and `settings` requests renew. Anything that doesn't
     * hold is false, and the request then waits like any other.
     *
     * @param list<PublicKey> $keys
     */
    public static function renewsWhatWasSigned(SigningRequest $request, array $keys, int $nowSeconds): bool
    {
        $renews = $request->renews;
        if (null === $renews || ('publish' !== $request->purpose && 'settings' !== $request->purpose)) {
            return false;
        }
        $count = \count($request->documents);
        if (\count($renews['documents']) !== $count || \count($renews['signatures']) !== $count) {
            return false;
        }
        $settings = 'settings' === $request->purpose;
        $purpose = $settings ? 'inapp-settings' : 'inapp-message';
        foreach ($request->documents as $index => $text) {
            $previous = $renews['documents'][$index];
            // Both read as documents of the kind this request signs, so both are canonical; a preview has no end to renew
            $now = $settings ? Documents::readSettingsDocument($text) : Documents::readMessageDocument($text, 'request');
            $before = $settings ? Documents::readSettingsDocument($previous) : Documents::readMessageDocument($previous, 'signed');
            if (!$now['ok'] || !$before['ok']) {
                return false;
            }
            if (!$settings && (false !== $now['document']->get('preview') || false !== $before['document']->get('preview'))) {
                return false;
            }
            $end = $now['document']->get('not_after');
            $endBefore = $before['document']->get('not_after');
            if (!\is_int($end) || !\is_int($endBefore)) {
                return false;
            }
            // A signature that has run out renews nothing, and a renewal ends later than what it renews
            if ($endBefore <= $nowSeconds || $end <= $endBefore) {
                return false;
            }
            // The same bytes but for the end: nothing added, nothing left out, nothing changed
            try {
                $value = Canonical::parse($previous);
                if (!$value instanceof JsonObject) {
                    return false;
                }
                $value->set('not_after', $end);
                $same = Canonical::canonicalize($value);
            } catch (CanonicalException|\InvalidArgumentException) {
                return false;
            }
            if ($same !== $text) {
                return false;
            }
            // Signed by a key this request would be signed with, for the purpose it would be signed for
            $signed = false;
            foreach ($renews['signatures'][$index] as $signature) {
                foreach ($keys as $key) {
                    if ($key->keyId === $signature['kid'] && Signatures::verifyDocument($key, $purpose, $previous, $signature)) {
                        $signed = true;
                    }
                }
            }
            if (!$signed) {
                return false;
            }
        }

        return true;
    }

    /**
     * True when a withdrawal brings what shows that this signer signed the message it takes away: one signed
     * message document that is not a preview, for the notice's organisation, mode and message, of a version not
     * below the one the notice names, with a signature of it by one of `$keys`, the keys this request would be
     * signed with. Its end plays no part: a message that ended long ago can still be taken away. Never throws.
     *
     * @param list<PublicKey> $keys
     */
    public static function withdrawsWhatWasSigned(SigningRequest $request, JsonObject $notice, array $keys): bool
    {
        $withdraws = $request->withdraws;
        if ('withdraw' !== $request->purpose || null === $withdraws || 1 !== \count($withdraws['documents']) || 1 !== \count($withdraws['signatures'])) {
            return false;
        }
        $text = $withdraws['documents'][0];
        $read = Documents::readMessageDocument($text, 'signed');
        if (!$read['ok']) {
            return false;
        }
        $d = $read['document'];
        if (false !== $d->get('preview') || $d->get('org') !== $notice->get('org') || $d->get('mode') !== $notice->get('mode') || $d->get('message_id') !== $notice->get('message_id')) {
            return false;
        }
        // Only versions this signer signed: a notice never reaches past them, so a later version can always be published
        $through = $notice->get('through_version');
        $version = $d->get('version');
        if (!\is_int($through) || !\is_int($version) || $through > $version) {
            return false;
        }
        foreach ($withdraws['signatures'][0] as $signature) {
            foreach ($keys as $key) {
                if ($key->keyId === $signature['kid'] && Signatures::verifyDocument($key, 'inapp-message', $text, $signature)) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * True when a state token of this signer says this request, with these documents, is already on hold.
     *
     * @param list<SigningKey> $keys
     */
    public static function isHeldAlready(SigningRequest $request, string $digest, array $keys): bool
    {
        if (null === $request->signerState) {
            return false;
        }
        $token = self::readToken($request->signerState, \array_map(static fn(SigningKey $key): PublicKey => $key->publicKey(), $keys));

        return null !== $token
            && 'approval_state' === $token->get('type')
            && $token->get('request_id') === $request->id
            && $token->get('mode') === $request->mode
            && $token->get('documents_sha256') === $digest;
    }

    /**
     * One pass of the approval step for a request that passed the rules.
     *
     * @return Outcome
     */
    public static function step(ApprovalContext $context): array
    {
        $publicKeys = \array_map(static fn(SigningKey $key): PublicKey => $key->publicKey(), $context->keys);
        $request = $context->request;
        // A token counts only for this request, this mode and these exact documents
        $mine = static fn(?JsonObject $token, string $type): bool => null !== $token
            && $token->get('type') === $type
            && $token->get('request_id') === $request->id
            && $token->get('mode') === $request->mode
            && $token->get('documents_sha256') === $context->digest;

        $heldSince = $context->nowSeconds;
        $notified = false;
        $earlier = null === $request->signerState ? null : self::readToken($request->signerState, $publicKeys);
        if (null !== $earlier && $mine($earlier, 'approval_state') && self::isNumber($earlier->get('held_since')) && self::number($earlier->get('held_since')) <= $context->nowSeconds) {
            $heldSince = self::number($earlier->get('held_since'));
            $notified = true === $earlier->get('notified');
        }
        if ($context->nowSeconds - $heldSince > $context->timeoutHours * 3600) {
            return ['outcome' => 'timed_out'];
        }

        // A decision made on the organisation's own review page, carried here by Clikgate
        foreach ($request->approvals as $handed) {
            $token = self::readToken($handed, $publicKeys);
            if (null === $token || !$mine($token, 'approval') || !self::isNumber($token->get('expires_at')) || self::number($token->get('expires_at')) < $context->nowSeconds) {
                continue;
            }
            $approver = $token->get('approver');
            $approver = \is_string($approver) ? $approver : null;
            if ('approved' === $token->get('decision')) {
                return ['outcome' => 'approved', 'approver' => $approver];
            }
            if ('refused' === $token->get('decision')) {
                return ['outcome' => 'refused', 'approver' => $approver];
            }
        }

        $retryAfter = 30;
        if (null !== $context->callback) {
            try {
                $answer = self::normalise(($context->callback)(self::callbackView($request, $context->digest)), $context->digest, $context->warn);
            } catch (\Throwable) {
                ($context->warn)('approval_callback_failed', 'the approval callback threw: the request stays on hold');
                $answer = ['decision' => 'pending'];
            }
            if ('pending' !== $answer['decision']) {
                return ['outcome' => $answer['decision'], 'approver' => $answer['approver'] ?? null];
            }
        } elseif (null !== $context->webhook) {
            $answer = self::askWebhook($context, $context->webhook);
            if ('pending' !== $answer['decision']) {
                return ['outcome' => $answer['decision'], 'approver' => $answer['approver'] ?? null];
            }
        } elseif (null !== $context->links) {
            // One link per request and content from this process, however often Clikgate offers the request
            $key = "{$request->id}:{$context->digest}";
            $memory = $context->notified;
            if (!$notified && null !== $memory && ($memory->has)($key)) {
                $notified = true;
            }
            if (!$notified) {
                // Whoever controls Clikgate can make up requests without end. The approvers' channel gets only so
                // many links an hour; a request over that waits, and gets its link when there is room
                if (null !== $memory && ($memory->sentInTheLastHour)($context->nowSeconds) >= $context->links['maxPerHour']) {
                    ($context->warn)('approval_links_limit', "more than {$context->links['maxPerHour']} approval links in an hour: this request waits for its link (approval.links.max_per_hour)");
                } else {
                    $notified = self::sendLinks($context, $context->links);
                    if ($notified && null !== $memory) {
                        ($memory->add)($key, $context->nowSeconds);
                    }
                }
            }
            // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
            $retryAfter = $notified ? 300 : 60;
        }
        $state = self::makeToken($context->keys[0], [
            'v' => 1,
            'type' => 'approval_state',
            'request_id' => $request->id,
            'mode' => $request->mode,
            'documents_sha256' => $context->digest,
            'held_since' => $heldSince,
            'notified' => $notified,
        ]);

        return ['outcome' => 'held', 'state' => $state, 'retryAfter' => $retryAfter];
    }

    private static function isNumber(mixed $value): bool
    {
        return \is_int($value) || $value instanceof Decimal;
    }

    private static function number(mixed $value): int
    {
        return $value instanceof Decimal ? (int) floor((float) $value->text) : (\is_int($value) ? $value : 0);
    }

    /** A decision made on the review page, as a token for Clikgate to carry back to a signer. */
    public static function decisionToken(SigningKey $key, string $requestId, string $mode, string $digest, string $decision, string $approver, int $nowSeconds): string
    {
        return self::makeToken($key, [
            'v' => 1,
            'type' => 'approval',
            'request_id' => $requestId,
            'mode' => $mode,
            'documents_sha256' => $digest,
            'decision' => $decision,
            // A name typed into a form: control characters have no place in it
            'approver' => self::approverName(Bytes::isUtf8($approver) ? $approver : ''),
            'decided_at' => $nowSeconds,
            'expires_at' => $nowSeconds + 24 * 3600,
        ]);
    }
}
