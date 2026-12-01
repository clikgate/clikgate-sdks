// Shared by the tests: the vector files, the vector keys and a few fakes.
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localSigningKey, makeSecretKey, type KeyAlgorithm, type KeyRole, type PublicKey, type SigningKey } from '../src/keys.js';
import type { SigningLogger } from '../src/engine.js';

// Node 18 has WebCrypto but not yet as a global; the browser key module looks for the global
if ((globalThis as { crypto?: unknown }).crypto === undefined) (globalThis as { crypto?: unknown }).crypto = webcrypto;

export const vectorDir = join(process.cwd(), '..', 'conformance', 'vectors', 'signing');
export const vectors = <T = any>(name: string): T => JSON.parse(readFileSync(join(vectorDir, name), 'utf8')) as T; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface VectorKey {
  name: string;
  role: KeyRole;
  algorithm: KeyAlgorithm;
  secret: Uint8Array;
  secretText: string;
  publicKey: PublicKey;
  signingKey: SigningKey;
}

const fromHex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));

export const KEYS: Record<string, VectorKey> = {};
for (const item of vectors('keys.json').keys as Array<{ name: string; role: KeyRole; algorithm: KeyAlgorithm; secret_hex: string; secret_parts: string[] }>) {
  const secret = makeSecretKey(item.role, item.algorithm, fromHex(item.secret_hex));
  const signingKey = localSigningKey(secret);
  KEYS[item.name] = { name: item.name, role: item.role, algorithm: item.algorithm, secret: secret.bytes, secretText: item.secret_parts.join(''), publicKey: signingKey.publicKey, signingKey };
}
export const key = (name: string): VectorKey => {
  const found = KEYS[name];
  if (found === undefined) throw new Error(`no vector key ${name}`);
  return found;
};

/** A logger that keeps what it was told. */
export function memoryLogger(): SigningLogger & { lines: Array<{ level: string; message: string; code: unknown }> } {
  const lines: Array<{ level: string; message: string; code: unknown }> = [];
  const at =
    (level: string) =>
    (message: string, fields?: Record<string, unknown>): void => {
      lines.push({ level, message, code: fields?.code });
    };
  return { lines, info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') };
}

export const NOW = 1796083260;
export const ORG = 'org_01JE0000000000000000000000';
