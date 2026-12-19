<?php

declare(strict_types=1);

// The unsubscribe page of smtp.php, on your website. A link in an email is also opened by scanners, so opening it
// changes nothing: the button does.

use Clikgate\Clikgate;
use Clikgate\Exception\ClikgateException;

require_once __DIR__ . '/vendor/autoload.php';
require_once __DIR__ . '/stop-link.php';

$customerId = $_GET['u'] ?? null;
$given = $_GET['s'] ?? null;
if (!is_string($customerId) || !is_string($given) || '' === (string) getenv('LINK_SECRET') || !hash_equals(seal($customerId), $given)) {
    http_response_code(404);
    exit('Not found');
}
header('Content-Type: text/html; charset=utf-8');
if ('POST' !== ($_SERVER['REQUEST_METHOD'] ?? '')) {
    exit('<form method="post"><button>Stop these emails</button></form>');
}
try {
    (new Clikgate())->messages->optOut($customerId, 'email');
    echo 'You will get no more of these emails.';
} catch (ClikgateException) {
    http_response_code(503);
    echo 'Please try again in a minute.';
}
