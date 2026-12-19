// Email through SendGrid, Brevo and Amazon SES.
import { readFileSync } from 'node:fs';
import { outcome, type SendOutcome } from '../messages/outcomes.js';
import type { EmailContent, EmailMessage } from '../messages/types.js';
import { awsCredentials, signAwsRequest, type AwsCredentials } from '../signing/core/vault/aws.js';
import { at, bodyOf, byStatus, call, result, retryAfter, told, type Result } from './answers.js';
import { emailAddress } from './contact.js';
import type { Ask, Exchange } from './http.js';
import { mailbox } from './mime.js';
import { OptionReader } from './options.js';
import { uuidOf } from './ids.js';

/** What every email connector takes. */
export interface EmailOptions {
  /** The address your emails come from. Your provider must know it. */
  fromEmail: string;
  /** The name next to it, unless your team wrote one in the message. */
  fromName?: string;
  /** Where answers go. */
  replyTo?: string;
  /** The longest one call may take, in milliseconds: 10 000, at most 15 000. */
  timeout?: number;
}

/** A send function for `onSend('email', …)`. */
export type EmailSender = (message: EmailMessage) => Promise<SendOutcome>;

/** @internal */
export interface Seams {
  exchange: Exchange;
  now: () => number;
}

/** @internal */
export interface Sender {
  email: string;
  name: string | undefined;
  replyTo: string | undefined;
}

/** @internal */
export function readSender(options: OptionReader): Sender {
  const address = (name: string, given: string | undefined): string | undefined => {
    if (given === undefined) return undefined;
    const found = emailAddress(given);
    return found ?? options.refuse(name, `${name} must be one email address, without a name.`);
  };
  return { email: address('fromEmail', options.text('fromEmail')) as string, name: options.optional('fromName'), replyTo: address('replyTo', options.optional('replyTo')) };
}

/** @internal */
export interface Letter {
  id: string;
  to: string;
  fromName: string | undefined;
  subject: string;
  text: string | null;
  html: string | null;
  template: string | null;
  data: Record<string, string>;
  headers: Record<string, string>;
}

/** @internal What is to be sent and to whom, or why it can't be. */
export function letterOf(message: EmailMessage, sender: Sender): Letter | Result {
  if (typeof message.contact !== 'string') return result(outcome.failed('not_configured'), 'contact_missing');
  const to = emailAddress(message.contact);
  if (to === null) return result(outcome.skipped('no_contact'), 'contact_unusable');
  const content: EmailContent = message.email;
  const { text, html, providerTemplateId: template } = content;
  if (!text && !html && template === null) return result(outcome.failed('not_configured'), 'content_empty');
  return { id: message.id, to, fromName: content.fromName ?? sender.name, subject: content.subject, text: text || null, html: html || null, template, data: { ...content.templateData }, headers: { ...content.headers } };
}

const isResult = (value: Letter | Result): value is Result => 'outcome' in value;
const JSON_TYPE = { 'content-type': 'application/json', accept: 'application/json' };
const notEmpty = (value: Record<string, unknown>): boolean => Object.keys(value).length > 0;

/** An email connector: what it asks for one letter, and how it reads the answer. */
function emailConnector(connector: string, sender: Sender, seams: Seams, ask: (letter: Letter) => Promise<Ask | Result>, read: (answer: Parameters<typeof byStatus>[0]) => Result): EmailSender {
  return async (message) => {
    const letter = letterOf(message, sender);
    if (isResult(letter)) return told(connector, letter);
    const request = await ask(letter);
    return told(connector, 'outcome' in request ? request : await call(seams.exchange, request, read));
  };
}

export interface SendGridOptions extends EmailOptions {
  /** An API key with "Mail Send". */
  apiKey: string;
  /** `eu` for an account in SendGrid's EU region. Default: `global`. */
  region?: 'global' | 'eu';
}

/** @internal */
export function makeSendgrid(given: SendGridOptions, seams: Seams): EmailSender {
  const options = new OptionReader('sendgrid', given);
  const apiKey = options.text('apiKey');
  const sender = readSender(options);
  const url = `https://${options.oneOf('region', ['global', 'eu']) === 'eu' ? 'api.eu.sendgrid.com' : 'api.sendgrid.com'}/v3/mail/send`;
  const timeoutMs = options.timeout();
  options.done();
  return emailConnector(
    'sendgrid',
    sender,
    seams,
    async (letter) => ({
      method: 'POST',
      url,
      headers: { ...JSON_TYPE, authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: letter.to }], custom_args: { clikgate_message_id: letter.id }, ...(letter.template === null ? {} : { dynamic_template_data: letter.data }) }],
        from: { email: sender.email, ...(letter.fromName ? { name: letter.fromName } : {}) },
        ...(sender.replyTo === undefined ? {} : { reply_to: { email: sender.replyTo } }),
        subject: letter.subject,
        ...(letter.template === null
          ? { content: [...(letter.text === null ? [] : [{ type: 'text/plain', value: letter.text }]), ...(letter.html === null ? [] : [{ type: 'text/html', value: letter.html }])] }
          : { template_id: letter.template }),
        ...(notEmpty(letter.headers) ? { headers: letter.headers } : {}),
      }),
      timeoutMs,
    }),
    (answer) => byStatus(answer),
  );
}

export interface BrevoOptions extends EmailOptions {
  /** An API key (not an SMTP key). */
  apiKey: string;
}

/** Brevo reads its template language in every content, also without a template: "{{", "{%" and "{#" lose their meaning with a space. */
const noTags = (text: string): string => text.replace(/\{(?=[{%#])/g, '{ ');

/** @internal */
export function makeBrevo(given: BrevoOptions, seams: Seams): EmailSender {
  const options = new OptionReader('brevo', given);
  const apiKey = options.text('apiKey');
  const sender = readSender(options);
  const timeoutMs = options.timeout();
  options.done();
  return emailConnector(
    'brevo',
    sender,
    seams,
    async (letter) => {
      // Brevo numbers its templates
      if (letter.template !== null && !/^[1-9][0-9]{0,14}$/.test(letter.template)) return result(outcome.failed('not_configured'), 'template');
      return {
        method: 'POST',
        url: 'https://api.brevo.com/v3/smtp/email',
        headers: { ...JSON_TYPE, 'api-key': apiKey },
        body: JSON.stringify({
          sender: { email: sender.email, ...(letter.fromName ? { name: noTags(letter.fromName) } : {}) },
          to: [{ email: letter.to }],
          ...(sender.replyTo === undefined ? {} : { replyTo: { email: sender.replyTo } }),
          subject: noTags(letter.subject),
          ...(letter.template === null
            ? { ...(letter.text === null ? {} : { textContent: noTags(letter.text) }), ...(letter.html === null ? {} : { htmlContent: noTags(letter.html) }) }
            : { templateId: Number(letter.template), ...(notEmpty(letter.data) ? { params: letter.data } : {}) }),
          headers: { ...letter.headers, idempotencyKey: uuidOf(letter.id), 'X-Mailin-custom': letter.id },
        }),
        timeoutMs,
      };
    },
    (answer) => {
      const code = at(bodyOf(answer), 'code');
      // It has an email with this key already: this one
      if (answer.status === 400 && code === 'duplicate_parameter') return result(outcome.accepted(), 400);
      return byStatus(answer, code);
    },
  );
}

/** Credentials of an AWS user or role that may call `ses:SendEmail`. */
export interface SesCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface SesOptions extends EmailOptions {
  /** The AWS region of your SES account: `eu-west-1`. */
  region: string;
  /** Credentials, or a function that returns them (asked for each email). Default: those of the place the process runs in. */
  credentials?: SesCredentials | (() => SesCredentials | Promise<SesCredentials>);
  /** The configuration set to send with. */
  configurationSet?: string;
}

const SES_LIMITED = new Set(['Throttling', 'TooManyRequests']);
const SES_ACCOUNT = new Set(['AccountSuspended', 'SendingPaused', 'MailFromDomainNotVerified', 'LimitExceeded']);

function credentialsOf(value: unknown): AwsCredentials | null {
  const given = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const { accessKeyId, secretAccessKey, sessionToken } = given;
  if (typeof accessKeyId !== 'string' || accessKeyId === '' || typeof secretAccessKey !== 'string' || secretAccessKey === '') return null;
  return { accessKeyId, secretAccessKey, ...(typeof sessionToken === 'string' && sessionToken !== '' ? { sessionToken } : {}) };
}

/** @internal */
export function makeSes(given: SesOptions, seams: Seams): EmailSender {
  const options = new OptionReader('ses', given);
  const region = options.text('region', /^[a-z]{2}(?:-[a-z]+)+-[0-9]{1,2}$/);
  const sender = readSender(options);
  const configurationSet = options.optional('configurationSet', /^[A-Za-z0-9_-]{1,64}$/);
  const credentials = options.raw('credentials');
  const timeoutMs = options.timeout();
  options.done();
  let find: () => unknown;
  if (credentials === undefined) {
    // As the key vaults of message signing find them: the environment, then what the platform gives
    find = awsCredentials(
      {
        fetch: async (url, init) => {
          const answer = await fetch(url, { method: init.method, headers: init.headers, body: init.body as never, signal: AbortSignal.timeout(init.timeoutMs ?? timeoutMs), redirect: 'error' });
          return { status: answer.status, text: () => answer.text() } as never;
        },
        env: process.env,
        now: seams.now,
        readFile: (path) => readFileSync(path, 'utf8'),
      },
      region,
    );
  } else if (typeof credentials === 'function') find = credentials as () => unknown;
  else {
    const kept = credentialsOf(credentials) ?? options.refuse('credentials', 'credentials need accessKeyId and secretAccessKey.');
    find = () => kept;
  }
  const url = `https://email.${region}.amazonaws.com${region.startsWith('cn-') ? '.cn' : ''}/v2/email/outbound-emails`;
  const utf8 = (Data: string): object => ({ Data, Charset: 'UTF-8' });

  return emailConnector(
    'ses',
    sender,
    seams,
    async (letter) => {
      let found: AwsCredentials | null;
      try {
        found = credentialsOf(await find());
      } catch {
        return result(outcome.retry('provider_unavailable'), 'credentials');
      }
      if (found === null) return result(outcome.failed('not_configured'), 'credentials');
      const headers = notEmpty(letter.headers) ? { Headers: Object.entries(letter.headers).map(([Name, Value]) => ({ Name, Value })) } : {};
      const body = JSON.stringify({
        FromEmailAddress: mailbox(letter.fromName, sender.email),
        Destination: { ToAddresses: [letter.to] },
        ...(sender.replyTo === undefined ? {} : { ReplyToAddresses: [sender.replyTo] }),
        Content:
          letter.template === null
            ? { Simple: { Subject: utf8(letter.subject), Body: { ...(letter.text === null ? {} : { Text: utf8(letter.text) }), ...(letter.html === null ? {} : { Html: utf8(letter.html) }) }, ...headers } }
            : { Template: { TemplateName: letter.template, TemplateData: JSON.stringify(letter.data), ...headers } },
        EmailTags: [{ Name: 'clikgate_message_id', Value: letter.id }],
        ...(configurationSet === undefined ? {} : { ConfigurationSetName: configurationSet }),
      });
      const signed = signAwsRequest({ method: 'POST', url, headers: { 'content-type': 'application/json' }, body, region, service: 'ses', credentials: found, now: seams.now() });
      return { method: 'POST', url, headers: signed, body, timeoutMs };
    },
    (answer) => {
      const type = answer.headers['x-amzn-errortype'] ?? at(bodyOf(answer), '__type');
      const name = typeof type === 'string' ? type.replace(/^.*#/s, '').replace(/:.*$/s, '').replace(/Exception$/, '') : undefined;
      if (answer.status >= 400 && name !== undefined) {
        if (SES_LIMITED.has(name)) return result(outcome.retry('rate_limited', retryAfter(answer)), answer.status, name);
        if (SES_ACCOUNT.has(name)) return result(outcome.failed('not_configured'), answer.status, name);
      }
      return byStatus(answer, name);
    },
  );
}
