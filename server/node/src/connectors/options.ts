// Reading a connector's options: everything that can be wrong is said when the connector is made, by the option's name
// and never with its value.
import { ConfigurationError } from '../errors.js';

/** @internal */
export const refused = (connector: string, param: string, message: string): ConfigurationError => new ConfigurationError({ message: `connectors.${connector}: ${message}`, code: 'invalid_option', param });

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 15_000;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** @internal The options of one connector, taken out by name; `done` refuses what is left. */
export class OptionReader {
  readonly #connector: string;
  readonly #given: Record<string, unknown>;
  readonly #known = new Set<string>();

  constructor(connector: string, given: unknown) {
    if (typeof given !== 'object' || given === null || Array.isArray(given)) throw refused(connector, 'options', 'give its options as an object.');
    this.#connector = connector;
    this.#given = given as Record<string, unknown>;
  }

  refuse(param: string, message: string): never {
    throw refused(this.#connector, param, message);
  }

  /** The option as it was given; undefined when it wasn't, or is null. */
  raw(name: string): unknown {
    this.#known.add(name);
    return this.#given[name] ?? undefined;
  }

  optional(name: string, pattern?: RegExp): string | undefined {
    const value = this.raw(name);
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.trim() === '' || CONTROL.test(value)) this.refuse(name, `${name} must be a text that isn't empty.`);
    if (pattern !== undefined && !pattern.test(value)) this.refuse(name, `${name} doesn't look right.`);
    return value;
  }

  text(name: string, pattern?: RegExp): string {
    return this.optional(name, pattern) ?? this.refuse(name, `${name} is missing.`);
  }

  oneOf<T extends string>(name: string, values: readonly T[]): T {
    const value = this.raw(name) ?? values[0];
    if (!values.includes(value as T)) this.refuse(name, `${name} must be ${values.map((item) => `'${item}'`).join(' or ')}.`);
    return value as T;
  }

  fn<T>(name: string): T | undefined {
    const value = this.raw(name);
    if (value !== undefined && typeof value !== 'function') this.refuse(name, `${name} must be a function.`);
    return value as T | undefined;
  }

  timeout(): number {
    const value = this.raw('timeout') ?? DEFAULT_TIMEOUT_MS;
    if (typeof value !== 'number' || !(value > 0) || value > MAX_TIMEOUT_MS) this.refuse('timeout', `timeout must be more than 0 and at most ${MAX_TIMEOUT_MS} milliseconds.`);
    return value;
  }

  /** The address of an account's own API: https, a host, and nothing else. */
  baseUrl(name: string): string {
    const value = this.text(name);
    const given = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
    let url: URL;
    try {
      url = new URL(given);
    } catch {
      return this.refuse(name, `${name} must be an https address.`);
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.hostname === '' || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      this.refuse(name, `${name} must be an https address with a host and nothing after it.`);
    }
    return url.origin;
  }

  done(): void {
    for (const name of Object.keys(this.#given)) if (!this.#known.has(name)) this.refuse(name, `there is no option ${/^[A-Za-z0-9_]{1,40}$/.test(name) ? name : 'of that name'}. Known: ${[...this.#known].join(', ')}.`);
  }
}
