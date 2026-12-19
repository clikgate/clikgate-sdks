<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Messages;

use Clikgate\Clikgate as Client;
use Clikgate\Connectors;
use Clikgate\Connectors\Connector;
use Clikgate\Connectors\InvalidToken;
use Clikgate\Exception\ConfigurationException;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\Message;
use Clikgate\Messages\ValuesRequest;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Contracts\Container\Container;

/**
 * @internal Sets the functions of `clikgate.messages` on the client: invokable classes of the application, made by the
 * container when a message needs them. A send function can be a provider connector as well: its name and its options.
 */
final class Functions
{
    private const CHANNELS = ['email', 'sms', 'push'];

    public function __construct(private readonly Container $app, private readonly Repository $config) {}

    private function setting(string $name): mixed
    {
        return $this->config->get("clikgate.messages.{$name}");
    }

    private static function className(mixed $value): ?string
    {
        return \is_string($value) && '' !== $value ? $value : null;
    }

    /** @return array<string, string|array<array-key, mixed>> the send function's class, or the connector's options, by channel */
    private function senders(): array
    {
        $send = $this->setting('send');
        $out = [];
        foreach (self::CHANNELS as $channel) {
            $given = \is_array($send) ? ($send[$channel] ?? null) : null;
            $given = \is_array($given) ? $given : self::className($given);
            if (null !== $given) {
                $out[$channel] = $given;
            }
        }

        return $out;
    }

    /**
     * Option names as the SDK writes them: `from_email` is `fromEmail`.
     *
     * @param array<array-key, mixed> $given
     *
     * @return array<array-key, mixed>
     */
    private static function camelCase(#[\SensitiveParameter] array $given): array
    {
        $out = [];
        foreach ($given as $name => $value) {
            $out[\is_string($name) ? self::camel($name) : $name] = $value;
        }

        return $out;
    }

    private static function camel(string $name): string
    {
        return lcfirst(str_replace('_', '', ucwords($name, '_')));
    }

    /**
     * A provider connector: `['connector' => 'sendgrid', 'api_key' => env('SENDGRID_API_KEY')]`. Emails come from Laravel's
     * own `mail.from` unless the options say otherwise.
     *
     * @param array<array-key, mixed> $given
     *
     * @throws ConfigurationException
     */
    private function connector(string $channel, #[\SensitiveParameter] array $given): Connector
    {
        $name = $given['connector'] ?? null;
        unset($given['connector']);
        $options = self::camelCase($given);
        if (\is_array($options['credentials'] ?? null)) {
            $options['credentials'] = self::camelCase($options['credentials']);
        }
        if ('email' === $channel) {
            $options['fromEmail'] ??= $this->config->get('mail.from.address');
            $options['fromName'] ??= $this->config->get('mail.from.name');
        }
        $class = self::className($options['onInvalidToken'] ?? null);
        if (null !== $class) {
            $this->check('on_invalid_token', $class);
            $options['onInvalidToken'] = fn(#[\SensitiveParameter] InvalidToken $gone): mixed => $this->call($class, $gone);
        }
        $connector = Connectors::make(\is_string($name) ? self::camel($name) : '', $options);
        if ($connector->channel !== $channel) {
            throw new ConfigurationException("The connector {$connector->name} sends {$connector->channel} messages.", 'invalid_option', param: 'connector');
        }

        return $connector;
    }

    private function check(string $name, string $class): void
    {
        if (!$this->app->bound($class) && (!class_exists($class) || !method_exists($class, '__invoke'))) {
            throw new ConfigurationException("{$name} must be a class with an __invoke() method; {$class} isn't one.", 'invalid_option', param: $name);
        }
    }

    /** Calls a class of the application. What can't be called throws: the SDK answers as for any function that does. */
    private function call(string $class, #[\SensitiveParameter] ValuesRequest|ContactRequest|Message|InvalidToken $given): mixed
    {
        $handler = $this->app->make($class);
        if (!\is_callable($handler)) {
            throw new \LogicException("{$class} has no __invoke() method.");
        }

        return $handler($given);
    }

    /** What is wrong with the classes of the configuration, or null. For the worker, so that it doesn't start with them. */
    public function problem(): ?string
    {
        $classes = ['values' => self::className($this->setting('values')), 'contact' => self::className($this->setting('contact'))];
        foreach ($this->senders() as $channel => $given) {
            if (\is_array($given)) {
                try {
                    $this->connector($channel, $given);
                } catch (ConfigurationException $e) {
                    return "clikgate.messages.send.{$channel}: {$e->getMessage()}";
                }
            } else {
                $classes["send.{$channel}"] = $given;
            }
        }
        foreach ($classes as $name => $class) {
            try {
                if (null !== $class) {
                    $this->check($name, $class);
                }
            } catch (ConfigurationException $e) {
                return "clikgate.messages.{$e->getMessage()}";
            }
        }
        $send = $this->setting('send');
        foreach (array_keys(\is_array($send) ? $send : []) as $channel) {
            if (!\in_array($channel, self::CHANNELS, true)) {
                return "clikgate.messages.send has an unknown channel \"{$channel}\": it takes email, sms and push.";
            }
        }

        return null;
    }

    /** @return list<string> */
    public function webhookSecrets(): array
    {
        $secrets = $this->setting('webhook_secret');
        $out = [];
        foreach (\is_array($secrets) ? $secrets : explode(',', \is_string($secrets) ? $secrets : '') as $secret) {
            if (\is_string($secret) && '' !== trim($secret)) {
                $out[] = trim($secret);
            }
        }

        return $out;
    }

    public function register(Client $client): void
    {
        $messages = $client->messages;
        $variables = $this->setting('variables');
        if (\is_array($variables) && [] !== $variables) {
            $list = [];
            foreach ($variables as $name => $item) {
                // ['first_name' => "The customer's first name"], or a list of names and descriptions
                $list[] = \is_string($name) ? ['name' => $name, 'description' => \is_string($item) ? $item : ''] : (\is_string($item) ? ['name' => $item] : $item);
            }
            $messages->setVariables($list);
        }
        $values = self::className($this->setting('values'));
        if (null !== $values) {
            $messages->onValues(function (#[\SensitiveParameter] ValuesRequest $request) use ($values): ?iterable {
                $given = $this->call($values, $request);

                return is_iterable($given) ? self::named($given) : null;
            });
        }
        $contact = self::className($this->setting('contact'));
        if (null !== $contact) {
            $messages->onContact(fn(#[\SensitiveParameter] ContactRequest $request): mixed => $this->call($contact, $request));
        }
        foreach ($this->senders() as $channel => $given) {
            $messages->onSend($channel, \is_array($given) ? $this->lazily($channel, $given) : fn(#[\SensitiveParameter] Message $message): mixed => $this->call($given, $message));
        }
    }

    /**
     * A connector that is made with its first message, and then kept: a wrong option doesn't stop what else the client is
     * for.
     *
     * @param array<array-key, mixed> $given
     *
     * @return \Closure(Message): mixed
     */
    private function lazily(string $channel, #[\SensitiveParameter] array $given): \Closure
    {
        $connector = null;

        return function (#[\SensitiveParameter] Message $message) use (&$connector, $channel, $given): mixed {
            $connector ??= $this->connector($channel, $given);

            return $connector($message);
        };
    }

    /**
     * @param iterable<mixed, mixed> $given
     *
     * @return array<string, mixed>
     */
    private static function named(#[\SensitiveParameter] iterable $given): array
    {
        $out = [];
        foreach ($given as $name => $value) {
            if (\is_string($name)) {
                $out[$name] = $value;
            }
        }

        return $out;
    }
}
