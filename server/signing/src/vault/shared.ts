// What the three key vault adapters share: how they are given the network, the clock and the environment, and how
// a vault's key becomes a SigningKey.
import type { FetchLike } from '../approval.js';
import { sha256 } from '../bytes.js';
import { lowS, makePublicKey, type KeyAlgorithm, type KeyRole, type SigningKey } from '../keys.js';
import { ecdsaDerToRaw } from '../signature.js';

export interface VaultSeams {
  fetch: FetchLike;
  env: Record<string, string | undefined>;
  /** Milliseconds since 1970. */
  now: () => number;
  readFile: (path: string) => string;
}

/** A vault answered something that can't be used. The message says what, never a credential. */
export class VaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultError';
  }
}

export async function json(response: { status: number; text(): Promise<string> }, what: string): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (response.status < 200 || response.status >= 300) {
    // The vault's own short reason helps (permission denied, not found); the rest of the body is not passed on
    let reason = '';
    try {
      const body = JSON.parse(text) as { error?: { message?: unknown; status?: unknown; code?: unknown }; message?: unknown; __type?: unknown };
      const found = body.error?.status ?? body.error?.code ?? body.__type ?? '';
      reason = typeof found === 'string' ? ` (${found.slice(0, 80)})` : '';
    } catch {
      reason = '';
    }
    throw new VaultError(`${what} answered ${response.status}${reason}`);
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  } catch {
    // falls through
  }
  throw new VaultError(`${what} didn't answer JSON`);
}

export const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
export const fromBase64 = (text: unknown): Uint8Array => new Uint8Array(Buffer.from(typeof text === 'string' ? text : '', 'base64'));

/** A cache for a token or credentials: asks again shortly before `expiresAt` (milliseconds). */
export function cached<T>(load: () => Promise<{ value: T; expiresAt: number }>, now: () => number, marginMs = 120_000): () => Promise<T> {
  let held: { value: T; expiresAt: number } | null = null;
  let pending: Promise<T> | null = null;
  return () => {
    if (held !== null && now() < held.expiresAt - marginMs) return Promise.resolve(held.value);
    pending ??= load()
      .then((loaded) => {
        held = loaded;
        return loaded.value;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}

/**
 * Makes the SigningKey for a vault key. `signRaw` gets what the vault must sign: the signing input for Ed25519,
 * its SHA-256 for P-256, and returns the vault's answer as it came (64 raw bytes, or DER for ECDSA).
 */
export function vaultKey(
  source: string,
  role: KeyRole,
  algorithm: KeyAlgorithm,
  publicBytes: Uint8Array,
  signRaw: (message: Uint8Array) => Promise<{ signature: Uint8Array; der: boolean }>,
): SigningKey {
  return {
    publicKey: makePublicKey(role, algorithm, publicBytes),
    source,
    async sign(input) {
      const answer = await signRaw(algorithm === 'ed25519' ? input : sha256(input));
      if (algorithm === 'ed25519') return answer.signature;
      const raw = answer.der ? ecdsaDerToRaw(answer.signature) : answer.signature;
      if (raw === null || raw.length !== 64) throw new VaultError(`${source} returned a signature that can't be read`);
      return lowS(raw);
    },
  };
}
