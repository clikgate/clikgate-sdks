// A mail server with a certificate (its key and certificate are the two arguments), for TransportTest.php: one port with
// STARTTLS, one that is secure from the first byte. Says what it got with each answer to QUIT. Prints `SMTP {…}`.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { TLSSocket, createServer as createSecure } from 'node:tls';

const options = { key: readFileSync(process.argv[2]), cert: readFileSync(process.argv[3]) };
const got = [];

function talk(socket, secure) {
  let buffer = '';
  let data = false;
  const ends = () => socket.removeAllListeners('data');
  socket.on('error', () => undefined);
  socket.on('data', (chunk) => {
    buffer += chunk.toString('latin1');
    for (;;) {
      const end = buffer.indexOf(data ? '\r\n.\r\n' : '\r\n');
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + (data ? 5 : 2));
      if (data) {
        data = false;
        got.push(`mail of ${line.length}`);
        socket.write('250 taken\r\n');
        continue;
      }
      const verb = line.split(/[ :]/)[0];
      got.push(`${secure ? 'secure' : 'plain'} ${verb}`);
      if (verb === 'EHLO') socket.write(secure ? '250-mail\r\n250 AUTH PLAIN\r\n' : '250-mail\r\n250 STARTTLS\r\n');
      else if (verb === 'STARTTLS') {
        ends();
        // More than was asked for: it must not be taken for an answer to what is said next
        socket.write('220 go\r\n530 not you\r\n');
        talk(new TLSSocket(socket, { isServer: true, ...options }), true);
        return;
      } else if (verb === 'AUTH') socket.write('235 in\r\n');
      else if (verb === 'DATA') {
        data = true;
        socket.write('354 go\r\n');
      } else socket.write('250 ok\r\n');
    }
  });
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const greet = (secure) => (socket) => {
  talk(socket, secure);
  socket.write('220 mail\r\n');
};
const control = createServer((socket) => socket.end(JSON.stringify(got.splice(0))));
console.log(`SMTP ${JSON.stringify({ starttls: await listen(createServer(greet(false))), tls: await listen(createSecure(options, greet(true)).on('tlsClientError', () => undefined)), control: await listen(control) })}`);
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
