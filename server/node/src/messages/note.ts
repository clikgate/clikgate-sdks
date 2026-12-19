// What a connector adds to its outcome for this server's own log: "twilio: 400 21610". Kept out of sight of `JSON.stringify`
// and `inspect`, and found also when the connectors were loaded as the other module format.
const NOTE = Symbol.for('clikgate.messages.note');
const ALLOWED = /^[a-z_]{1,20}: [A-Za-z0-9_. -]{1,100}$/;

/** @internal */
export function withNote<T extends object>(outcome: T, note: string): T {
  if (ALLOWED.test(note)) Object.defineProperty(outcome, NOTE, { value: note, enumerable: false });
  return outcome;
}

/** @internal */
export function noteOf(value: unknown): string | null {
  const note: unknown = typeof value === 'object' && value !== null ? (value as Record<symbol, unknown>)[NOTE] : undefined;
  return typeof note === 'string' && ALLOWED.test(note) ? note : null;
}
