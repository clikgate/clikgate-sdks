#!/usr/bin/env node
// Compile src + test with tsc into .test-dist, then run the tests (node:test). Works on Node 18+.
//   node scripts/run-tests.mjs [--no-compile] [--compile-only] [name filter ...]
import { spawnSync } from 'node:child_process';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const out = join(root, '.test-dist');

const run = (cmd, a) => {
  const r = spawnSync(cmd, a, { stdio: 'inherit', cwd: root });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

if (!args.includes('--no-compile')) {
  rmSync(out, { recursive: true, force: true });
  run(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(root, 'tsconfig.json')]);
}
if (args.includes('--compile-only')) process.exit(0);
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const filters = args.filter((a) => !a.startsWith('--'));
const files = walk(join(out, 'test'))
  .filter((f) => f.endsWith('.test.js'))
  .filter((f) => filters.length === 0 || filters.some((x) => f.includes(x)))
  .sort();
run(process.execPath, ['--test', ...files]);
