// Email over SMTP: one connection for one email. Until the first byte of the email is written, nothing can have been sent.
import * as net from 'node:net';
import * as tls from 'node:tls';
import { hostname } from 'node:os';
import { outcome } from '../messages/outcomes.js';
import { result, told, type Result } from './answers.js';
import { letterOf, readSender, type EmailOptions, type EmailSender } from './email.js';
import { NoAnswer } from './http.js';
import { mime } from './mime.js';
import { OptionReader } from './options.js';

export interface SmtpOptions extends EmailOptions {
  host: string;
  /** Default: 465 with `tls`, 587 with `starttls`, 25 with `none`. */
  port?: number;
  /** `starttls` (the default), `tls` from the first byte, or `none` for a server on this machine or in your own network. */
  security?: 'starttls' | 'tls' | 'none';
  username?: string;
  password?: string;
}

const PORTS = { tls: 465, starttls: 587, none: 25 } as const;
const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);
const MAX_REPLY = 65_536;

interface Reply {
  code: number;
  lines: string[];
}

/** One conversation. Every wait has the same time limit. */
class Conversation {
  #socket: net.Socket;
  readonly #timeoutMs: number;
  #buffer = '';
  #lines: string[] = [];
  #replies: Reply[] = [];
  #ended = false;
  #waiting: { resolve: (reply: Reply) => void; reject: (error: NoAnswer) => void; timer: NodeJS.Timeout } | null = null;

  private constructor(socket: net.Socket, timeoutMs: number) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    this.#listen();
  }

  static async open(host: string, port: number, secure: boolean, timeoutMs: number): Promise<Conversation> {
    const socket = secure ? tls.connect({ host, port, ...(net.isIP(host) === 0 ? { servername: host } : {}) }) : net.connect({ host, port });
    const ready = connected(socket, secure, timeoutMs);
    // What the server says with its first packet must not be missed
    const conversation = new Conversation(socket, timeoutMs);
    await ready;
    return conversation;
  }

  #listen(): void {
    this.#socket.on('data', (chunk: Buffer) => this.#read(chunk.toString('latin1')));
    this.#socket.on('error', () => this.#end());
    this.#socket.on('close', () => this.#end());
    this.#socket.on('end', () => this.#end());
  }

  #read(text: string): void {
    this.#buffer += text;
    if (this.#buffer.length > MAX_REPLY) {
      this.close();
      return;
    }
    for (let at = this.#buffer.indexOf('\n'); at >= 0; at = this.#buffer.indexOf('\n')) {
      const line = this.#buffer.slice(0, at).replace(/\r$/, '');
      this.#buffer = this.#buffer.slice(at + 1);
      const match = /^([2-5][0-9]{2})(?:([ -])(.*))?$/.exec(line);
      if (match === null) {
        this.close();
        return;
      }
      this.#lines.push(match[3] ?? '');
      if (this.#lines.length > 1000) {
        this.close();
        return;
      }
      if (match[2] === '-') continue;
      this.#replies.push({ code: Number(match[1]), lines: this.#lines });
      this.#lines = [];
    }
    const waiting = this.#waiting;
    const reply = waiting === null ? undefined : this.#replies.shift();
    if (waiting === null || reply === undefined) return;
    this.#waiting = null;
    clearTimeout(waiting.timer);
    waiting.resolve(reply);
  }

  #end(): void {
    this.#ended = true;
    const waiting = this.#waiting;
    this.#waiting = null;
    if (waiting === null) return;
    clearTimeout(waiting.timer);
    waiting.reject(new NoAnswer('lost'));
  }

  reply(): Promise<Reply> {
    const there = this.#replies.shift();
    if (there !== undefined) return Promise.resolve(there);
    if (this.#ended) return Promise.reject(new NoAnswer('lost'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting = null;
        this.close();
        reject(new NoAnswer('timeout'));
      }, this.#timeoutMs);
      this.#waiting = { resolve, reject, timer };
    });
  }

  say(line: string): Promise<Reply> {
    // What came before it was asked for is an answer to nothing
    this.#replies = [];
    this.#socket.write(`${line}\r\n`, 'utf8');
    return this.reply();
  }

  write(text: string): void {
    // Never 'latin1': it keeps the low byte of a character, and U+010A would become a line end
    this.#socket.write(text, 'utf8');
  }

  async secure(host: string): Promise<void> {
    const plain = this.#socket;
    plain.removeAllListeners('data');
    plain.removeAllListeners('end');
    plain.removeAllListeners('close');
    plain.removeAllListeners('error');
    plain.on('error', () => undefined);
    // Nothing that was said before the connection was secure counts after it
    this.#buffer = '';
    this.#lines = [];
    this.#replies = [];
    this.#ended = false;
    const socket = tls.connect({ socket: plain, host, ...(net.isIP(host) === 0 ? { servername: host } : {}) });
    const ready = connected(socket, true, this.#timeoutMs);
    this.#socket = socket;
    this.#listen();
    await ready;
  }

  close(): void {
    this.#socket.destroy();
    this.#end();
  }
}

function connected(socket: net.Socket, secure: boolean, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (): void => {
      clearTimeout(timer);
      socket.destroy();
      reject(new NoAnswer('not_connected'));
    };
    const timer = setTimeout(fail, timeoutMs);
    socket.once('error', fail);
    socket.once('close', fail);
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      socket.off('error', fail);
      socket.off('close', fail);
      resolve();
    });
  });
}

/** The server said no at one step. */
class Refused extends Error {
  readonly code: number;
  readonly step: string;
  constructor(code: number, step: string) {
    super(`${code} ${step}`);
    this.code = code;
    this.step = step;
  }
}

/** The server can't do what is needed: a word for the log. */
class Missing extends Error {}

const expect = (reply: Reply, step: string, ok: (code: number) => boolean = (code) => code >= 200 && code < 300): Reply => {
  if (!ok(reply.code)) throw new Refused(reply.code, step);
  return reply;
};

function refusal({ code, step }: Refused): Result {
  if (code === 530 || code === 535 || (step === 'auth' && code >= 500)) return result(outcome.failed('not_configured'), code, step);
  if (code >= 400 && code < 500) return result(outcome.retry('provider_unavailable'), code, step);
  // An answer out of turn (a 250 where 354 was due) is no better than a refusal
  return result(outcome.failed('provider_rejected'), code, step);
}

async function signIn(conversation: Conversation, ehlo: Reply, username: string, password: string): Promise<void> {
  const ways = new Set(ehlo.lines.filter((line) => /^AUTH[ =]/i.test(line)).flatMap((line) => line.slice(5).toUpperCase().split(/[ =]+/)));
  const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
  if (ways.has('PLAIN')) {
    expect(await conversation.say(`AUTH PLAIN ${base64(`\0${username}\0${password}`)}`), 'auth');
  } else if (ways.has('LOGIN')) {
    const more = (code: number): boolean => code === 334;
    expect(await conversation.say('AUTH LOGIN'), 'auth', more);
    expect(await conversation.say(base64(username)), 'auth', more);
    expect(await conversation.say(base64(password)), 'auth');
  } else throw new Missing('auth_missing');
}

/** @internal */
export function makeSmtp(given: SmtpOptions, seams: { now: () => number }): EmailSender {
  const options = new OptionReader('smtp', given);
  const host = options.text('host', /^[A-Za-z0-9._:-]{1,253}$/);
  const security = options.oneOf('security', ['starttls', 'tls', 'none']);
  const givenPort = options.raw('port') ?? PORTS[security];
  const port = typeof givenPort === 'number' && Number.isInteger(givenPort) && givenPort >= 1 && givenPort <= 65_535 ? givenPort : options.refuse('port', 'port must be a whole number from 1 to 65535.');
  const username = options.optional('username');
  const password = options.optional('password');
  const sender = readSender(options);
  const timeoutMs = options.timeout();
  options.done();
  if (username !== undefined && password === undefined) options.refuse('password', 'password is missing.');
  if (username === undefined && password !== undefined) options.refuse('username', 'username is missing.');
  if (username !== undefined && security === 'none' && !LOCAL.has(host)) options.refuse('security', "a password never goes over the network unprotected: use security 'starttls' or 'tls'.");
  const domain = sender.email.slice(sender.email.indexOf('@') + 1);
  const me = /^[A-Za-z0-9.-]+$/.test(hostname()) ? hostname() : 'localhost';

  return async (message) => {
    const letter = letterOf(message, sender);
    if ('outcome' in letter) return told('smtp', letter);
    if (letter.template !== null) return told('smtp', result(outcome.failed('not_configured'), 'template'));
    const mail = mime({ from: { name: letter.fromName, email: sender.email }, to: letter.to, replyTo: sender.replyTo, subject: letter.subject, messageId: `${letter.id}@${domain}`, now: seams.now(), headers: letter.headers, text: letter.text, html: letter.html });

    let conversation: Conversation | null = null;
    /** From here on the server may have the email, whatever happens. */
    let written = false;
    const run = async (): Promise<Result> => {
      const talk = (conversation = await Conversation.open(host, port, security === 'tls', timeoutMs));
      expect(await talk.reply(), 'greeting');
      let ehlo = expect(await talk.say(`EHLO ${me}`), 'ehlo');
      if (security === 'starttls') {
        if (!ehlo.lines.some((line) => line.trim().toUpperCase() === 'STARTTLS')) throw new Missing('starttls_missing');
        expect(await talk.say('STARTTLS'), 'starttls');
        await talk.secure(host);
        ehlo = expect(await talk.say(`EHLO ${me}`), 'ehlo');
      }
      if (username !== undefined) await signIn(talk, ehlo, username, password as string);
      expect(await talk.say(`MAIL FROM:<${sender.email}>`), 'mail');
      expect(await talk.say(`RCPT TO:<${letter.to}>`), 'rcpt');
      expect(await talk.say('DATA'), 'data', (code) => code === 354);
      written = true;
      talk.write(`${mail.replace(/^\./gm, '..')}.\r\n`);
      const taken = expect(await talk.reply(), 'body');
      return result(outcome.accepted(), taken.code);
    };
    let sent: Result;
    try {
      sent = await run();
    } catch (error) {
      if (error instanceof Refused) sent = refusal(error);
      else if (error instanceof Missing) sent = result(outcome.failed('not_configured'), error.message);
      else sent = result(written ? outcome.failed('internal') : outcome.retry('provider_unavailable'), error instanceof NoAnswer ? error.kind : 'lost');
    }
    const open = conversation as Conversation | null;
    // Said goodbye to, but not waited for: the message's outcome is known
    if (open !== null) void open.say('QUIT').catch(() => undefined).then(() => open.close());
    return told('smtp', sent);
  };
}
