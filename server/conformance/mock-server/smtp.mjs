#!/usr/bin/env node
// A stand-in mail server for the `smtp` connector's cases (SPEC section 41.7). Listens on this machine only, has no TLS
// and delivers nothing. Prints `CLIKGATE_SMTP_READY {"port", "control"}`.
//   POST {control}/script   how the next connections are answered:
//       {"ehlo": ["AUTH PLAIN"], "replies": {"mail": "451 4.3.0 Try later"}, "drop": "body"}
//       replies: greeting, ehlo, auth, mail, rcpt, data, body (the answer to the email itself), quit
//       drop: the connection is closed instead of that answer; "hang": it stays silent instead
//   GET {control}/session   what the last connection said: {"connections", "commands", "auth", "envelope", "mail", "problems"}
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';

const GOOD = { greeting: '220 mail.test ESMTP', auth: '235 2.7.0 Signed in', mail: '250 2.1.0 Ok', rcpt: '250 2.1.5 Ok', data: '354 Go ahead', body: '250 2.0.0 Queued', quit: '221 2.0.0 Bye' };
const state = { script: {}, session: null, connections: 0 };
const fresh = () => ({ commands: [], auth: null, envelope: { from: null, to: [] }, mail: null, problems: [] });

const decodeQ = (text) => Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16))), 'latin1');
/** RFC 2047: encoded words next to each other are one text. */
const decodeWords = (value) =>
  value
    .replace(/(=\?[^?]+\?[bq]\?[^?]*\?=)\s+(?==\?)/gi, '$1')
    .replace(/(?:=\?utf-8\?[bq]\?[^?]*\?=)+/gi, (run) =>
      Buffer.concat([...run.matchAll(/=\?utf-8\?([bq])\?([^?]*)\?=/gi)].map(([, how, text]) => (how.toLowerCase() === 'b' ? Buffer.from(text, 'base64') : decodeQ(text)))).toString('utf8'),
    );

/** `"Shop" <hello@shop.example>` as its name and its address. The name is decoded after it is taken apart. */
function readAddress(value) {
  const [, shown, address] = /^(.*?)\s*<([^<>]*)>$/.exec(value) ?? [null, '', value];
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(shown);
  return { name: quoted === null ? decodeWords(shown) : decodeWords(quoted[1].replace(/\\(.)/g, '$1')), address };
}

function readPart(raw) {
  const at = raw.indexOf('\r\n\r\n');
  const head = at < 0 ? raw : raw.slice(0, at);
  const body = at < 0 ? '' : raw.slice(at + 4);
  const headers = {};
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { headers, body };
}

function readBody(part) {
  const encoding = (part.headers['content-transfer-encoding'] ?? '7bit').toLowerCase();
  if (encoding === 'base64') return Buffer.from(part.body, 'base64').toString('utf8');
  if (encoding !== 'quoted-printable') return part.body;
  return Buffer.from(part.body.replace(/[ \t]*=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16))), 'latin1').toString('utf8');
}

/** The email as a reader gets it: its headers decoded, its texts with LF and without line ends at the end. */
function readMail(raw, problems) {
  if (/[^\x00-\x7f]/.test(raw)) problems.push('not 7-bit');
  if (/(^|[^\r])\n|\r(?!\n)/.test(raw)) problems.push('a line end that is not CRLF');
  if (raw.split('\r\n').some((line) => line.length > 998)) problems.push('a line longer than 998 characters');
  const top = readPart(raw);
  const mail = { headers: {}, text: null, html: null };
  for (const [name, value] of Object.entries(top.headers)) if (!name.startsWith('content-')) mail.headers[name] = decodeWords(value);
  mail.from = readAddress(top.headers.from ?? '');
  delete mail.headers.from;
  const type = top.headers['content-type'] ?? 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  const parts = boundary === undefined ? [top] : top.body.split(`--${boundary}`).slice(1, -1).map((item) => readPart(item.replace(/^\r\n/, '').replace(/\r\n$/, '')));
  if (boundary !== undefined && !/^multipart\/alternative/i.test(type)) problems.push('not multipart/alternative');
  mail.order = parts.map((part) => (/^text\/html/i.test(part.headers['content-type'] ?? '') ? 'html' : 'text'));
  parts.forEach((part, i) => {
    if (!/charset="?utf-8"?/i.test(part.headers['content-type'] ?? '')) problems.push('a part that is not UTF-8');
    mail[mail.order[i]] = readBody(part).replace(/\r\n/g, '\n').replace(/\n+$/, '');
  });
  return mail;
}

const smtp = createServer((socket) => {
  const { script } = state;
  const session = fresh();
  state.session = session;
  state.connections += 1;
  let buffer = '';
  let expecting = null; // what the next line is, when it isn't a command
  let login = [];
  socket.setEncoding('latin1');
  socket.on('error', () => undefined);
  const reply = (step, text = GOOD[step]) => {
    if (script.drop === step) return socket.destroy();
    if (script.hang === step) return undefined;
    return socket.write(`${script.replies?.[step] ?? text}\r\n`, 'latin1');
  };
  const signedIn = (method, username, password) => {
    session.auth = { method, username, password };
    reply('auth');
  };
  const plain = (text) => {
    const [, username, password] = Buffer.from(text, 'base64').toString('utf8').split('\0');
    signedIn('PLAIN', username, password);
  };
  const command = (line) => {
    const verb = line.split(' ')[0].toUpperCase();
    session.commands.push(verb);
    if (verb === 'EHLO') {
      if (script.drop === 'ehlo') return socket.destroy();
      const lines = ['mail.test', ...(script.ehlo ?? ['8BITMIME'])];
      return socket.write(script.replies?.ehlo ? `${script.replies.ehlo}\r\n` : lines.map((item, i) => `250${i === lines.length - 1 ? ' ' : '-'}${item}\r\n`).join(''));
    }
    if (verb === 'AUTH') {
      const [, method, first] = line.split(' ');
      if (method.toUpperCase() === 'PLAIN') {
        if (first !== undefined) return plain(first);
        expecting = 'plain';
        return socket.write('334 \r\n');
      }
      if (method.toUpperCase() === 'LOGIN') {
        login = [];
        expecting = 'login';
        if (first !== undefined) login.push(first);
        return socket.write(`334 ${first === undefined ? 'VXNlcm5hbWU6' : 'UGFzc3dvcmQ6'}\r\n`);
      }
      return socket.write('504 5.5.4 Unknown\r\n');
    }
    if (verb === 'MAIL') {
      session.envelope.from = /<([^>]*)>/.exec(line)?.[1] ?? null;
      return reply('mail');
    }
    if (verb === 'RCPT') {
      session.envelope.to.push(/<([^>]*)>/.exec(line)?.[1] ?? null);
      return reply('rcpt');
    }
    if (verb === 'DATA') {
      if (script.drop !== 'data' && script.hang !== 'data' && (script.replies?.data ?? '354').startsWith('354')) expecting = 'data';
      return reply('data');
    }
    if (verb === 'QUIT') {
      reply('quit');
      return socket.end();
    }
    return socket.write(verb === 'RSET' || verb === 'NOOP' ? '250 2.0.0 Ok\r\n' : '502 5.5.2 Unknown\r\n');
  };
  socket.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      if (expecting === 'data') {
        const end = buffer.startsWith('.\r\n') ? 0 : buffer.indexOf('\r\n.\r\n');
        if (end < 0) return;
        const raw = end === 0 ? '' : buffer.slice(0, end + 2);
        buffer = buffer.slice(end === 0 ? 3 : end + 5);
        expecting = null;
        session.mail = readMail(raw.replace(/(^|\r\n)\./g, '$1'), session.problems);
        reply('body');
        continue;
      }
      const at = buffer.indexOf('\r\n');
      if (at < 0) return;
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      if (expecting === 'plain') {
        expecting = null;
        plain(line);
      } else if (expecting === 'login') {
        login.push(line);
        if (login.length < 2) socket.write('334 UGFzc3dvcmQ6\r\n');
        else {
          expecting = null;
          signedIn('LOGIN', ...login.map((item) => Buffer.from(item, 'base64').toString('utf8')));
        }
      } else command(line);
    }
  });
  reply('greeting');
});

const control = createHttp(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const answer = (value) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (req.method === 'POST' && req.url === '/script') {
    Object.assign(state, { script: JSON.parse(body), session: null, connections: 0 });
    return answer({});
  }
  if (req.url === '/session') return answer({ connections: state.connections, ...(state.session ?? fresh()) });
  return res.writeHead(404).end();
});

smtp.listen(0, '127.0.0.1', () =>
  control.listen(0, '127.0.0.1', () => console.log(`CLIKGATE_SMTP_READY ${JSON.stringify({ port: smtp.address().port, control: `http://127.0.0.1:${control.address().port}` })}`)),
);
// Gone with the tests that started it
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
