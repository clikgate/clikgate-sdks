<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One installation of an uninstall check request. `answered` and `result` come from `installations->getCheckRequest()`. */
final class UninstallCheckInstallation extends Model
{
    public readonly string $installationId;
    /** Whether your server answered for it; null in the webhook. */
    public readonly ?bool $answered;
    /** `unregistered`, `still_installed`, `no_push_token` or `no_answer`; null while waiting and in the webhook. */
    public readonly ?string $result;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->installationId = self::string($data, 'installation_id');
        $this->answered = self::bool($data, 'answered');
        $this->result = self::str($data, 'result');
    }
}
