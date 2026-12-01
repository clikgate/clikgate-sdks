#!/usr/bin/env node
// The browser key module as the one file a page serves: browser/keygen-<version>.js, with its Subresource Integrity
// hash next to it. Both are made from src/browser/keygen.ts by the normal build, so what a page pins is exactly
// what this repository's source compiles to.
//   node scripts/keygen-artifact.mjs           write the file and its hash (run `npm run build` first)
//   node scripts/keygen-artifact.mjs --check   fail if they are stale
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const built = join(root, 'dist', 'esm', 'browser', 'keygen.js');
if (!existsSync(built)) {
  console.error('dist/esm/browser/keygen.js is missing: run `npm run build` first');
  process.exit(1);
}
const source = readFileSync(built, 'utf8');
const version = /export const KEYGEN_VERSION = '([0-9]+\.[0-9]+\.[0-9]+)';/.exec(source)?.[1];
if (version === undefined) {
  console.error('the module has no KEYGEN_VERSION');
  process.exit(1);
}
// One self-contained file: it may not import anything or reach the network or storage
for (const banned of [/^\s*import\s/m, /\bimport\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /sendBeacon/, /localStorage/, /sessionStorage/, /indexedDB/, /\bdocument\./, /postMessage/, /\beval\s*\(/, /new Function/]) {
  if (banned.test(source)) {
    console.error(`the browser key module must stay self-contained: found ${banned}`);
    process.exit(1);
  }
}
const integrity = `sha384-${createHash('sha384').update(source).digest('base64')}`;
const dir = join(root, 'browser');
const file = join(dir, `keygen-${version}.js`);
const hashFile = `${file}.integrity`;
if (process.argv.includes('--check')) {
  const stale = !existsSync(file) || readFileSync(file, 'utf8') !== source || !existsSync(hashFile) || readFileSync(hashFile, 'utf8').trim() !== integrity;
  if (stale) {
    console.error(`browser/keygen-${version}.js is stale: run \`npm run build && node scripts/keygen-artifact.mjs\` (a changed module needs a new KEYGEN_VERSION)`);
    process.exit(1);
  }
  console.log(`browser/keygen-${version}.js is up to date (${integrity})`);
} else {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, source);
  writeFileSync(hashFile, `${integrity}\n`);
  console.log(`wrote browser/keygen-${version}.js (${Buffer.byteLength(source)} bytes), ${integrity}`);
}
