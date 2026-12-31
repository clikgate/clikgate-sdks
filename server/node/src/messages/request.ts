// Reading a send request, and making the message a send function gets out of it.
import { inspect } from 'node:util';
import { isUnicodeJson } from '../signing/core/request.js';
import { isStyle, type Filler } from './fill.js';
import type { ContentParts } from './content.js';
import { readRich } from './rich.js';
import type { EmailContent, Message, MessageChannel, PushContent, SmsContent, VariableStyle } from './types.js';

/** @internal The channels, in the order they are named to Clikgate. */
export const CHANNELS: readonly MessageChannel[] = ['email', 'sms', 'push'];
/** @internal */
export const isChannel = (value: unknown): value is MessageChannel => typeof value === 'string' && (CHANNELS as readonly string[]).includes(value);

/** @internal A variable of a request. */
export interface RequestVariable {
  name: string;
  source: 'server' | 'clikgate';
  kind: 'text' | 'link';
  fallback: string | null;
  value: string | null;
}

/** @internal */
export interface SendRequest {
  id: string;
  channel: MessageChannel;
  customerId: string;
  livemode: boolean;
  flowId: string | null;
  stepId: string | null;
  purpose: string | null;
  expiresAt: string;
  expiresMs: number;
  style: VariableStyle;
  variables: RequestVariable[];
  content: Record<string, string | null>;
  /** A push's `rich` as it was sent; null without one. */
  rich: unknown;
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
/** It goes into a path, a log and a provider's fields. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PROTOCOL = 1;
/** The content fields of each channel; `true` for one that must be a text. */
const FIELDS: Readonly<Record<MessageChannel, Readonly<Record<string, boolean>>>> = {
  email: { subject: true, from_name: false, html: false, text: false, provider_template_id: false },
  sms: { text: true },
  push: { app_id: false, title: true, body: true, image_url: false, deep_link: false },
};

const record = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** @internal The ID of a request, however unreadable the rest is. */
export function requestId(value: unknown): string | null {
  const id = record(value)?.id;
  return typeof id === 'string' && ID.test(id) ? id : null;
}

function readVariables(value: unknown): RequestVariable[] | null {
  if (!Array.isArray(value)) return null;
  const out: RequestVariable[] = [];
  for (const item of value) {
    const given = record(item);
    if (given === null || typeof given.name !== 'string') return null;
    if ((given.source !== 'server' && given.source !== 'clikgate') || (given.kind !== 'text' && given.kind !== 'link')) return null;
    const fallback = given.fallback ?? null;
    if (fallback !== null && typeof fallback !== 'string') return null;
    const raw = given.value;
    const value = typeof raw === 'string' ? raw : typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : null;
    out.push({ name: given.name, source: given.source, kind: given.kind, fallback, value: given.source === 'clikgate' ? value : null });
  }
  return out;
}

/** @internal Reads a request of this protocol; null when something it needs is missing or unknown. */
export function readRequest(value: unknown): SendRequest | null {
  const given = record(value);
  const id = requestId(value);
  if (given === null || id === null || given.protocol !== PROTOCOL || !isChannel(given.channel) || !isStyle(given.variable_style)) return null;
  // Half of a surrogate pair is no character: what a provider makes of it is anyone's guess
  if (!isUnicodeJson(value)) return null;
  if (typeof given.livemode !== 'boolean' || typeof given.customer_id !== 'string' || given.customer_id === '') return null;
  const expiresMs = typeof given.expires_at === 'string' && TIME.test(given.expires_at) ? Date.parse(given.expires_at) : Number.NaN;
  const variables = readVariables(given.variables);
  const part = record(given[given.channel]);
  if (Number.isNaN(expiresMs) || variables === null || part === null) return null;
  const content: Record<string, string | null> = {};
  for (const [name, needed] of Object.entries(FIELDS[given.channel])) {
    const field = part[name] ?? null;
    if ((field === null && needed) || (field !== null && typeof field !== 'string')) return null;
    content[name] = field;
  }
  return {
    id,
    channel: given.channel,
    customerId: given.customer_id,
    livemode: given.livemode,
    flowId: textOrNull(given.flow_id),
    stepId: textOrNull(given.step_id),
    purpose: textOrNull(given.purpose),
    expiresAt: given.expires_at as string,
    expiresMs,
    style: given.variable_style,
    variables,
    content,
    rich: given.channel === 'push' ? (part.rich ?? null) : null,
  };
}

/** @internal What the text rules look at. */
export function contentParts(request: SendRequest): ContentParts {
  const c = request.content;
  const field = (name: string): string | null => c[name] ?? null;
  if (request.channel === 'email') return { texts: [field('subject'), field('from_name'), field('text')], html: field('html'), deepLink: null };
  if (request.channel === 'sms') return { texts: [field('text')], html: null, deepLink: null };
  return { texts: [field('title'), field('body')], html: null, deepLink: field('deep_link') };
}

/** @internal The channel's content with its variables filled; the filler notes what is missing. */
export function filledContent(request: SendRequest, filler: Filler): EmailContent | SmsContent | PushContent {
  const c = request.content;
  const one = (name: string, format: 'html' | 'text' | 'line'): string | null => (typeof c[name] === 'string' ? filler.fill(c[name] as string, format) : null);
  if (request.channel === 'sms') return { text: one('text', 'text') as string };
  if (request.channel === 'push') {
    return {
      appId: c.app_id ?? null,
      title: one('title', 'line') as string,
      body: one('body', 'text') as string,
      imageUrl: c.image_url ?? null,
      deepLink: c.deep_link ?? null,
      rich: readRich(request.rich, (template) => filler.fill(template, 'line')),
    };
  }
  const subject = one('subject', 'line') as string;
  const fromName = one('from_name', 'line');
  const html = one('html', 'html');
  const text = one('text', 'text');
  const providerTemplateId = c.provider_template_id ?? null;
  const unsubscribe = request.variables.some((item) => item.name === 'unsubscribe_url' && item.kind === 'link') ? filler.value('unsubscribe_url') : '';
  return {
    subject,
    fromName,
    html,
    text,
    providerTemplateId,
    templateData: providerTemplateId === null ? null : filler.all(),
    headers: unsubscribe === '' ? {} : { 'List-Unsubscribe': `<${unsubscribe}>` },
  };
}

/** The object as it is, but printed as `shown`: nothing in it was escaped or judged for a log. */
function printedAs<T extends object>(value: T, shown: string): T {
  Object.defineProperty(value, inspect.custom, { value: () => shown, enumerable: false });
  Object.defineProperty(value, 'toString', { value: () => shown, enumerable: false });
  return value;
}

const CONTENT_NAMES: Readonly<Record<MessageChannel, string>> = { email: 'EmailContent', sms: 'SmsContent', push: 'PushContent' };

/** @internal What the send function gets. Printed, it shows its ID and channel only, and its content nothing. */
export function toMessage(request: SendRequest, contact: unknown, content: EmailContent | SmsContent | PushContent): Message {
  const message = {
    id: request.id,
    channel: request.channel,
    customerId: request.customerId,
    livemode: request.livemode,
    flowId: request.flowId,
    stepId: request.stepId,
    purpose: request.purpose,
    expiresAt: request.expiresAt,
    contact: contact ?? null,
    [request.channel]: printedAs(content, `${CONTENT_NAMES[request.channel]} {}`),
  };
  return printedAs(message, `Message { id: '${request.id}', channel: '${request.channel}' }`) as unknown as Message;
}
