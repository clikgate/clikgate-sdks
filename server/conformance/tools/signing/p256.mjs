// Deterministic ECDSA on P-256 (RFC 6979) for the vector builder only: the reference core signs with the platform's
// own ECDSA, whose signatures differ every time, and vectors must come out the same on every run. Not constant-time;
// never used with a real key.
import { createHash, createHmac } from 'node:crypto';

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

const mod = (a, m) => ((a % m) + m) % m;
function inverse(a, m) {
  let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return mod(s0, m);
}
function add(p, q) {
  if (p === null) return q;
  if (q === null) return p;
  const [x1, y1] = p;
  const [x2, y2] = q;
  if (x1 === x2 && mod(y1 + y2, P) === 0n) return null;
  const slope = x1 === x2 ? mod((3n * x1 * x1 - 3n) * inverse(2n * y1, P), P) : mod((y2 - y1) * inverse(x2 - x1, P), P);
  const x3 = mod(slope * slope - x1 - x2, P);
  return [x3, mod(slope * (x1 - x3) - y1, P)];
}
function multiply(k, point) {
  let result = null;
  let addend = point;
  for (let bits = k; bits > 0n; bits >>= 1n) {
    if (bits & 1n) result = add(result, addend);
    addend = add(addend, addend);
  }
  return result;
}
const toBytes = (value) => Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
const fromBytes = (bytes) => BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
const hmac = (key, ...parts) => {
  const mac = createHmac('sha256', key);
  for (const part of parts) mac.update(part);
  return mac.digest();
};

/** The public key (X ‖ Y, 64 bytes) of a private scalar. */
export function p256Public(secret) {
  const [x, y] = multiply(fromBytes(secret), [GX, GY]);
  return new Uint8Array(Buffer.concat([toBytes(x), toBytes(y)]));
}

/** RFC 6979 ECDSA over SHA-256(message): R ‖ S, 64 bytes. `lowS` picks the smaller S. */
export function p256Sign(secret, message, options = {}) {
  return p256SignDigest(secret, createHash('sha256').update(message).digest(), options);
}

/** The same for a message that is already hashed, as a key vault is given it. */
export function p256SignDigest(secret, hash, { lowS = true } = {}) {
  const d = fromBytes(secret);
  const h1 = toBytes(mod(fromBytes(hash), N));
  const x = toBytes(d);
  let v = Buffer.alloc(32, 1);
  let k = Buffer.alloc(32, 0);
  k = hmac(k, v, Buffer.from([0]), x, h1);
  v = hmac(k, v);
  k = hmac(k, v, Buffer.from([1]), x, h1);
  v = hmac(k, v);
  for (;;) {
    v = hmac(k, v);
    const candidate = fromBytes(v);
    if (candidate >= 1n && candidate < N) {
      const point = multiply(candidate, [GX, GY]);
      const r = mod(point[0], N);
      let s = mod(inverse(candidate, N) * (fromBytes(hash) + r * d), N);
      if (r !== 0n && s !== 0n) {
        if (lowS && s > N >> 1n) s = N - s;
        return new Uint8Array(Buffer.concat([toBytes(r), toBytes(s)]));
      }
    }
    k = hmac(k, v, Buffer.from([0]));
    v = hmac(k, v);
  }
}

/** The other valid form of an ECDSA signature: (R, N - S). */
export function otherS(signature) {
  const s = fromBytes(signature.subarray(32));
  return new Uint8Array(Buffer.concat([Buffer.from(signature.subarray(0, 32)), toBytes(N - s)]));
}

/** Checks this file against RFC 6979, appendix A.2.5 (P-256, SHA-256, "sample"). */
export function selfTest() {
  const secret = Buffer.from('c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721', 'hex');
  const expectedPublic = '60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb67903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299';
  const expected = 'efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8';
  if (Buffer.from(p256Public(secret)).toString('hex') !== expectedPublic) throw new Error('p256.mjs: public key self-test failed');
  if (Buffer.from(p256Sign(secret, Buffer.from('sample'), { lowS: false })).toString('hex') !== expected) throw new Error('p256.mjs: RFC 6979 self-test failed');
}
