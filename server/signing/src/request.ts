// Signing requests and answers (SPEC.md, "Signing requests"), and the two checks the signing route makes before it
// reads one: the request key's signature and, optionally, where the request came from.
import { constantTimeEqual, hexEncode, hmacSha256, utf8 } from './bytes.js';
import { MAX_CANONICAL_BYTES } from './canonical.js';
import { MAX_TIME, type Mode } from './document.js';
import { reasons, type Reason } from './reasons.js';
import type { Signature } from './signature.js';

export const PROTOCOL = 1;
/** The largest request body, in bytes. */
export const MAX_REQUEST_BYTES = 4_194_304;
export const MAX_DOCUMENTS = 10;
const MAX_TOKEN_LENGTH = 4096;

export type RequestPurpose = 'publish' | 'preview' | 'setup_check';

/** Who Clikgate says published or approved the message. A claim, never proof. */
export interface Person {
  type: 'user' | 'api_key';
  id?: string;
  /** For `user`. */
  email?: string;
  /** For `user`: the role in the Clikgate organisation. */
  role?: string;
  /** For `api_key`: the visible start of the key. */
  api_key_prefix?: string;
}

export interface SigningRequest {
  protocol: 1;
  id: string;
  purpose: RequestPurpose;
  organization_id: string;
  mode: Mode;
  /** Unix seconds. */
  created_at: number;
  /** Unix seconds. After this the request is not signed. */
  expires_at: number;
  publisher: Person;
  approver: Person | null;
  /** The canonical text of each document: 1 to 10. */
  documents: string[];
  /** For people to read (the message's name); never used to decide. */
  info: Record<string, unknown>;
  /** Approval tokens handed in by the organisation's approval page. */
  approvals: string[];
  /** What the signer returned with an earlier `held` answer to this request. */
  signer_state: string | null;
}

/** What signed: versions, the mode and which settings. Nothing secret. */
export interface SignerInfo {
  core: string;
  sdk: string;
  mode: 'rules' | 'approval' | 'automatic';
  /** `built-in`, or `sha256:<hex>` of the settings. */
  rules: string;
}

export interface SignedResponse {
  protocol: 1;
  id: string;
  status: 'signed';
  /** `signatures[i]` are the signatures of `documents[i]`, one per signing key. */
  signatures: Signature[][];
  signer: SignerInfo;
}

export interface RefusedResponse {
  protocol: 1;
  id: string;
  status: 'refused';
  reasons: Reason[];
  signer: SignerInfo;
}

export interface HeldResponse {
  protocol: 1;
  id: string;
  status: 'held';
  hold: { code: 'waiting_for_approval'; message: string; retry_after: number };
  /** Opaque. Clikgate sends it back unchanged when it offers this request again. */
  signer_state: string;
  signer: SignerInfo;
}

export type SigningResponse = SignedResponse | RefusedResponse | HeldResponse;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ROLE = /^[a-z][a-z0-9_]{0,39}$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_TIME;

function readPerson(value: unknown): Person | null {
  if (!isObject(value)) return null;
  const person: Person = { type: value.type === 'api_key' ? 'api_key' : 'user' };
  if (value.type !== 'user' && value.type !== 'api_key') return null;
  if (value.id !== undefined) {
    if (typeof value.id !== 'string' || !ID.test(value.id)) return null;
    person.id = value.id;
  }
  if (person.type === 'user') {
    if (typeof value.email !== 'string' || value.email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(value.email)) return null;
    if (typeof value.role !== 'string' || !ROLE.test(value.role)) return null;
    person.email = value.email;
    person.role = value.role;
  } else {
    if (typeof value.api_key_prefix !== 'string' || !/^[A-Za-z0-9_]{1,40}$/.test(value.api_key_prefix)) return null;
    person.api_key_prefix = value.api_key_prefix;
  }
  return person;
}

export type RequestRead = { ok: true; request: SigningRequest } | { ok: false; id: string; reason: Reason };

/** Reads a signing request from parsed JSON. Anything missing or of the wrong type is `invalid_request`. */
export function readRequest(value: unknown): RequestRead {
  const id = isObject(value) && typeof value.id === 'string' && ID.test(value.id) ? value.id : '';
  const invalid: RequestRead = { ok: false, id, reason: reasons.invalidRequest() };
  if (!isObject(value) || id === '') return invalid;
  if (value.protocol !== PROTOCOL) {
    return typeof value.protocol === 'number' && Number.isInteger(value.protocol) && value.protocol > PROTOCOL ? { ok: false, id, reason: reasons.unsupportedProtocol() } : invalid;
  }
  if (value.purpose !== 'publish' && value.purpose !== 'preview' && value.purpose !== 'setup_check') return invalid;
  if (typeof value.organization_id !== 'string' || !ID.test(value.organization_id)) return invalid;
  if (value.mode !== 'live' && value.mode !== 'test') return invalid;
  if (!isTime(value.created_at) || !isTime(value.expires_at) || value.created_at > value.expires_at) return invalid;
  const publisher = readPerson(value.publisher);
  if (publisher === null) return invalid;
  const approver = value.approver === null || value.approver === undefined ? null : readPerson(value.approver);
  if (value.approver !== null && value.approver !== undefined && approver === null) return invalid;
  const documents = value.documents;
  if (!Array.isArray(documents) || documents.length < 1 || documents.length > MAX_DOCUMENTS) return invalid;
  for (const text of documents) {
    // A longer text is refused later, as a document that isn't canonical; here only the type matters
    if (typeof text !== 'string' || text.length > MAX_CANONICAL_BYTES) return invalid;
  }
  if (value.info !== undefined && !isObject(value.info)) return invalid;
  const approvals = value.approvals ?? [];
  if (!Array.isArray(approvals) || approvals.length > 5 || approvals.some((token) => typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH)) return invalid;
  const state = value.signer_state ?? null;
  if (state !== null && (typeof state !== 'string' || state.length > MAX_TOKEN_LENGTH)) return invalid;
  return {
    ok: true,
    request: {
      protocol: PROTOCOL,
      id,
      purpose: value.purpose,
      organization_id: value.organization_id,
      mode: value.mode,
      created_at: value.created_at,
      expires_at: value.expires_at,
      publisher,
      approver,
      documents: documents as string[],
      info: value.info ?? {},
      approvals: approvals as string[],
      signer_state: state,
    },
  };
}

// THE ROUTE'S OWN CHECKS

export type RouteSignatureProblem = 'missing_signature' | 'malformed_signature' | 'timestamp_outside_tolerance' | 'no_matching_signature';

/** The `Clikgate-Signature` value for a body: `t=<unix seconds>,v1=<hex HMAC-SHA256(request key, "<t>." + body)>`. */
export function requestSignature(body: Uint8Array, requestKey: string, timestamp: number): string {
  const mac = hmacSha256(utf8(requestKey), Buffer.concat([utf8(`${timestamp}.`), body]));
  return `t=${timestamp},v1=${hexEncode(mac)}`;
}

/**
 * Checks the `Clikgate-Signature` header of a request to the signing route: the same scheme as Clikgate's webhooks.
 * The key is the UTF-8 bytes of the whole request key. Returns null when the signature is good, else why not.
 */
export function checkRequestSignature(body: Uint8Array, header: string | undefined | null, requestKey: string, nowSeconds: number, tolerance = 300): RouteSignatureProblem | null {
  if (header === undefined || header === null || header.trim() === '') return 'missing_signature';
  let timestamp: string | null = null;
  const candidates: string[] = [];
  for (const part of header.split(',')) {
    const trimmed = part.trim();
    const equals = trimmed.indexOf('=');
    if (equals < 0) continue;
    const name = trimmed.slice(0, equals);
    const value = trimmed.slice(equals + 1);
    if (name === 't') timestamp = value;
    else if (name === 'v1') candidates.push(value);
  }
  if (timestamp === null || !/^[0-9]{1,12}$/.test(timestamp) || candidates.length === 0) return 'malformed_signature';
  if (tolerance > 0 && Math.abs(nowSeconds - Number(timestamp)) > tolerance) return 'timestamp_outside_tolerance';
  const expected = utf8(hexEncode(hmacSha256(utf8(requestKey), Buffer.concat([utf8(`${timestamp}.`), body]))));
  let match = false;
  for (const candidate of candidates) {
    if (constantTimeEqual(expected, utf8(candidate))) match = true;
  }
  return match ? null : 'no_matching_signature';
}

/** An IP address as bytes: 4 for IPv4, 16 for IPv6. An IPv6 address that wraps an IPv4 one comes back as IPv4. */
export function readIpAddress(text: string): Uint8Array | null {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4 !== null) {
    const bytes = v4.slice(1).map(Number);
    if (bytes.some((byte, index) => byte > 255 || (v4[index + 1] as string).length > 1 && (v4[index + 1] as string).startsWith('0'))) return null;
    return Uint8Array.from(bytes);
  }
  let address = text;
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  if (!/^[0-9A-Fa-f:.]{2,45}$/.test(address)) return null;
  let tail: number[] = [];
  const lastColon = address.lastIndexOf(':');
  if (address.includes('.')) {
    // Dots belong to an IPv4 address written after the last colon; without a colon this is no address at all
    if (lastColon < 0) return null;
    const embedded = readIpAddress(address.slice(lastColon + 1));
    if (embedded === null || embedded.length !== 4) return null;
    tail = [((embedded[0] as number) << 8) | (embedded[1] as number), ((embedded[2] as number) << 8) | (embedded[3] as number)];
    // What stands before the IPv4 part: "64:ff9b::" stays as it is, "::ffff:" loses its last colon
    address = address.slice(0, lastColon + 1);
    if (!address.endsWith('::')) address = address.slice(0, -1);
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9A-Fa-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = groups(halves[0] as string);
  const rest = halves.length === 2 ? groups(halves[1] as string) : [];
  if (head === null || rest === null) return null;
  const total = head.length + rest.length + tail.length;
  if (halves.length === 2 ? total > 7 : total !== 8) return null;
  const all = [...head, ...new Array<number>(8 - total).fill(0), ...rest, ...tail];
  const bytes = new Uint8Array(16);
  all.forEach((group, index) => {
    bytes[index * 2] = group >> 8;
    bytes[index * 2 + 1] = group & 255;
  });
  // ::ffff:a.b.c.d is the IPv4 address a.b.c.d
  if (bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 255 && bytes[11] === 255) return bytes.slice(12);
  return bytes;
}

export interface AddressRange {
  address: Uint8Array;
  bits: number;
}

/** `203.0.113.0/24`, `2001:db8::/32`, or a single address. Null when it isn't one. */
export function readAddressRange(text: string): AddressRange | null {
  const slash = text.indexOf('/');
  const address = readIpAddress(slash < 0 ? text : text.slice(0, slash));
  if (address === null) return null;
  const size = address.length * 8;
  const bits = slash < 0 ? size : /^[0-9]{1,3}$/.test(text.slice(slash + 1)) ? Number(text.slice(slash + 1)) : -1;
  if (bits < 0 || bits > size) return null;
  return { address, bits };
}

export function addressInRange(address: Uint8Array, range: AddressRange): boolean {
  if (address.length !== range.address.length) return false;
  for (let bit = 0; bit < range.bits; bit += 8) {
    const width = Math.min(8, range.bits - bit);
    const mask = (0xff << (8 - width)) & 0xff;
    if (((address[bit >> 3] as number) & mask) !== ((range.address[bit >> 3] as number) & mask)) return false;
  }
  return true;
}

/**
 * The address a request came from. With `trustedProxies` 0 it is the connection's own address. With `n` proxies of
 * your own in front, it is the `n`-th entry from the right of `X-Forwarded-For`; if there aren't that many entries
 * there is no address, and the request is refused.
 */
export function clientAddress(remoteAddress: string | undefined, forwardedFor: string | undefined, trustedProxies: number): string | null {
  if (trustedProxies <= 0) return remoteAddress ?? null;
  const entries = (forwardedFor ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return entries[entries.length - trustedProxies] ?? null;
}

/** True when the address is inside one of the ranges. An address that can't be read is never allowed. */
export function addressAllowed(address: string | null, ranges: readonly AddressRange[]): boolean {
  if (address === null) return false;
  const bytes = readIpAddress(address);
  return bytes !== null && ranges.some((range) => addressInRange(bytes, range));
}
