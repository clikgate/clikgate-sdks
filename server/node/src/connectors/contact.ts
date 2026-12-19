// Who gets the message. A contact that can't be used is never put right by guessing, and never shown.

const LOCAL = /^[!#-'*+\-./0-9=?A-Z^-~]{1,64}$/;
const DOMAIN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** @internal One email address, plain: nothing in it can end a header or an SMTP command. Null when it isn't one. */
export function emailAddress(value: string): string | null {
  const address = value.trim();
  const at = address.indexOf('@');
  return at > 0 && address.length <= 254 && LOCAL.test(address.slice(0, at)) && DOMAIN.test(address.slice(at + 1)) ? address : null;
}

/** @internal The digits of a number with its country code. Null when it isn't one. */
export function phoneDigits(value: string): string | null {
  const bare = value.replace(/[ \-.()]/g, '');
  const digits = bare.startsWith('+') ? bare.slice(1) : bare.startsWith('00') ? bare.slice(2) : bare;
  return /^[1-9][0-9]{7,14}$/.test(digits) ? digits : null;
}

const MAX_TOKENS = 20;

/** @internal The device tokens: the usable ones, each once. Null when the contact isn't a token or a list of up to 20. */
export function deviceTokens(value: unknown, pattern: RegExp): string[] | null {
  const given: unknown[] | null = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
  if (given === null || given.length > MAX_TOKENS) return null;
  return [...new Set(given.filter((item): item is string => typeof item === 'string' && pattern.test(item)))];
}
