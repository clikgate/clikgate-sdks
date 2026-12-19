<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Messages;

use Clikgate\Clikgate as Client;
use Clikgate\Messages\ContactRequest;
use Clikgate\Messages\Message;
use Clikgate\Messages\ValuesRequest;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Contracts\Container\Container;

/**
 * @internal Sets the functions of `clikgate.messages` on the client: invokable classes of the application, made by the
 * container when a message needs them.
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

    /** @return array<string, string> the send function's class by channel */
    private function senders(): array
    {
        $send = $this->setting('send');
        $out = [];
        foreach (self::CHANNELS as $channel) {
            $class = self::className(\is_array($send) ? ($send[$channel] ?? null) : null);
            if (null !== $class) {
                $out[$channel] = $class;
            }
        }

        return $out;
    }

    /** Calls a class of the application. What can't be called throws: the SDK answers as for any function that does. */
    private function call(string $class, #[\SensitiveParameter] ValuesRequest|ContactRequest|Message $given): mixed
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
        foreach ($this->senders() as $channel => $class) {
            $classes["send.{$channel}"] = $class;
        }
        foreach ($classes as $name => $class) {
            if (null !== $class && !$this->app->bound($class) && (!class_exists($class) || !method_exists($class, '__invoke'))) {
                return "clikgate.messages.{$name} must be a class with an __invoke() method; {$class} isn't one.";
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
        foreach ($this->senders() as $channel => $class) {
            $messages->onSend($channel, fn(#[\SensitiveParameter] Message $message): mixed => $this->call($class, $message));
        }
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
