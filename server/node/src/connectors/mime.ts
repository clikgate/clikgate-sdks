// An email as it goes over SMTP: 7-bit, CRLF, and no header that a value brought with it.
const MAX_WORD_BYTES = 45;
/* eslint-disable no-control-regex */
const CONTROLS = /[\u0000-\u001f\u007f]+/g;
const PLAIN = /^[ -~]*$/;
/* eslint-enable no-control-regex */

/** A header's value on one line. */
const line = (value: string): string => value.replace(CONTROLS, ' ').trim();

/** RFC 2047: the text in words of at most 45 bytes of UTF-8, none of which ends inside a character. */
function encodedWords(value: string): string[] {
  const words: string[] = [];
  let word = '';
  let bytes = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > MAX_WORD_BYTES) {
      words.push(word);
      word = '';
      bytes = 0;
    }
    word += char;
    bytes += size;
  }
  words.push(word);
  return words.map((item) => `=?UTF-8?B?${Buffer.from(item, 'utf8').toString('base64')}?=`);
}

const quoted = (name: string): string => `"${name.replace(/(["\\])/g, '\\$1')}"`;

/** @internal `"Shop" <hello@shop.example>`, or the address alone. */
export function mailbox(name: string | undefined, address: string): string {
  const shown = line(name ?? '');
  return shown === '' ? address : `${PLAIN.test(shown) ? quoted(shown) : encodedWords(shown).join(' ')} <${address}>`;
}

/** A header; a long one is folded where it has a space (a word without one stays whole). */
function header(name: string, parts: string[]): string {
  let out = `${name}:`;
  let length = out.length;
  for (const part of parts) {
    if (length + 1 + part.length > 76 && length > name.length + 1) {
      out += '\r\n';
      length = 0;
    }
    out += ` ${part}`;
    length += 1 + part.length;
  }
  return out;
}

const textHeader = (name: string, value: string): string => {
  const shown = line(value);
  // What looks like an encoded word, or is too long for one line, is encoded as well
  return PLAIN.test(shown) && !shown.includes('=?') && shown.length < 900 ? header(name, shown.split(' ')) : header(name, encodedWords(shown));
};

/** A header of the message. Whole, never folded: mail programs read the address in List-Unsubscribe as it stands. */
const ownHeader = (name: string, value: string): string => (PLAIN.test(value) ? `${name}: ${value}` : header(name, encodedWords(value)));

function part(type: 'plain' | 'html', content: string): string[] {
  const body = Buffer.from(content.replace(/\r\n?|\n/g, '\r\n'), 'utf8').toString('base64');
  return [`Content-Type: text/${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', ...(body.match(/.{1,76}/g) ?? [''])];
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function date(ms: number): string {
  const at = new Date(ms);
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${DAYS[at.getUTCDay()] as string}, ${two(at.getUTCDate())} ${MONTHS[at.getUTCMonth()] as string} ${at.getUTCFullYear()} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())} +0000`;
}

/** @internal */
export interface Mail {
  from: { name: string | undefined; email: string };
  to: string;
  replyTo: string | undefined;
  subject: string;
  messageId: string;
  now: number;
  headers: Record<string, string>;
  text: string | null;
  html: string | null;
}

/** @internal The whole email, with CRLF line ends and one at its end. */
export function mime(mail: Mail): string {
  const boundary = `=_clikgate_${mail.messageId.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
  const parts = [...(mail.text === null ? [] : [part('plain', mail.text)]), ...(mail.html === null ? [] : [part('html', mail.html)])];
  const own = Object.entries(mail.headers).filter(([name]) => /^[A-Za-z][A-Za-z0-9-]{0,75}$/.test(name));
  const lines = [
    header('From', [mailbox(mail.from.name, mail.from.email)]),
    `To: ${mail.to}`,
    ...(mail.replyTo === undefined ? [] : [`Reply-To: ${mail.replyTo}`]),
    textHeader('Subject', mail.subject),
    `Date: ${date(mail.now)}`,
    `Message-ID: <${mail.messageId}>`,
    'MIME-Version: 1.0',
    ...own.map(([name, value]) => ownHeader(name, line(value))),
    ...(parts.length === 1 ? (parts[0] as string[]) : [`Content-Type: multipart/alternative; boundary="${boundary}"`, '', ...parts.flatMap((item) => [`--${boundary}`, ...item]), `--${boundary}--`]),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
