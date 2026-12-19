<?php

declare(strict_types=1);

// A stand-in for an SMTP server: `php fake-smtp.php <mode>`. Prints its port, then answers connections one after
// another. What was received goes to stderr's file: `MAIL <the whole email as JSON>` for each one it took.

$mode = $argv[1] ?? 'accept';
$server = stream_socket_server('tcp://127.0.0.1:0');
if (false === $server) {
    exit(1);
}
$name = (string) stream_socket_get_name($server, false);
echo substr($name, (int) strrpos($name, ':') + 1), "\n";
$connections = 0;
while (true) {
    $c = @stream_socket_accept($server, 60);
    if (false === $c) {
        break;
    }
    ++$connections;
    fwrite(STDERR, "CONNECT\n");
    if ('busy' === $mode || ('busy_after_one' === $mode && $connections > 1)) {
        fwrite($c, "421 4.7.0 Try again later\r\n");
        fclose($c);
        continue;
    }
    fwrite($c, "220 fake ESMTP\r\n");
    while (false !== ($line = fgets($c))) {
        $word = strtoupper(substr(trim($line), 0, 4));
        if ('EHLO' === $word) {
            fwrite($c, 'bad_login' === $mode ? "250-fake\r\n250 AUTH LOGIN PLAIN\r\n" : "250 fake\r\n");
        } elseif ('AUTH' === $word) {
            fwrite($c, "535 5.7.8 No\r\n");
        } elseif ('RCPT' === $word && 'no_such_person' === $mode) {
            fwrite($c, "550 5.1.1 No such person\r\n");
        } elseif ('RCPT' === $word && 'later' === $mode) {
            fwrite($c, "451 4.2.0 Try again later\r\n");
        } elseif ('DATA' === $word) {
            fwrite($c, "354 Go on\r\n");
            $mail = '';
            while (false !== ($part = fgets($c)) && ".\r\n" !== $part) {
                $mail .= $part;
            }
            fwrite(STDERR, 'MAIL ' . json_encode($mail, JSON_THROW_ON_ERROR) . "\n");
            if ('lost_after_data' === $mode) {
                fclose($c);
                continue 2;
            }
            fwrite($c, "250 2.0.0 Ok\r\n");
            if ('lost_after_accept' === $mode) {
                fclose($c);
                continue 2;
            }
        } elseif ('QUIT' === $word) {
            fwrite($c, "221 Bye\r\n");
            break;
        } else {
            fwrite($c, "250 Ok\r\n");
        }
    }
    fclose($c);
}
