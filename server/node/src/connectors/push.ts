// Push through Firebase Cloud Messaging and the Apple Push Notification service.
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { outcome, type SendOutcome } from '../messages/outcomes.js';
import { richPushData } from '../messages/rich.js';
import type { PushMessage, RichPushData } from '../messages/types.js';
import { at, bodyOf, byStatus, call, result, retryAfter, told, type Result } from './answers.js';
import { deviceTokens } from './contact.js';
import type { Seams } from './email.js';
import { NoAnswer, type Answer, type Ask } from './http.js';
import { uuidOf } from './ids.js';
import { OptionReader } from './options.js';

/** A send function for `onSend('push', …)`. `onContact` gives one device token or a list of up to 20. */
export type PushSender = (message: PushMessage) => Promise<SendOutcome>;

/** A device token that is gone for good: the app was removed from that device. */
export interface InvalidToken {
  token: string;
  customerId: string;
  appId: string | null;
}

export interface PushOptions {
  /** Called when the provider says that a token is gone for good: delete it. */
  onInvalidToken?: (gone: InvalidToken) => unknown;
  /** The longest one call may take, in milliseconds: 10 000, at most 15 000. */
  timeout?: number;
}

const LAST_START_MS = 30_000;

const encode = (value: object | Buffer): string => (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value), 'utf8')).toString('base64url');

/** A JWT: RS256 for Google, ES256 (the raw form of the signature) for Apple. */
function jwt(header: object, claims: object, key: KeyObject): string {
  const input = `${encode(header)}.${encode(claims)}`;
  return `${input}.${encode(sign('sha256', Buffer.from(input, 'ascii'), { key, dsaEncoding: 'ieee-p1363' }))}`;
}

function privateKey(pem: unknown, type: 'rsa' | 'ec'): KeyObject | null {
  if (typeof pem !== 'string') return null;
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === type && (type === 'rsa' || key.asymmetricKeyDetails?.namedCurve === 'prime256v1') ? key : null;
  } catch {
    return null;
  }
}

/** What one device's call came to; `gone`: its token is dead. */
interface Sent extends Result {
  gone?: boolean;
  /** Nothing can be sent to the devices after this one either. */
  last?: boolean;
}

/** One outcome for all the devices of a person: a device that has the message never gets it again. */
function together(results: Sent[]): Result {
  const first = (test: (item: SendOutcome) => boolean): Sent | undefined => results.find((item) => item.gone !== true && test(item.outcome));
  return (
    first((item) => item.status === 'accepted') ??
    first((item) => item.status === 'failed' && item.code === 'internal') ??
    first((item) => item.status === 'retry') ??
    first(() => true) ??
    (results.at(-1) as Sent)
  );
}

function pushConnector(connector: string, token: RegExp, onInvalidToken: PushOptions['onInvalidToken'], now: () => number, send: (device: string, message: PushMessage) => Promise<Sent>): PushSender {
  return async (message) => {
    const devices = deviceTokens(message.contact, token);
    if (devices === null) return told(connector, result(outcome.failed('not_configured'), 'contact_missing'));
    if (devices.length === 0) return told(connector, result(outcome.skipped('no_contact'), 'contact_unusable'));
    const from = now();
    const results: Sent[] = [];
    for (const device of devices) {
      if (results.length > 0 && now() - from >= LAST_START_MS) break;
      const sent = await send(device, message);
      results.push(sent);
      if (sent.last === true) break;
      if (sent.gone === true && onInvalidToken !== undefined) {
        try {
          await onInvalidToken({ token: device, customerId: message.customerId, appId: message.push.appId });
        } catch {
          // The application's own: it changes nothing about the message
        }
      }
    }
    return told(connector, together(results));
  };
}

const GONE = (status: number, code: unknown): Sent => ({ ...result(outcome.skipped('no_contact'), status, code), gone: true });
const secondsOf = (time: string): number => Math.floor(Date.parse(time) / 1000);
/** When a rich push is too late: the earlier of the message's end and the design's. */
const richEnd = (expires: number, rich: RichPushData): number => (rich.expiresAt ? Math.min(expires, rich.expiresAt) : expires);

/** The fields of Google's service account file that are used. */
export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface FcmOptions extends PushOptions {
  /** The service account's JSON file from the Google Cloud console: its text, or parsed. */
  serviceAccount: string | ServiceAccount;
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TOKEN_MARGIN_MS = 300_000;

/** @internal */
export function makeFcm(given: FcmOptions, seams: Seams): PushSender {
  const options = new OptionReader('fcm', given);
  let account = options.raw('serviceAccount');
  const onInvalidToken = options.fn<NonNullable<PushOptions['onInvalidToken']>>('onInvalidToken');
  const timeoutMs = options.timeout();
  options.done();
  const refuse = (): never => options.refuse('serviceAccount', "serviceAccount must be the JSON file of a service account, with its project_id, client_email and private_key.");
  if (typeof account === 'string') {
    try {
      account = JSON.parse(account) as unknown;
    } catch {
      refuse();
    }
  }
  const project = at(account, 'project_id');
  const email = at(account, 'client_email');
  const key = privateKey(at(account, 'private_key'), 'rsa') ?? refuse();
  if (typeof project !== 'string' || !/^[A-Za-z0-9.:-]{1,100}$/.test(project) || typeof email !== 'string' || email === '') return refuse();
  const url = `https://fcm.googleapis.com/v1/projects/${project}/messages:send`;

  let access: { token: string; until: number } | null = null;
  /** The access token, or why there is none. */
  const signIn = async (): Promise<string | Result> => {
    if (access !== null && seams.now() < access.until) return access.token;
    access = null;
    const iat = Math.floor(seams.now() / 1000);
    const assertion = jwt({ alg: 'RS256', typ: 'JWT' }, { iss: email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: TOKEN_URL, iat, exp: iat + 3600 }, key);
    const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString();
    let answer: Answer;
    try {
      answer = await seams.exchange({ method: 'POST', url: TOKEN_URL, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, timeoutMs });
    } catch (error) {
      // Nothing was sent: this call only asks for a token
      return result(outcome.retry('provider_unavailable'), `token ${error instanceof NoAnswer ? error.kind : 'lost'}`);
    }
    const said = bodyOf(answer);
    const { status } = answer;
    if (status === 429) return result(outcome.retry('rate_limited', retryAfter(answer)), `token ${status}`);
    if (status >= 300 && status < 500 && status !== 408) return result(outcome.failed('not_configured'), `token ${status}`, at(said, 'error'));
    if (status !== 200) return result(outcome.retry('provider_unavailable'), `token ${status}`);
    const token = at(said, 'access_token');
    const seconds = at(said, 'expires_in');
    if (typeof token !== 'string' || !/^[!-~]+$/.test(token)) return result(outcome.retry('provider_unavailable'), 'token unreadable');
    access = { token, until: seams.now() + (typeof seconds === 'number' ? seconds * 1000 : 0) - TOKEN_MARGIN_MS };
    return token;
  };

  const ask = (device: string, message: PushMessage, bearer: string): Ask => {
    const rich = richPushData(message);
    if (rich !== null) return richAsk(device, message, rich, bearer);
    const { title, body, imageUrl: image, deepLink } = message.push;
    const expires = secondsOf(message.expiresAt);
    const ttl = Math.min(2_419_200, Math.max(0, Math.floor(expires - seams.now() / 1000)));
    return {
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify({
        message: {
          token: device,
          notification: { title, body, ...(image ? { image } : {}) },
          data: { clikgate_message_id: message.id, ...(deepLink ? { deep_link: deepLink } : {}) },
          android: { priority: 'high', ttl: `${ttl}s`, notification: { tag: message.id } },
          apns: {
            headers: { 'apns-priority': '10', 'apns-expiration': String(expires), 'apns-collapse-id': message.id },
            payload: { aps: { sound: 'default', ...(image ? { 'mutable-content': 1 } : {}) } },
            ...(image ? { fcm_options: { image } } : {}),
          },
        },
      }),
      timeoutMs,
    };
  };

  // A rich push (SPEC 42.3): a data message on Android when every Android device can draw it, else the plain alert
  // there; on an iPhone always the alert with the add-on's keys
  const richAsk = (device: string, message: PushMessage, rich: RichPushData, bearer: string): Ask => {
    const { title, body, imageUrl: image, deepLink } = message.push;
    const expires = richEnd(secondsOf(message.expiresAt), rich);
    const ttl = `${Math.min(2_419_200, Math.max(0, Math.floor(expires - seams.now() / 1000)))}s`;
    const data = { clikgate_message_id: message.id, ...(deepLink ? { deep_link: deepLink } : {}) };
    const apns = {
      headers: { 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(expires), 'apns-collapse-id': rich.collapseId },
      payload: { aps: { ...(rich.dataOnly ? { alert: { title, body } } : {}), sound: 'default', ...rich.apns.aps }, cg: rich.apns.cg },
    };
    const sent = rich.dataOnly
      ? { token: device, data: { ...data, ...rich.data }, android: { priority: 'high', ttl }, apns }
      : { token: device, notification: { title, body, ...(image ? { image } : {}) }, data, android: { priority: 'high', ttl, notification: { tag: message.id } }, apns };
    return { method: 'POST', url, headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` }, body: JSON.stringify({ message: sent }), timeoutMs };
  };

  const read = (answer: Answer, used: string): Sent => {
    const { status } = answer;
    if (status >= 200 && status < 300) return byStatus(answer);
    const error = at(bodyOf(answer), 'error');
    const details = at(error, 'details');
    const code = (Array.isArray(details) ? details.map((item: unknown) => at(item, 'errorCode')).find((item) => typeof item === 'string') : undefined) ?? at(error, 'status');
    if (status === 401 && access?.token === used) access = null;
    if (code === 'UNREGISTERED') return GONE(status, code);
    if (status === 429 || code === 'QUOTA_EXCEEDED') return result(outcome.retry('rate_limited', retryAfter(answer) ?? 60), status, code);
    if (status === 503 || code === 'UNAVAILABLE') return result(outcome.retry('provider_unavailable', retryAfter(answer)), status, code);
    return byStatus(answer, code);
  };

  return pushConnector('fcm', /^[!-~]{1,4096}$/, onInvalidToken, seams.now, async (device, message) => {
    // Before every device: a refused token was dropped, perhaps by another message
    const bearer = await signIn();
    if (typeof bearer !== 'string') return { ...bearer, last: true };
    return call(seams.exchange, ask(device, message, bearer), (answer) => read(answer, bearer));
  });
}

export interface ApnsOptions extends PushOptions {
  /** The key's ID, 10 characters. */
  keyId: string;
  /** Your Apple developer team's ID. */
  teamId: string;
  /** The text of the key file, `AuthKey_….p8`. */
  p8: string;
  /** Your app's bundle ID. */
  topic: string;
  /** `sandbox` for apps run from Xcode. Default: `production`. */
  environment?: 'production' | 'sandbox';
}

const APPLE_TOKEN_MS = 50 * 60_000;
const APPLE_SETUP = new Set(['DeviceTokenNotForTopic', 'BadTopic', 'MissingTopic', 'TopicDisallowed']);

/** @internal `seams.exchange` speaks HTTP/2. */
export function makeApns(given: ApnsOptions, seams: Seams): PushSender {
  const options = new OptionReader('apns', given);
  const keyId = options.text('keyId', /^[A-Za-z0-9]{1,20}$/);
  const teamId = options.text('teamId', /^[A-Za-z0-9]{1,20}$/);
  const p8 = options.raw('p8');
  const topic = options.text('topic', /^[A-Za-z0-9.-]{1,255}$/);
  const host = options.oneOf('environment', ['production', 'sandbox']) === 'sandbox' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
  const onInvalidToken = options.fn<NonNullable<PushOptions['onInvalidToken']>>('onInvalidToken');
  const timeoutMs = options.timeout();
  options.done();
  const key = privateKey(p8, 'ec') ?? options.refuse('p8', 'p8 must be the text of the key file from Apple (AuthKey_….p8).');

  let kept: { token: string; madeAt: number } | null = null;
  const bearer = (): string => {
    if (kept === null || seams.now() - kept.madeAt >= APPLE_TOKEN_MS) kept = { token: jwt({ alg: 'ES256', kid: keyId }, { iss: teamId, iat: Math.floor(seams.now() / 1000) }, key), madeAt: seams.now() };
    return kept.token;
  };

  const read = (answer: Answer): Sent => {
    const { status } = answer;
    if (status === 200) return byStatus(answer);
    const reason = at(bodyOf(answer), 'reason');
    if (status === 410) return GONE(status, reason);
    if (status === 429) return result(outcome.retry('rate_limited', reason === 'TooManyProviderTokenUpdates' ? 1200 : retryAfter(answer)), status, reason);
    if (status >= 500) return result(outcome.retry('provider_unavailable', 900), status, reason);
    if (typeof reason === 'string' && APPLE_SETUP.has(reason)) return result(outcome.failed('not_configured'), status, reason);
    return byStatus(answer, reason);
  };

  const send = async (device: string, message: PushMessage): Promise<Sent> => {
    const { title, body, deepLink } = message.push;
    const rich = richPushData(message);
    // A rich push (SPEC 42.4): the add-on's keys, the group as the collapse ID, no image
    const imageUrl = rich === null ? message.push.imageUrl : null;
    const expires = rich === null ? secondsOf(message.expiresAt) : richEnd(secondsOf(message.expiresAt), rich);
    const ask = (): Ask => ({
      method: 'POST',
      url: `https://${host}/3/device/${device}`,
      headers: {
        authorization: `bearer ${bearer()}`,
        'apns-push-type': 'alert',
        'apns-topic': topic,
        'apns-priority': '10',
        'apns-expiration': String(expires),
        'apns-collapse-id': rich === null ? message.id : rich.collapseId,
        'apns-id': uuidOf(`${message.id}\n${device}`),
      },
      body: JSON.stringify({
        aps: { alert: { title, body }, sound: 'default', ...(imageUrl ? { 'mutable-content': 1 } : {}), ...(rich === null ? {} : rich.apns.aps) },
        ...(rich === null ? {} : { cg: rich.apns.cg }),
        clikgate_message_id: message.id,
        ...(deepLink ? { deep_link: deepLink } : {}),
        ...(imageUrl ? { image_url: imageUrl } : {}),
      }),
      timeoutMs,
    });
    const used = bearer();
    const sent = await call(seams.exchange, ask(), read);
    if (!sent.note.endsWith(' ExpiredProviderToken')) return sent;
    // Apple didn't look at the message, only at the token's age: the one answer after which the same call is made again
    if (kept?.token === used) kept = null;
    return call(seams.exchange, ask(), read);
  };
  return pushConnector('apns', /^(?:[0-9A-Fa-f]{2}){1,100}$/, onInvalidToken, seams.now, send);
}
