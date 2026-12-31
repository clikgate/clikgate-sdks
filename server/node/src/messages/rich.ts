// A rich push from your own server: the rich part of a push send request, and what the push carries for the app's
// rich push add-on (SPEC section 42).
import { inspect } from 'node:util';
import type { Message, RichPush, RichPushData } from './types.js';

const DESIGN = /^iam_[0-9A-Za-z]{26}$/;
const GROUP = /^pug_[0-9A-Za-z]{26}$/;
const TEMPLATE = /^[a-z][a-z_]{0,39}$/;
const VARIANT = /^[a-e]$/;
const DIGITS = /^[0-9]{1,15}$/;
/** The values that are whole numbers, with their ranges, and those that are texts. */
const NUMBERS: Readonly<Record<string, readonly [number, number]>> = { ends_at: [0, 253_402_300_799], progress: [0, 100] };
const TEXTS: readonly string[] = ['reward_amount', 'campaign_name', 'first_name_of_referrer', 'partner_display_name'];
/** @internal */
export const MAX_VALUES_BYTES = 512;

const record = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const whole = (value: unknown, low: number, high: number): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= low && value <= high ? value : null);
const shaped = (value: unknown, shape: RegExp): string | null => (typeof value === 'string' && shape.test(value) ? value : null);
const own = (map: Readonly<Record<string, unknown>>, name: string): boolean => Object.prototype.hasOwnProperty.call(map, name);

/**
 * @internal The rich part of a push, its values filled (`fill` fills one template, format line); null when there is
 * none or one field can't be read: the plain push is sent then, as by an SDK that doesn't know it.
 */
export function readRich(value: unknown, fill: (template: string) => string): RichPush | null {
  const given = record(value);
  if (given === null) return null;
  const designId = shaped(given.design_id, DESIGN);
  const group = shaped(given.group, GROUP);
  const template = shaped(given.template, TEMPLATE);
  const version = whole(given.version, 1, Number.MAX_SAFE_INTEGER);
  const { android_data: androidData, variant, expires_at: expiresAt, fixed_values: fixed, values: items } = given;
  if (designId === null || group === null || template === null || version === null || typeof androidData !== 'boolean') return null;
  if (!(variant === null || variant === undefined || (typeof variant === 'string' && VARIANT.test(variant)))) return null;
  if (expiresAt !== null && expiresAt !== undefined && whole(expiresAt, 0, 253_402_300_799) === null) return null;
  if (!(fixed === null || fixed === undefined || record(fixed) !== null) || !(items === null || items === undefined || Array.isArray(items))) return null;
  const values: Record<string, number | string> = {};
  const fixedValues = record(fixed) ?? {};
  for (const [name, [low, high]] of Object.entries(NUMBERS)) {
    const number = own(fixedValues, name) ? whole(fixedValues[name], low, high) : null;
    if (number !== null) values[name] = number;
  }
  for (const item of (items as unknown[] | null | undefined) ?? []) {
    const one = record(item);
    if (one === null) continue;
    const { name, kind, template: text } = one;
    if (typeof name !== 'string' || name === '' || (kind !== 'number' && kind !== 'text') || typeof text !== 'string') continue;
    if (text === '' || [...text].length > 200) continue;
    const filled = fill(text);
    if (own(NUMBERS, name)) {
      const [low, high] = NUMBERS[name] as readonly [number, number];
      if (DIGITS.test(filled) && Number(filled) >= low && Number(filled) <= high) values[name] = Number(filled);
    } else if (TEXTS.includes(name) && filled !== '') {
      values[name] = filled;
    }
  }
  const sorted: Record<string, number | string> = {};
  if (Buffer.byteLength(valuesJson(values), 'utf8') <= MAX_VALUES_BYTES) for (const name of Object.keys(values).sort()) sorted[name] = values[name] as number | string;
  const rich: RichPush = {
    designId,
    version,
    variant: typeof variant === 'string' ? variant : null,
    group,
    template,
    androidData,
    values: sorted,
    expiresAt: typeof expiresAt === 'number' ? expiresAt : null,
  };
  Object.defineProperty(rich, inspect.custom, { value: () => 'RichPush {}', enumerable: false });
  Object.defineProperty(rich, 'toString', { value: () => 'RichPush {}', enumerable: false });
  return rich;
}

const quoted = (text: string): string => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** @internal `cg_x`: the names in order, no spaces, a text with only `\` and `"` escaped. */
export function valuesJson(values: Readonly<Record<string, number | string>>): string {
  const names = Object.keys(values).sort();
  return `{${names.map((name) => `${quoted(name)}:${typeof values[name] === 'string' ? quoted(values[name] as string) : String(values[name])}`).join(',')}}`;
}

/**
 * What a push of your own sender carries for the app's rich push add-on; null when the message isn't a rich push.
 * The connectors `fcm` and `apns` use it themselves.
 *
 * ```ts
 * const rich = richPushData(message);
 * if (rich) Object.assign(data, rich.data);
 * ```
 */
export function richPushData(message: Message): RichPushData | null {
  if (message?.channel !== 'push' || !message.push?.rich) return null;
  const { push } = message;
  const rich = push.rich as RichPush;
  const hasValues = Object.keys(rich.values).length > 0;
  const cg: Record<string, unknown> = {
    t: 'rp',
    d: message.id,
    m: rich.designId,
    v: rich.version,
    ...(rich.variant ? { a: rich.variant } : {}),
    g: rich.group,
    ...(push.deepLink ? { l: push.deepLink } : {}),
    ...(hasValues ? { x: { ...rich.values } } : {}),
    ...(rich.expiresAt ? { e: rich.expiresAt } : {}),
  };
  const data: Record<string, string> = {};
  for (const [key, value] of Object.entries(cg)) data[`cg_${key}`] = key === 'x' ? valuesJson(rich.values) : String(value);
  data.cg_ft = push.title;
  data.cg_fb = push.body;
  return {
    data,
    dataOnly: rich.androidData,
    apns: { aps: { 'mutable-content': 1, category: `cg_rp_${rich.template}`, 'thread-id': rich.group }, cg },
    collapseId: rich.group,
    expiresAt: rich.expiresAt,
  };
}
