<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The checks a message goes through before it is signed. The structural checks always run; the organisation's
 * rules run unless the mode is `automatic`. A document is always walked in canonical key order, so every
 * implementation finds the same reasons in the same order.
 *
 * @phpstan-import-type Reason from Reasons
 * @phpstan-import-type Where from Reasons
 * @phpstan-import-type Parameter from Address
 * @phpstan-import-type AppPath from Address
 *
 * @phpstan-type Fills array{fallbacks: array<string, array<string, string>>, defaultLanguage: ?string, languages: list<string>}
 */
final class MessageCheck
{
    private const ID = '/^[A-Za-z0-9_-]{1,64}$/D';
    private const SHA256 = '/^[0-9a-f]{64}$/D';
    private const LANGUAGE = '/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/D';
    private const TRANSLATION_KEY = '/^[A-Za-z0-9_.-]{1,120}$/D';
    private const DATA_NAME = '/^[A-Za-z0-9._~-]{1,100}$/D';
    /** A text that starts like an address: `scheme://`, `//host`, or one of the schemes that need no slashes. ASCII only. */
    private const ADDRESS_LIKE = '/^([A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)/i';
    /** The largest image variant a document may list, in bytes. */
    public const MAX_ASSET_BYTES = 10_485_760;
    /** The most code points a text an action hands the app may hold. */
    private const MAX_VALUE_LENGTH = 500;
    /** A folded text may be this many times as long as the limit for the text itself. */
    private const MAX_FOLDED_GROWTH = 2;
    private const ACTION_FIELDS = [
        'deep_link' => ['type', 'path', 'fallback'],
        'clikgate_link' => ['type', 'link_id'],
        'web' => ['type', 'url', 'open_in', 'add_utm'],
        'message' => ['type', 'message_id'],
        'referral_invite' => ['type', 'program_id'],
        'custom' => ['type', 'key', 'values'],
        'close' => ['type'],
    ];

    /** @var list<Reason> */
    private array $found = [];
    private int $texts = 0;
    private int $textCodePoints = 0;
    private int $shownCodePoints = 0;
    /** @var Fills what a phone fills placeholders with when it has no value */
    private array $fills = ['fallbacks' => [], 'defaultLanguage' => null, 'languages' => []];
    private int $actions = 0;
    /** @var list<string> */
    private readonly array $linkHosts;

    /** @param list<mixed> $linkDomains */
    private function __construct(private readonly Rules $rules, private readonly int $document, private readonly bool $enforce, array $linkDomains)
    {
        $this->linkHosts = array_values(array_filter($linkDomains, static fn(mixed $item): bool => \is_string($item) && Address::isHost($item)));
    }

    /**
     * Checks one message document. With `$enforce` false (the `automatic` mode) only the structure is checked: the
     * layout version is known, addresses can be read, every image and every Clikgate link the message uses is
     * listed, and nothing is larger than a signer will look at. Returns the reasons found, in document order, at
     * most as many as an answer carries; an empty list means the document may be signed.
     *
     * `$context['linkDomains']`: the organisation's Clikgate link domains as Clikgate reports them in the request
     * (`info.link_domains`). They can only add refusals.
     *
     * @param array{linkDomains?: list<mixed>} $context
     *
     * @return list<Reason>
     */
    public static function check(JsonObject $document, Rules $rules, int $index, bool $enforce, array $context = []): array
    {
        $check = new self($rules, $index, $enforce, $context['linkDomains'] ?? []);
        $message = $document->get('message');
        if (!$message instanceof JsonObject) {
            return [Reasons::invalidDocument(['document' => $index, 'path' => '/message'])];
        }
        if (!\in_array($message->get('schema_version'), Data::SCHEMA_VERSIONS, true)) {
            return [Reasons::unsupportedSchemaVersion(['document' => $index, 'path' => '/message/schema_version'])];
        }
        try {
            $check->fills = self::fillsOf($message);
            $links = $check->links($message->has('links') ? $message->get('links') : new Absent());
            /** @var list<array{0: string, 1: string}> $used */
            $used = [];
            foreach ($message as $key => $value) {
                $path = Documents::pointer('/message', $key);
                if ('links' === $key || 'assets' === $key) {
                    continue;
                }
                if ('translations' === $key) {
                    $check->textGroups($value, $path, true);
                } elseif ('placeholder_fallbacks' === $key) {
                    $check->textGroups($value, $path, false);
                } elseif ('image_overrides' === $key) {
                    self::collectOverrides($value, $path, $used);
                } else {
                    // Images in use are looked for in the layout only
                    $check->walk($value, $path, $links, 'content' === $key, $used);
                }
            }
            $check->assets($message->has('assets') ? $message->get('assets') : new Absent(), $used);
        } catch (\OverflowException) {
            // The check ended: it found as many reasons as an answer carries, or the document passed a bound
        }

        return $check->found;
    }

    /**
     * The fallback texts of a message as a phone uses them: placeholder, then language; the message's default
     * language; and the languages of its texts, in canonical order.
     *
     * @return Fills
     */
    public static function fillsOf(JsonObject $message): array
    {
        $fallbacks = [];
        $given = $message->get('placeholder_fallbacks');
        foreach ($given instanceof JsonObject ? $given : [] as $name => $texts) {
            if (!\in_array($name, Data::PLACEHOLDERS, true) || !$texts instanceof JsonObject) {
                continue;
            }
            $byLanguage = [];
            foreach ($texts as $language => $text) {
                if (\is_string($text)) {
                    $byLanguage[$language] = $text;
                }
            }
            $fallbacks[$name] = $byLanguage;
        }
        $default = $message->get('default_language');
        $translations = $message->get('translations');
        $languages = [];
        foreach ($translations instanceof JsonObject ? $translations->keys() : [] as $code) {
            if (1 === preg_match(self::LANGUAGE, $code)) {
                $languages[] = $code;
            }
        }

        return ['fallbacks' => $fallbacks, 'defaultLanguage' => \is_string($default) ? $default : null, 'languages' => $languages];
    }

    /**
     * The fallback text of each placeholder for a text in `$language`: the one written for that language, else the
     * one written for the message's default language. A placeholder with neither isn't in the answer.
     *
     * @param Fills $fills
     *
     * @return array<string, string>
     */
    public static function fallbacksFor(array $fills, string $language): array
    {
        $out = [];
        foreach (Data::PLACEHOLDERS as $name) {
            $texts = $fills['fallbacks'][$name] ?? null;
            $text = $texts[$language] ?? (null === $fills['defaultLanguage'] ? null : ($texts[$fills['defaultLanguage']] ?? null));
            if (null !== $text) {
                $out[$name] = $text;
            }
        }

        return $out;
    }

    /**
     * `{language: {block id: asset id}}`: every text at the leaves is an asset in use.
     *
     * @param list<array{0: string, 1: string}> $used
     */
    private static function collectOverrides(mixed $value, string $path, array &$used): void
    {
        if (\is_string($value)) {
            $used[] = [$value, $path];
        } elseif ($value instanceof JsonObject) {
            foreach ($value as $key => $item) {
                self::collectOverrides($item, Documents::pointer($path, $key), $used);
            }
        } elseif (\is_array($value)) {
            foreach ($value as $index => $item) {
                self::collectOverrides($item, Documents::pointer($path, $index), $used);
            }
        }
    }

    /** @return Where */
    private function at(string $path, ?string $language = null): array
    {
        return null === $language ? ['document' => $this->document, 'path' => $path] : ['document' => $this->document, 'path' => $path, 'language' => $language];
    }

    /**
     * Adds a reason. A document's check ends when it has as many as an answer carries.
     *
     * @param Reason $reason
     */
    private function add(array $reason): void
    {
        $this->found[] = $reason;
        if (\count($this->found) >= Reasons::MAX_REASONS) {
            throw new \OverflowException();
        }
    }

    /**
     * Ends the check with one last reason: the document holds more than a signer looks at.
     *
     * @param Reason $reason
     */
    private function stop(array $reason): never
    {
        $this->found[] = $reason;

        throw new \OverflowException();
    }

    // TEXT

    private function text(string $value, string $path, ?string $language, bool $placeholders): void
    {
        // What a text may cost is bounded before anything looks at it
        ++$this->texts;
        $length = Bytes::codePointLength($value);
        $this->textCodePoints += $length;
        if ($this->texts > Data::MAX_TEXTS || $this->textCodePoints > Data::MAX_DOCUMENT_TEXT_CODE_POINTS) {
            // The document as a whole holds more text than a signer looks at: that is its one reason, and its check ends
            $this->stop(Reasons::invalidDocument($this->at($path)));
        }
        if ($length > Data::MAX_TEXT_CODE_POINTS) {
            $this->add(Reasons::invalidDocument($this->at($path)));

            return;
        }
        if (!$this->enforce) {
            return;
        }
        $where = $this->at($path, $language);
        // What this text has been refused for: one text gives a reason once
        $found = [];
        if ($placeholders) {
            foreach (Text::placeholdersIn($value) as $name) {
                if (\in_array($name, $this->rules->placeholders, true)) {
                    continue;
                }
                $reason = Reasons::placeholderNotAllowed($where, $name);
                $key = $reason['code'] . "\n" . ($reason['kind'] ?? '') . "\n" . ($reason['value'] ?? '');
                if (isset($found[$key])) {
                    continue;
                }
                $found[$key] = true;
                $this->add($reason);
            }
        }
        // The text as it is written: a placeholder in it stands for whatever a phone may be given to put there
        if (!$this->read($value, $path, $language, $placeholders, $found, false) || !$placeholders) {
            return;
        }
        // And as a phone shows it when it is given nothing: with the fallback texts in their places
        foreach ($this->shown($value, $language) as $filled) {
            $this->shownCodePoints += Bytes::codePointLength($filled);
            if ($this->shownCodePoints > Data::MAX_SHOWN_TEXT_CODE_POINTS) {
                // More than a signer reads: one reason, and the document's check ends
                $this->stop(Reasons::invalidDocument($this->at($path)));
            }
            $this->read($filled, $path, $language, false, $found, true);
        }
    }

    /**
     * A text as a phone shows it when placeholders have no value: once for every choice of its placeholders that
     * have a fallback text, with those replaced by it and the others left as they are. The fallback is the one
     * written for the text's language, else for the message's `default_language`. A text without a language (a
     * value an action hands the app) is filled in for every language of the message.
     *
     * @return list<string>
     */
    private function shown(string $value, ?string $language): array
    {
        $names = array_values(array_filter(Data::PLACEHOLDERS, static fn(string $name): bool => str_contains($value, "{{$name}}")));
        if ([] === $names) {
            return [];
        }
        $all = $this->fills['languages'];
        $default = $this->fills['defaultLanguage'];
        $languages = null !== $language ? [$language] : ([] !== $all ? $all : (null !== $default ? [$default] : []));
        $out = [];
        foreach ($languages as $code) {
            $fallbacks = self::fallbacksFor($this->fills, $code);
            $resolved = [];
            foreach ($names as $name) {
                if (isset($fallbacks[$name])) {
                    $resolved[] = [$name, $fallbacks[$name]];
                }
            }
            // Every choice but the empty one, counted up in binary with the first name as the lowest digit
            for ($mask = 1; $mask < 1 << \count($resolved); ++$mask) {
                $chosen = [];
                foreach ($resolved as $index => [$name, $text]) {
                    if (0 !== ($mask & (1 << $index))) {
                        $chosen[$name] = $text;
                    }
                }
                $filled = Text::withFallbacks($value, $chosen);
                if ($filled !== $value && !\in_array($filled, $out, true)) {
                    $out[] = $filled;
                }
            }
        }

        return $out;
    }

    /**
     * Applies the text rules to one text. `$found` holds what this text has been refused for already, so that the
     * same finding is reported once, however many of its filled-in forms hold it. Returns false when the text
     * wasn't looked at to the end.
     *
     * @param array<string, true> $found
     */
    private function read(string $value, string $path, ?string $language, bool $joins, array &$found, bool $filled): bool
    {
        $where = $this->at($path, $language);
        $report = function (array $reason) use (&$found, $filled): void {
            /** @var Reason $reason */
            $key = $reason['code'] . "\n" . ($reason['kind'] ?? '') . "\n" . ($reason['value'] ?? '');
            if (isset($found[$key])) {
                return;
            }
            $found[$key] = true;
            $this->add($filled ? Reasons::asShown($reason) : $reason);
        };
        $prepared = Text::prepareText($value);
        // (A filled-in form is as long as its fallback texts make it: those are bounded together, where they are made)
        if (!$filled && $prepared->foldedLength > Data::MAX_TEXT_CODE_POINTS * self::MAX_FOLDED_GROWTH) {
            $report(Reasons::invalidDocument($this->at($path)));

            return false;
        }
        // A text that hides the order it is read in isn't looked at any further: what the rules read is not what is shown
        if ('refused' === $prepared->direction) {
            $report(Reasons::textDirection($where));

            return false;
        }
        if ($joins) {
            foreach (Text::joinedPlaceholders($prepared->folded) as $name) {
                $report(Reasons::placeholderJoined($where, $name));
            }
        }
        foreach (Text::secretRequests($prepared, $this->rules->requests, $this->rules->words) as $words) {
            $report(Reasons::secretRequest($where, $words));
        }
        foreach (Text::blockedWords($prepared, $this->rules->words) as $word) {
            $report(Reasons::blockedWord($where, $word));
        }
        foreach (Text::contactDetails($prepared, $this->rules->contacts) as $item) {
            $report(Reasons::contactDetails($where, $item['kind'], $item['value']));
        }

        return true;
    }

    private function languageAllowed(string $code): bool
    {
        $allowed = $this->rules->languages;
        if (null === $allowed) {
            return true;
        }
        $lower = Bytes::asciiLower($code);
        foreach ($allowed as $item) {
            if ($lower === $item || str_starts_with($lower, "{$item}-")) {
                return true;
            }
        }

        return false;
    }

    /** `{language: {id: text}}` (translations) or `{name: {language: text}}` (placeholder fallbacks). */
    private function textGroups(mixed $value, string $path, bool $languageFirst): void
    {
        if (!$value instanceof JsonObject) {
            $this->add(Reasons::invalidDocument($this->at($path)));

            return;
        }
        foreach ($value as $outer => $group) {
            $groupPath = Documents::pointer($path, $outer);
            if (!$group instanceof JsonObject || ($languageFirst && 1 !== preg_match(self::LANGUAGE, $outer))) {
                $this->add(Reasons::invalidDocument($this->at($groupPath)));
                continue;
            }
            if ($languageFirst && $this->enforce && !$this->languageAllowed($outer)) {
                $this->add(Reasons::languageNotAllowed($this->at($groupPath, $outer), $outer));
            }
            foreach ($group as $inner => $text) {
                $textPath = Documents::pointer($groupPath, $inner);
                $language = $languageFirst ? $outer : $inner;
                if (!\is_string($text) || 1 !== preg_match(self::LANGUAGE, $language)) {
                    $this->add(Reasons::invalidDocument($this->at($textPath)));
                    continue;
                }
                // A fallback is shown as it is: it holds no placeholders of its own
                $this->text($text, $textPath, $language, $languageFirst);
            }
        }
    }

    // ADDRESSES

    /** @param list<Parameter> $parameters */
    private function placeholders(array $parameters, string $path): void
    {
        foreach ($parameters as $parameter) {
            foreach (Text::placeholdersIn($parameter['value']) as $name) {
                if (!\in_array($name, $this->rules->placeholders, true)) {
                    $this->add(Reasons::placeholderNotAllowed($this->at($path), $name));
                }
            }
        }
    }

    /**
     * True for a host that Clikgate serves links on: one of Clikgate's own link domains, one the settings list
     * under `web.link_domains`, or one this request names. Where a link there leads is decided by Clikgate when
     * it is opened, so such an address is signed only as a Clikgate link, with its destination.
     */
    private function linkHost(string $host): bool
    {
        if (Address::isClikgateLinkHost($host)) {
            return true;
        }
        foreach ($this->rules->linkDomains as $pattern) {
            if (Address::underDomain($host, $pattern['host'])) {
                return true;
            }
        }
        foreach ($this->linkHosts as $item) {
            if (Address::underDomain($host, $item)) {
                return true;
            }
        }

        return false;
    }

    /** The host of an https address must be one of the organisation's own. Returns false after adding the reason. */
    private function host(string $host, string $path): bool
    {
        if ($this->linkHost($host)) {
            $this->add(Reasons::clikgateLinkRequired($this->at($path), $host));

            return false;
        }
        if (!Address::domainAllowed($host, $this->rules->domains)) {
            $this->add(Reasons::domainNotAllowed($this->at($path), $host));

            return false;
        }

        return true;
    }

    private function web(string $address, string $path): void
    {
        $read = Address::readWebAddress($address);
        if (!$read['ok']) {
            $this->add(Reasons::invalidWebAddress($this->at($path), $address, $read['problem']));

            return;
        }
        if (!$this->enforce || !$this->host($read['value']['host'], $path)) {
            return;
        }
        foreach ($read['value']['parameters'] as $parameter) {
            if (!\in_array($parameter['name'], Data::UTM_PARAMETERS, true) && !\in_array($parameter['name'], $this->rules->webParameters, true)) {
                $this->add(Reasons::webParameterNotAllowed($this->at($path), $read['value']['host'], $parameter['name']));
            }
        }
        $this->placeholders($read['value']['parameters'], $path);
    }

    /** @param AppPath $value */
    private function appPath(array $value, string $path): void
    {
        if (!$this->enforce) {
            return;
        }
        $written = '/' . implode('/', $value['segments']);
        $names = Address::pathParameters($value['segments'], $this->rules->paths);
        if (null === $names) {
            if ('refuse' === $this->rules->otherPaths) {
                $this->add(Reasons::pathNotAllowed($this->at($path), $written));

                return;
            }
            // Not listed: allowed as a plain page, with nothing that looks like a phone or account number in it,
            // counted over the whole path so that a number can't be spread over its segments
            if (Address::digitCount($written) >= 7) {
                $this->add(Reasons::pathNumberNotAllowed($this->at($path), $written));
            }
            foreach ($value['parameters'] as $parameter) {
                $this->add(Reasons::pathParameterNotAllowed($this->at($path), $written, $parameter['name']));
            }

            return;
        }
        if (!\in_array('*', $names, true)) {
            foreach ($value['parameters'] as $parameter) {
                if (!\in_array($parameter['name'], $names, true)) {
                    $this->add(Reasons::pathParameterNotAllowed($this->at($path), $written, $parameter['name']));
                }
            }
        }
        $this->placeholders($value['parameters'], $path);
    }

    /**
     * A deep link: a page of the app, written as an app path, as an app link on the app's own scheme, or as an app
     * link in its web form (`https://host/page`). In all three the app is handed a path and its parameters, so
     * those follow the app path rules whichever way they are written.
     *
     * @param list<Parameter> $extra
     */
    private function deepLink(string $address, string $path, array $extra = []): void
    {
        // The host of an app link in its web form
        $host = null;
        if (str_starts_with($address, '/')) {
            $read = Address::readAppPath($address);
        } elseif (str_starts_with($address, 'https://')) {
            $web = Address::readWebAddress($address);
            if (!$web['ok']) {
                $this->add(Reasons::invalidWebAddress($this->at($path), $address, $web['problem']));

                return;
            }
            // A phone opens the page by the path and parameters of the address, and never asks anybody where the
            // address leads: so it must read as an app path, and it is checked as one
            $link = Address::readHttpsAppLink($address);
            $read = $link['ok'] ? ['ok' => true, 'value' => $link['value']['app']] : ['ok' => false, 'problem' => $link['problem']];
            $host = $web['value']['host'];
        } else {
            $scheme = Address::schemeOf($address);
            if (null === $scheme) {
                $this->add(Reasons::invalidAppAddress($this->at($path), $address));

                return;
            }
            if ($this->enforce && !\in_array($scheme, $this->rules->schemes, true)) {
                $this->add(Reasons::schemeNotAllowed($this->at($path), $scheme));

                return;
            }
            $read = Address::readAppLink($address);
        }
        if (!$read['ok']) {
            $this->add(Reasons::invalidAppAddress($this->at($path), $address));

            return;
        }
        $all = $read['value']['parameters'];
        foreach ($extra as $parameter) {
            foreach ($all as $item) {
                if ($item['name'] === $parameter['name']) {
                    $this->add(Reasons::invalidAppAddress($this->at($path), $address));

                    return;
                }
            }
            $all[] = $parameter;
        }
        if (null !== $host && $this->enforce && !$this->appLinkHost($host, $read['value']['segments'], $path)) {
            return;
        }
        $this->appPath(['segments' => $read['value']['segments'], 'parameters' => $all], $path);
    }

    /**
     * The host of an app link in its web form (`https://host/page`). A phone opens the page by its path and asks
     * nothing of the host, so the host only has to be one the organisation calls its own: one of `web.domains`;
     * or one of its own link domains (`web.link_domains`), for a page it listed under `app.paths`. Anything else
     * on a domain that Clikgate serves links on is taken for a Clikgate link, and belongs in a Clikgate link
     * button. Returns false after adding the reason.
     *
     * @param list<string> $segments
     */
    private function appLinkHost(string $host, array $segments, string $path): bool
    {
        if ($this->linkHost($host)) {
            $ownLinkDomain = false;
            foreach ($this->rules->linkDomains as $pattern) {
                $ownLinkDomain = $ownLinkDomain || Address::underDomain($host, $pattern['host']);
            }
            if ($ownLinkDomain && null !== Address::pathParameters($segments, $this->rules->paths)) {
                return true;
            }
            $this->add(Reasons::appLinkOnLinkDomain($this->at($path), $host, '/' . implode('/', $segments)));

            return false;
        }
        if (!Address::domainAllowed($host, $this->rules->domains)) {
            $this->add(Reasons::domainNotAllowed($this->at($path), $host));

            return false;
        }

        return true;
    }

    // ACTIONS

    private function action(mixed $value, string $path, ?JsonObject $links): void
    {
        ++$this->actions;
        if ($this->actions > Data::MAX_ACTIONS) {
            // More actions than a signer looks at: one reason, and the document's check ends
            $this->stop(Reasons::invalidDocument($this->at($path)));
        }
        if (!$value instanceof JsonObject) {
            $this->add(Reasons::invalidAction($this->at($path)));

            return;
        }
        $type = $value->get('type');
        if (!\is_string($type)) {
            $this->add(Reasons::invalidAction($this->at($path)));

            return;
        }
        $fields = self::ACTION_FIELDS[$type] ?? null;
        if (null === $fields) {
            $this->add(Reasons::unknownAction($this->at(Documents::pointer($path, 'type')), $type));

            return;
        }
        foreach ($value->keys() as $key) {
            if (!\in_array($key, $fields, true)) {
                $this->add(Reasons::invalidAction($this->at($path)));

                return;
            }
        }
        if ('deep_link' === $type) {
            $target = $value->get('path');
            if (!\is_string($target)) {
                $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'path'))));
            } else {
                $this->deepLink($target, Documents::pointer($path, 'path'));
            }
            $fallback = $value->get('fallback');
            if (null !== $fallback) {
                $fallbackPath = Documents::pointer($path, 'fallback');
                if (!$fallback instanceof JsonObject || 1 !== \count($fallback)) {
                    $this->add(Reasons::invalidAction($this->at($fallbackPath)));
                } elseif (\is_string($fallback->get('path'))) {
                    $this->deepLink($fallback->get('path'), Documents::pointer($fallbackPath, 'path'));
                } elseif (\is_string($fallback->get('url'))) {
                    $this->web($fallback->get('url'), Documents::pointer($fallbackPath, 'url'));
                } else {
                    $this->add(Reasons::invalidAction($this->at($fallbackPath)));
                }
            }
        } elseif ('web' === $type) {
            $url = $value->get('url');
            if (!\is_string($url)) {
                $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'url'))));
            } else {
                $this->web($url, Documents::pointer($path, 'url'));
            }
            if ($value->has('open_in') && 'in_app' !== $value->get('open_in') && 'browser' !== $value->get('open_in')) {
                $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'open_in'))));
            }
            if ($value->has('add_utm') && !\is_bool($value->get('add_utm'))) {
                $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'add_utm'))));
            }
        } elseif ('clikgate_link' === $type) {
            $id = $value->get('link_id');
            if (!\is_string($id) || 1 !== preg_match(self::ID, $id)) {
                $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'link_id'))));
            } elseif (null === $links || !$links->get($id) instanceof JsonObject) {
                $this->add(Reasons::linkNotListed($this->at(Documents::pointer($path, 'link_id')), $id));
            }
        } elseif ('message' === $type) {
            $id = $value->get('message_id');
            if (!\is_string($id) || 1 !== preg_match(self::ID, $id)) {
                $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'message_id'))));
            }
        } elseif ('referral_invite' === $type) {
            $program = $value->get('program_id');
            if (null !== $program && (!\is_string($program) || 1 !== preg_match(self::ID, $program))) {
                $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'program_id'))));
            }
        } elseif ('custom' === $type) {
            $this->custom($value, $path);
        }
    }

    private function custom(JsonObject $value, string $path): void
    {
        $key = $value->get('key');
        if (!\is_string($key) || 1 !== preg_match(Address::CUSTOM_ACTION_KEY, $key)) {
            $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'key'))));

            return;
        }
        $values = $value->get('values');
        if (null !== $values && !$values instanceof JsonObject) {
            $this->add(Reasons::invalidAction($this->at(Documents::pointer($path, 'values'))));

            return;
        }
        $pattern = null;
        foreach ($this->rules->customActions as $item) {
            if ($item['key'] === $key) {
                $pattern = $item;
                break;
            }
        }
        if ($this->enforce && null === $pattern) {
            $this->add(Reasons::customActionNotAllowed($this->at(Documents::pointer($path, 'key')), $key));

            return;
        }
        $allowed = null === $pattern ? [] : $pattern['values'];
        foreach ($values ?? [] as $name => $item) {
            $valuePath = Documents::pointer(Documents::pointer($path, 'values'), $name);
            $scalar = \is_string($item) || \is_int($item) || $item instanceof Decimal || \is_bool($item);
            if (1 !== preg_match(Address::CUSTOM_ACTION_KEY, $name) || !$scalar || (\is_string($item) && Bytes::codePointLength($item) > self::MAX_VALUE_LENGTH)) {
                $this->add(Reasons::invalidAction($this->at($valuePath)));
                continue;
            }
            if ($this->enforce && !\in_array('*', $allowed, true) && !\in_array($name, $allowed, true)) {
                $this->add(Reasons::customValueNotAllowed($this->at($valuePath), $key, $name));
                continue;
            }
            if (\is_string($item)) {
                $this->value($item, $valuePath);
            }
        }
    }

    /** A text an action hands the app (a custom action's value, a Clikgate link's data): it follows the text rules. */
    private function value(string $item, string $path): void
    {
        $this->text($item, $path, null, true);
    }

    private function translationKey(mixed $item, string $path): void
    {
        if (!\is_string($item) || 1 !== preg_match(self::TRANSLATION_KEY, $item)) {
            $this->add(Reasons::invalidDocument($this->at($path)));

            return;
        }
        if (!$this->enforce) {
            return;
        }
        // The app shows its own text for this key, which the signer never sees: only keys the organisation listed
        foreach ($this->rules->translationKeys as $entry) {
            if (str_ends_with($entry, '*') ? str_starts_with($item, substr($entry, 0, -1)) : $item === $entry) {
                return;
            }
        }
        $this->add(Reasons::translationKeyNotAllowed($this->at($path), $item));
    }

    // THE REST OF THE MESSAGE

    /**
     * Walks a part of the message: actions go to the action rules, any other text must not be an address. With
     * `$collect`, every text under a key `asset_id` or `image` is added to `$assets`.
     *
     * @param list<array{0: string, 1: string}> $assets
     */
    private function walk(mixed $value, string $path, ?JsonObject $links, bool $collect, array &$assets): void
    {
        if (\is_string($value)) {
            if (1 === preg_match(self::ADDRESS_LIKE, $value)) {
                $this->add(Reasons::addressOutsideAction($this->at($path), $value));
            }

            return;
        }
        if (\is_array($value)) {
            foreach ($value as $index => $item) {
                $this->walk($item, Documents::pointer($path, $index), $links, $collect, $assets);
            }

            return;
        }
        if (!$value instanceof JsonObject) {
            return;
        }
        foreach ($value as $key => $item) {
            $itemPath = Documents::pointer($path, $key);
            if ('action' === $key || 'tap_action' === $key) {
                if (null !== $item) {
                    $this->action($item, $itemPath, $links);
                }
                continue;
            }
            if ('translation_key' === $key) {
                if (null !== $item) {
                    $this->translationKey($item, $itemPath);
                }
                continue;
            }
            if ($collect && ('asset_id' === $key || 'image' === $key) && \is_string($item)) {
                $assets[] = [$item, $itemPath];
            }
            $this->walk($item, $itemPath, $links, $collect, $assets);
        }
    }

    /** @param list<array{0: string, 1: string}> $used */
    private function assets(mixed $value, array $used): void
    {
        $listed = $value instanceof JsonObject ? $value : null;
        if (!$value instanceof Absent && null === $listed) {
            $this->add(Reasons::invalidDocument($this->at('/message/assets')));
        }
        foreach ($listed ?? [] as $id => $asset) {
            $path = Documents::pointer('/message/assets', $id);
            $variants = $asset instanceof JsonObject ? $asset->get('variants') : null;
            if (1 !== preg_match(self::ID, $id) || !$variants instanceof JsonObject || 0 === \count($variants)) {
                $this->add(Reasons::invalidAsset($this->at($path), $id));
                continue;
            }
            foreach ($variants as $density => $variant) {
                $bytes = $variant instanceof JsonObject ? $variant->get('bytes') : null;
                $ok = $variant instanceof JsonObject
                    && \is_string($variant->get('sha256'))
                    && 1 === preg_match(self::SHA256, $variant->get('sha256'))
                    && \is_int($bytes)
                    && $bytes >= 1
                    && $bytes <= self::MAX_ASSET_BYTES;
                if (!$ok) {
                    $this->add(Reasons::invalidAsset($this->at(Documents::pointer(Documents::pointer($path, 'variants'), $density)), $id));
                }
            }
        }
        foreach ($used as [$id, $path]) {
            if (null === $listed || 1 !== preg_match(self::ID, $id) || !$listed->get($id) instanceof JsonObject) {
                $this->add(Reasons::assetNotListed($this->at($path), $id));
            }
        }
    }

    private function links(mixed $value): ?JsonObject
    {
        if ($value instanceof Absent) {
            return null;
        }
        if (!$value instanceof JsonObject) {
            $this->add(Reasons::invalidDocument($this->at('/message/links')));

            return null;
        }
        foreach ($value as $id => $link) {
            $path = Documents::pointer('/message/links', $id);
            if (1 !== preg_match(self::ID, $id) || !$link instanceof JsonObject || 2 !== \count($link) || !$link->has('deep_link') || !$link->has('web_url')) {
                $this->add(Reasons::invalidLink($this->at($path), $id));
                continue;
            }
            $deep = $link->get('deep_link');
            $web = $link->get('web_url');
            if (null === $deep && null === $web) {
                $this->add(Reasons::invalidLink($this->at($path), $id));
                continue;
            }
            if (null !== $web) {
                if (!\is_string($web)) {
                    $this->add(Reasons::invalidLink($this->at(Documents::pointer($path, 'web_url')), $id));
                } else {
                    $this->web($web, Documents::pointer($path, 'web_url'));
                }
            }
            if (null !== $deep) {
                $deepPath = Documents::pointer($path, 'deep_link');
                $data = $deep instanceof JsonObject ? $deep->get('data') : null;
                $target = $deep instanceof JsonObject ? $deep->get('path') : null;
                if (!$deep instanceof JsonObject || 2 !== \count($deep) || !\is_string($target) || !$data instanceof JsonObject) {
                    $this->add(Reasons::invalidLink($this->at($deepPath), $id));
                    continue;
                }
                // What the link hands the app besides the path counts as that path's parameters
                $extra = [];
                $texts = [];
                $fine = true;
                foreach ($data as $name => $item) {
                    $scalar = null === $item || \is_int($item) || $item instanceof Decimal || \is_bool($item) || (\is_string($item) && Bytes::codePointLength($item) <= self::MAX_VALUE_LENGTH);
                    if (1 !== preg_match(self::DATA_NAME, $name) || !$scalar) {
                        $fine = false;
                    } else {
                        $extra[] = ['name' => $name, 'value' => \is_string($item) ? '' : self::stringOf($item)];
                        if (\is_string($item)) {
                            $texts[] = [$item, Documents::pointer(Documents::pointer($deepPath, 'data'), $name)];
                        }
                    }
                }
                if (!$fine) {
                    $this->add(Reasons::invalidLink($this->at(Documents::pointer($deepPath, 'data')), $id));
                } else {
                    // What a Clikgate link opens in the app is a path of the app: never another link
                    if (!str_starts_with($target, '/')) {
                        $this->add(Reasons::invalidAppAddress($this->at(Documents::pointer($deepPath, 'path')), $target));
                    } else {
                        $this->deepLink($target, Documents::pointer($deepPath, 'path'), $extra);
                    }
                    // The texts among them are read by the app like a custom action's values
                    foreach ($texts as [$item, $itemPath]) {
                        $this->value($item, $itemPath);
                    }
                }
            }
        }

        return $value;
    }

    /** `String(value)` for a number, a boolean or null. */
    private static function stringOf(mixed $value): string
    {
        return match (true) {
            null === $value => 'null',
            true === $value => 'true',
            false === $value => 'false',
            $value instanceof Decimal => $value->text,
            \is_int($value) => (string) $value,
            default => '',
        };
    }
}
