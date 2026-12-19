// The connection to Apple: HTTP/2, one that is kept, as Apple asks. After five minutes without use a new one is made, so
// that a message isn't written to a connection that is long gone.
import * as http2 from 'node:http2';
import { NoAnswer, type Answer, type Exchange } from './http.js';

const IDLE_MS = 300_000;
const MAX_ANSWER_BYTES = 1_048_576;

interface Kept {
  session: http2.ClientHttp2Session;
  connected: Promise<void>;
  usedAt: number;
  /** The last stream Apple worked on, once it said that the connection ends. */
  lastStream: number | null;
}

/** @internal */
export function http2Exchange(now: () => number = Date.now): Exchange {
  const kept = new Map<string, Kept>();

  const open = (origin: string): Kept => {
    const session = http2.connect(origin);
    const connected = new Promise<void>((resolve, reject) => {
      session.once('connect', () => resolve());
      session.once('error', () => reject(new NoAnswer('not_connected')));
      session.once('close', () => reject(new NoAnswer('not_connected')));
    });
    connected.catch(() => undefined);
    const item: Kept = { session, connected, usedAt: now(), lastStream: null };
    const forget = (): void => {
      if (kept.get(origin) === item) kept.delete(origin);
    };
    session.on('error', forget);
    session.on('close', forget);
    session.on('goaway', (_code: number, last: number) => {
      item.lastStream = last;
      forget();
    });
    // Only a message on its way keeps the process alive
    session.unref();
    kept.set(origin, item);
    return item;
  };

  const usable = (origin: string): Kept => {
    const found = kept.get(origin);
    if (found !== undefined && !found.session.closed && !found.session.destroyed && now() - found.usedAt < IDLE_MS) return found;
    if (found !== undefined) {
      kept.delete(origin);
      found.session.close();
    }
    return open(origin);
  };

  return async (ask) => {
    const url = new URL(ask.url);
    const item = usable(url.origin);
    const { session } = item;
    item.usedAt = now();
    return new Promise<Answer>((resolve, reject) => {
      let settled = false;
      let stream: http2.ClientHttp2Stream | null = null;
      const settle = (finish: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        finish();
      };
      const fail = (timedOut: boolean): void =>
        settle(() => {
          // Apple says itself which messages it never looked at
          const never = stream === null || stream.rstCode === http2.constants.NGHTTP2_REFUSED_STREAM || (item.lastStream !== null && stream.id !== undefined && stream.id > item.lastStream);
          reject(new NoAnswer(never ? 'not_connected' : timedOut ? 'timeout' : 'lost'));
          stream?.close(http2.constants.NGHTTP2_CANCEL);
          if (timedOut) {
            if (kept.get(url.origin) === item) kept.delete(url.origin);
            session.close();
          }
        });
      // This one keeps the process alive, until there is an answer
      const timer = setTimeout(() => fail(true), ask.timeoutMs);
      item.connected.then(
        () => {
          if (settled) return;
          if (session.closed || session.destroyed) {
            fail(false);
            return;
          }
          const body = Buffer.from(ask.body, 'utf8');
          try {
            stream = session.request({ ...ask.headers, [http2.constants.HTTP2_HEADER_METHOD]: ask.method, [http2.constants.HTTP2_HEADER_PATH]: url.pathname, 'content-length': String(body.byteLength) });
          } catch {
            fail(false);
            return;
          }
          let status = 0;
          const headers: Record<string, string> = {};
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on('response', (given) => {
            status = Number(given[http2.constants.HTTP2_HEADER_STATUS] ?? 0);
            for (const [name, value] of Object.entries(given)) if (typeof value === 'string') headers[name] = value;
          });
          stream.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_ANSWER_BYTES) fail(false);
            else chunks.push(chunk);
          });
          stream.on('end', () => {
            if (status !== 0) settle(() => resolve({ status, headers, text: Buffer.concat(chunks).toString('utf8') }));
          });
          stream.on('error', () => fail(false));
          stream.on('close', () => fail(false));
          stream.end(body);
        },
        () => fail(false),
      );
    });
  };
}
