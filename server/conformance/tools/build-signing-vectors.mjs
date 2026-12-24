#!/usr/bin/env node
// Builds server/conformance/vectors/signing/*.json: the vectors every implementation of message signing is held
// to (the server SDKs, the standalone service, Clikgate's API, the dashboard's key module and the mobile SDKs).
//
// Every case is written here with the answer its author expects; the reference core (server/signing) must agree
// before anything is written, and then fills in the exact bytes, signatures and sentences.
//
//   cd server/signing && npm run vectors          rewrite the vector files
//   cd server/signing && npm run vectors:check    fail if they are stale (CI)
//
// The keys in the vectors are made from labelled text ("clikgate signing vectors: ed25519 live key 1"); none is a
// real key, and their secret key text is stored in pieces so that secret scanners do not report it.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disagreed, stringify } from './signing/common.mjs';
import { formats } from './signing/formats.mjs';
import { rules } from './signing/rules.mjs';
import { flows } from './signing/flows.mjs';
import { delivery } from './signing/delivery.mjs';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'signing');
const files = { ...(await formats()), ...(await rules()), ...(await flows()), ...(await delivery()) };
if (disagreed() > 0) {
  console.error(`${disagreed()} case(s) disagree with the core. Nothing was written.`);
  process.exit(1);
}
const check = process.argv.includes('--check');
let stale = 0;
if (!check) mkdirSync(out, { recursive: true });
for (const [name, value] of Object.entries(files)) {
  const text = stringify(value);
  const path = join(out, name);
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) {
      console.error(`stale: vectors/signing/${name}`);
      stale += 1;
    }
  } else {
    writeFileSync(path, text);
  }
}
for (const name of existsSync(out) ? readdirSync(out) : []) {
  if (name.endsWith('.json') && !(name in files)) {
    console.error(`unexpected file: vectors/signing/${name}`);
    stale += 1;
  }
}
if (stale > 0) {
  console.error(`${stale} signing vector file(s) are stale. Run \`npm run vectors\` in server/signing.`);
  process.exit(1);
}
const count = (value) => (Array.isArray(value) ? value.length : 0);
const total = Object.values(files).reduce((sum, file) => sum + Object.values(file).reduce((inner, section) => inner + count(section), 0), 0);
console.log(`${check ? 'up to date' : 'wrote'}: ${Object.keys(files).length} signing vector files, ${total} cases`);
