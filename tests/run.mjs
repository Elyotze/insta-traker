// Runs every *.test.mjs file in its own process (fresh service-worker state each time).
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort();
let failed = 0, passed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, [join(dir, f)], { encoding: 'utf8' });
  process.stdout.write(r.stdout);
  if (r.stderr.trim()) process.stdout.write(r.stderr.split('\n').filter((l) => !l.startsWith('[Traker]')).join('\n'));
  passed += (r.stdout.match(/ ✓ /g) || []).length;
  failed += (r.stdout.match(/ ✗ /g) || []).length + (r.status !== 0 && !/ ✗ /.test(r.stdout) ? 1 : 0);
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
