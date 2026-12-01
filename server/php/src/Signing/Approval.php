<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Approval: in approval mode a request waits until a person in the organisation's own system says yes. The signer
 * keeps nothing between requests: what it must remember travels in tokens that it signs with its own key, which
 * Clikgate stores and sends back but can't make or change.
 *
 * The approval callback is `function (array $view): string|array`, returning `approved`, `refused` or `pending`,
 * or `['decision' => …, 'approver' => …]`. `$view` is the request as Clikgate sent it, with `documents_sha256`.
 *
 * @phpstan-type Outcome array{outcome: string, approver?: ?string, state?: string, retryAfter?: int}
 */
final class Approval
{
    private const LINK_HOURS = 168;

    /** `<base64url of canonical JSON>.<key ID>.<signature>`, signed for the purpose `approval`. */
    public static function makeToken(SigningKey $key, mixed $payload): string
    {
        $text = Canonical::canonicalize($payload);
        $signature = Signatures::signDocument($key, 'approval', $text);

        return Bytes::base64UrlEncode($text) . ".{$signature['kid']}.{$signature['sig']}";
    }

    /**
     * The payload of a token, only when one of `$keys` signed it for the purpose `approval`. Never throws.
     *
     * @param list<PublicKey> $keys
     */
    public static function readToken(string $token, array $keys): ?JsonObject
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

        return $value instanceof JsonObject && 1 === $value->get('v') ? $value : null;
    }

    /**
     * What an approver is asked about.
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

    /** @return array{decision: string, approver?: string} */
    private static function normalise(mixed $answer): array
    {
        if ('approved' === $answer || 'refused' === $answer || 'pending' === $answer) {
            return ['decision' => $answer];
        }
        $decision = Signatures::field($answer, 'decision');
        if ('approved' === $decision || 'refused' === $decision || 'pending' === $decision) {
            $approver = Signatures::field($answer, 'approver');

            return \is_string($approver) ? ['decision' => $decision, 'approver' => Bytes::utf16Slice($approver, 200)] : ['decision' => $decision];
        }

        // Anything else is not a yes
        return ['decision' => 'pending'];
    }

    /** The header an approval webhook can check: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>`. */
    public static function webhookSignature(string $body, #[\SensitiveParameter] string $secret, int $timestamp): string
    {
        return "t={$timestamp},v1=" . hash_hmac('sha256', "{$timestamp}.{$body}", $secret);
    }

    /**
     * @param array{url: string, secretEnv: string} $webhook
     *
     * @return array{decision: string, approver?: string}
     */
    private static function askWebhook(ApprovalContext $context, array $webhook): array
    {
        $secret = $context->env()[$webhook['secretEnv']] ?? null;
        if (null === $secret || '' === $secret) {
            ($context->warn)('approval_webhook_secret_missing', "the approval webhook's secret ({$webhook['secretEnv']}) isn't set: nothing can be approved");

            return ['decision' => 'pending'];
        }
        $body = JsonObject::encode(['type' => 'clikgate.signing.approval_request', 'request' => self::view($context->request, $context->digest)]);
        try {
            $response = $context->http->request('POST', $webhook['url'], ['Content-Type' => 'application/json', 'Clikgate-Signing-Signature' => self::webhookSignature($body, $secret, $context->nowSeconds)], $body);
            if (200 !== $response->status) {
                ($context->warn)('approval_webhook_failed', "the approval webhook answered {$response->status}");

                return ['decision' => 'pending'];
            }

            return self::normalise(JsonObject::decode($response->body));
        } catch (\Throwable) {
            ($context->warn)('approval_webhook_failed', "the approval webhook couldn't be reached or didn't answer JSON");

            return ['decision' => 'pending'];
        }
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

    /** @param array{baseUrl: string, slackWebhookEnv: ?string, notifyWebhook: ?string} $links */
    private static function sendLinks(ApprovalContext $context, array $links): bool
    {
        $request = $context->request;
        $url = self::reviewUrl($request, $context->digest, $context->keys, $context->nowSeconds, $links['baseUrl']);
        $messageName = $request->info->get('message_name');
        $name = \is_string($messageName) ? Bytes::utf16Slice($messageName, 120) : $request->id;
        $who = $request->publisher['email'] ?? ('API key ' . ($request->publisher['api_key_prefix'] ?? ''));
        try {
            if (null !== $links['slackWebhookEnv']) {
                $hook = $context->env()[$links['slackWebhookEnv']] ?? null;
                if (null === $hook || '' === $hook) {
                    ($context->warn)('approval_notify_failed', "{$links['slackWebhookEnv']} isn't set: the approval link can't be sent");

                    return false;
                }
                $text = "An in-app message is waiting for your approval before it is signed: \"{$name}\" ({$request->mode}), published in Clikgate by {$who}. Review it: {$url}";
                $response = $context->http->request('POST', $hook, ['Content-Type' => 'application/json'], JsonObject::encode(['text' => $text]));
                if ($response->status < 200 || $response->status >= 300) {
                    throw new \RuntimeException((string) $response->status);
                }
            }
            if (null !== $links['notifyWebhook']) {
                $view = self::view($request, $context->digest);
                unset($view['documents']);
                $body = JsonObject::encode(['type' => 'clikgate.signing.approval_requested', 'request' => $view, 'review_url' => $url]);
                $response = $context->http->request('POST', $links['notifyWebhook'], ['Content-Type' => 'application/json'], $body);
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
     * One pass of the approval step for a request that passed the rules.
     *
     * @return Outcome
     */
    public static function step(ApprovalContext $context): array
    {
        $publicKeys = array_map(static fn(SigningKey $key): PublicKey => $key->publicKey(), $context->keys);
        $request = $context->request;
        $mine = static fn(?JsonObject $token, string $type): bool => null !== $token
            && $token->get('type') === $type
            && $token->get('request_id') === $request->id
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
                $view = self::view($request, $context->digest);
                $view['info'] = $request->info->toArray();
                $answer = self::normalise(($context->callback)($view));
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
            if (!$notified) {
                $notified = self::sendLinks($context, $context->links);
            }
            // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
            $retryAfter = $notified ? 300 : 60;
        }
        $state = self::makeToken($context->keys[0], [
            'v' => 1,
            'type' => 'approval_state',
            'request_id' => $request->id,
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
    public static function decisionToken(SigningKey $key, string $requestId, string $digest, string $decision, string $approver, int $nowSeconds): string
    {
        return self::makeToken($key, [
            'v' => 1,
            'type' => 'approval',
            'request_id' => $requestId,
            'documents_sha256' => $digest,
            'decision' => $decision,
            // A name typed into a form: control characters have no place in it
            'approver' => Bytes::utf16Slice((string) preg_replace('/[\x00-\x1f]/', ' ', $approver), 200),
            'decided_at' => $nowSeconds,
            'expires_at' => $nowSeconds + 24 * 3600,
        ]);
    }
}
