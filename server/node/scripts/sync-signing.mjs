#!/usr/bin/env node
// The message signing core is built into this package from its source, server/signing/src (published on its own
// as @clikgate/signing), so the SDK keeps no runtime dependencies and needs no second install. This copies it,
// unchanged, to src/signing/core. The standalone service and the browser key module stay out.
//   node scripts/sync-signing.mjs           copy
//   node scripts/sync-signing.mjs --check   fail when the copy differs from the source (CI)
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, '..', 'signing', 'src');
const target = join(root, 'src', 'signing', 'core');
const LEFT_OUT = new Set(['service', 'browser']);

const walk = (dir, base = dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (dir === base && LEFT_OUT.has(name)) return [];
    return statSync(path).isDirectory() ? walk(path, base) : [relative(base, path)];
  });

if (!existsSync(source)) {
  console.error(`The signing core's source isn't here: ${relative(root, source)}`);
  process.exit(1);
}

if (process.argv.includes('--check')) {
  const want = walk(source).sort();
  const have = existsSync(target) ? walk(target).sort() : [];
  const problems = [];
  for (const file of want) {
    if (!have.includes(file)) problems.push(`missing: ${file}`);
    else if (!readFileSync(join(source, file)).equals(readFileSync(join(target, file)))) problems.push(`differs: ${file}`);
  }
  for (const file of have) if (!want.includes(file)) problems.push(`not in the core: ${file}`);
  if (problems.length > 0) {
    console.error(`src/signing/core is out of date (run npm run sync:signing):\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`src/signing/core matches the signing core (${want.length} files)`);
} else {
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true, filter: (path) => !LEFT_OUT.has(relative(source, path).split(/[\\/]/)[0] ?? '') });
  console.log(`copied the signing core to src/signing/core (${walk(target).length} files)`);
}
