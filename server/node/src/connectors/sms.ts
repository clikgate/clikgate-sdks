// SMS through Termii, Infobip, Africa's Talking and Twilio.
import { outcome, type SendOutcome } from '../messages/outcomes.js';
import type { SmsMessage } from '../messages/types.js';
import { at, bodyOf, byStatus, call, result, retryAfter, told, unreadable, type Result } from './answers.js';
import { phoneDigits } from './contact.js';
import type { Seams } from './email.js';
import type { Answer, Ask } from './http.js';
import { OptionReader } from './options.js';

/** A send function for `onSend('sms', …)`. */
export type SmsSender = (message: SmsMessage) => Promise<SendOutcome>;

export interface SmsOptions {
  /** The longest one call may take, in milliseconds: 10 000, at most 15 000. */
  timeout?: number;
}

const taken = (answer: Answer): boolean => answer.status >= 200 && answer.status < 300;
const JSON_TYPE = { 'content-type': 'application/json', accept: 'application/json' };
const FORM_TYPE = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();

function smsConnector(connector: string, seams: Seams, ask: (digits: string, message: SmsMessage) => Ask, read: (answer: Answer) => Result): SmsSender {
  return async (message) => {
    if (typeof message.contact !== 'string') return told(connector, result(outcome.failed('not_configured'), 'contact_missing'));
    const digits = phoneDigits(message.contact);
    if (digits === null) return told(connector, result(outcome.skipped('no_contact'), 'contact_unusable'));
    return told(connector, await call(seams.exchange, ask(digits, message), read));
  };
}

const GSM = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà\f^{}\\[~]|€');

export interface TermiiOptions extends SmsOptions {
  apiKey: string;
  /** Your sender ID, as Termii approved it. */
  sender: string;
  /** Your account's own address, from the Termii dashboard. */
  baseUrl: string;
  /** `dnd` also reaches numbers on the do-not-disturb list (Termii turns it on for you). Default: `generic`. */
  channel?: 'generic' | 'dnd';
}

/** @internal */
export function makeTermii(given: TermiiOptions, seams: Seams): SmsSender {
  const options = new OptionReader('termii', given);
  const apiKey = options.text('apiKey');
  const sender = options.text('sender');
  const url = `${options.baseUrl('baseUrl')}/api/sms/send`;
  const channel = options.oneOf('channel', ['generic', 'dnd']);
  const timeoutMs = options.timeout();
  options.done();
  return smsConnector(
    'termii',
    seams,
    (to, { sms: { text } }) => ({ method: 'POST', url, headers: JSON_TYPE, body: JSON.stringify({ api_key: apiKey, to, from: sender, sms: text, type: [...text].every((char) => GSM.has(char)) ? 'plain' : 'unicode', channel }), timeoutMs }),
    (answer) => {
      const body = bodyOf(answer);
      if (!taken(answer)) return byStatus(answer, at(body, 'code'));
      const id = at(body, 'message_id');
      return (typeof id === 'string' && id !== '') || at(body, 'code') === 'ok' ? result(outcome.accepted(), answer.status) : unreadable();
    },
  );
}

export interface InfobipOptions extends SmsOptions {
  apiKey: string;
  sender: string;
  /** Your account's own address: `xxxxx.api.infobip.com`. */
  baseUrl: string;
}

const INFOBIP_ACCOUNT = new Set([6, 11, 12, 13, 17, 18, 19]);

/** @internal */
export function makeInfobip(given: InfobipOptions, seams: Seams): SmsSender {
  const options = new OptionReader('infobip', given);
  const apiKey = options.text('apiKey');
  const sender = options.text('sender');
  const url = `${options.baseUrl('baseUrl')}/sms/3/messages`;
  const timeoutMs = options.timeout();
  options.done();
  return smsConnector(
    'infobip',
    seams,
    (to, { id, sms: { text } }) => ({ method: 'POST', url, headers: { ...JSON_TYPE, authorization: `App ${apiKey}` }, body: JSON.stringify({ messages: [{ sender, destinations: [{ to, messageId: id }], content: { text } }] }), timeoutMs }),
    (answer) => {
      const body = bodyOf(answer);
      if (!taken(answer)) return byStatus(answer, at(body, 'errorCode') ?? at(body, 'requestError', 'serviceException', 'messageId'));
      const group = at(body, 'messages', 0, 'status', 'groupId');
      const id = at(body, 'messages', 0, 'status', 'id');
      if (typeof group !== 'number' || typeof id !== 'number') return unreadable();
      const say = (value: SendOutcome): Result => result(value, answer.status, id);
      // 23: it has this message already
      if (id === 23 || ((group === 1 || group === 3) && id !== 21 && !INFOBIP_ACCOUNT.has(id))) return say(outcome.accepted());
      if (id === 21) return say(outcome.retry('provider_unavailable'));
      return say(outcome.failed(INFOBIP_ACCOUNT.has(id) ? 'not_configured' : 'provider_rejected'));
    },
  );
}

export interface AfricasTalkingOptions extends SmsOptions {
  apiKey: string;
  /** Your app's username; `sandbox` sends to the simulator. */
  username: string;
  /** Your sender ID or short code. Without one, Africa's Talking picks its own. */
  sender?: string;
}

/** @internal */
export function makeAfricasTalking(given: AfricasTalkingOptions, seams: Seams): SmsSender {
  const options = new OptionReader('africasTalking', given);
  const apiKey = options.text('apiKey');
  const username = options.text('username');
  const sender = options.optional('sender');
  const timeoutMs = options.timeout();
  options.done();
  const url = `https://api.${username === 'sandbox' ? 'sandbox.' : ''}africastalking.com/version1/messaging`;
  return smsConnector(
    'africas_talking',
    seams,
    (to, { sms: { text } }) => ({ method: 'POST', url, headers: { ...FORM_TYPE, apikey: apiKey }, body: form({ username, to: `+${to}`, message: text, bulkSMSMode: '1', ...(sender === undefined ? {} : { from: sender }) }), timeoutMs }),
    (answer) => {
      if (!taken(answer)) return byStatus(answer);
      const data = at(bodyOf(answer), 'SMSMessageData');
      const code = at(data, 'Recipients', 0, 'statusCode');
      if (typeof code !== 'number') {
        const message = at(data, 'Message');
        if (typeof message !== 'string' || !Array.isArray(at(data, 'Recipients')) || at(data, 'Recipients', 0) !== undefined) return unreadable();
        return result(outcome.failed(message === 'InvalidSenderId' ? 'not_configured' : 'provider_rejected'), answer.status, 'no_recipient');
      }
      if (code >= 100 && code <= 102) return result(outcome.accepted(), answer.status);
      return result(outcome.failed(code === 402 || code === 405 ? 'not_configured' : code === 500 || code === 501 ? 'internal' : 'provider_rejected'), answer.status, code);
    },
  );
}

export interface TwilioOptions extends SmsOptions {
  /** `AC…` */
  accountSid: string;
  /** The account's auth token; or give `apiKey` and `apiKeySecret`. */
  authToken?: string;
  /** `SK…` */
  apiKey?: string;
  apiKeySecret?: string;
  /** The number or sender ID messages come from; or give `messagingServiceSid`. */
  sender?: string;
  /** `MG…` */
  messagingServiceSid?: string;
}

const TWILIO_ACCOUNT = new Set([21212, 21408, 21603, 21606, 21608, 21659, 21703, 21705]);

/** @internal */
export function makeTwilio(given: TwilioOptions, seams: Seams): SmsSender {
  const options = new OptionReader('twilio', given);
  const accountSid = options.text('accountSid', /^[A-Za-z0-9]{1,64}$/);
  const authToken = options.optional('authToken');
  const apiKey = options.optional('apiKey');
  const apiKeySecret = options.optional('apiKeySecret');
  const sender = options.optional('sender');
  const service = options.optional('messagingServiceSid', /^[A-Za-z0-9]{1,64}$/);
  const timeoutMs = options.timeout();
  options.done();
  if (authToken !== undefined && (apiKey !== undefined || apiKeySecret !== undefined)) options.refuse('authToken', 'give authToken, or apiKey and apiKeySecret, not both.');
  if (apiKey !== undefined && apiKeySecret === undefined) options.refuse('apiKeySecret', 'apiKeySecret is missing.');
  if (apiKey === undefined && apiKeySecret !== undefined) options.refuse('apiKey', 'apiKey is missing.');
  if (authToken === undefined && apiKey === undefined) options.refuse('authToken', 'give authToken, or apiKey and apiKeySecret.');
  if (sender !== undefined && service !== undefined) options.refuse('messagingServiceSid', 'give sender or messagingServiceSid, not both.');
  if (sender === undefined && service === undefined) options.refuse('sender', 'give sender or messagingServiceSid.');
  const authorization = `Basic ${Buffer.from(authToken !== undefined ? `${accountSid}:${authToken}` : `${apiKey as string}:${apiKeySecret as string}`, 'utf8').toString('base64')}`;
  const from: Record<string, string> = service !== undefined ? { MessagingServiceSid: service } : { From: sender as string };
  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  return smsConnector(
    'twilio',
    seams,
    (to, { sms: { text } }) => ({ method: 'POST', url, headers: { ...FORM_TYPE, authorization }, body: form({ To: `+${to}`, ...from, Body: text }), timeoutMs }),
    (answer) => {
      if (taken(answer)) return byStatus(answer);
      const code = at(bodyOf(answer), 'code');
      const say = (value: SendOutcome): Result => result(value, answer.status, code);
      if (code === 21610) return say(outcome.skipped('opted_out'));
      if (code === 20429 || code === 21611) return say(outcome.retry('rate_limited', retryAfter(answer)));
      if (typeof code === 'number' && TWILIO_ACCOUNT.has(code)) return say(outcome.failed('not_configured'));
      return byStatus(answer, code);
    },
  );
}
