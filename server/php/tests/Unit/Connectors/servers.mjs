// Servers on this machine that answer, refuse, drop and hang, for TransportTest.php. Prints `SERVERS {…}`.
import { createServer as createHttp } from 'node:http';
import { createServer as createHttp2 } from 'node:http2';
import { createServer as createTcp } from 'node:net';

const seen = { sockets: 0, bodies: [], sessions: 0, streams: [], raw: 0 };
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const read = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};

const http = createHttp(async (request, response) => {
  if (request.url === '/seen') return response.end(JSON.stringify(seen));
  if (request.url === '/endless') {
    response.on('error', () => undefined);
    const more = () => !response.destroyed && response.write('x'.repeat(65_536), () => setImmediate(more));
    return more();
  }
  seen.bodies.push([request.method, request.headers['content-length'], await read(request)]);
  response.writeHead(302, { 'Retry-After': '7', Location: 'http://127.0.0.1:1/' }).end('ok é');
});
http.on('connection', () => (seen.sockets += 1));

// Takes a connection and closes it as soon as something is said, or never says anything
const drop = createTcp((socket) => {
  seen.raw += 1;
  socket.on('error', () => undefined);
  socket.on('data', () => socket.destroy());
});
const hang = createTcp((socket) => socket.on('error', () => undefined).resume());

const http2 = createHttp2();
http2.on('session', () => (seen.sessions += 1));
http2.on('sessionError', () => undefined);
http2.on('stream', async (stream, headers) => {
  const path = headers[':path'];
  const { session } = stream;
  stream.on('error', () => undefined);
  seen.streams.push(path);
  if (path === '/refuse') return stream.close(7);
  if (path === '/drop') return session.socket.destroy();
  if (path === '/hang') return stream.resume();
  seen.bodies.push([headers[':method'], headers['content-length'], await read(stream)]);
  stream.respond({ ':status': 410, 'retry-after': '9' });
  stream.end('{"reason":"Unregistered"}');
  // Closes the connection behind its back, once this answer is out
  if (path === '/last') setTimeout(() => session.socket.destroy(), 20);
  return undefined;
});

const closed = createTcp();
const closedPort = await listen(closed);
await new Promise((resolve) => closed.close(resolve));
const ports = { http: await listen(http), drop: await listen(drop), hang: await listen(hang), http2: await listen(http2), closed: closedPort };
console.log(`SERVERS ${JSON.stringify(ports)}`);
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
