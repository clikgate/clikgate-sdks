<?php

declare(strict_types=1);

$api = new \Clikgate\Tests\Unit\Messages\Api();
$api->queue = [\Clikgate\Tests\Unit\Messages\Api::sms('srq_1')];
$clikgate = $api->client();
$clikgate->messages->onSend('sms', static function (\Clikgate\Messages\SmsMessage $message): void {
    echo $message->sms->text;
});

return $clikgate;
