// The whole browser suite as CI runs it for a pull request, in its shards,
// side by side, against the site already built (npm run build):
//
//   npm run ci:browser            three shards, as CI
//   npm run ci:browser -- 2       two (fewer cores)
//
// Each shard has its own port, its own results folder and its own log
// (test-results/shard-N.log). The GPU drag preview's comparisons are left
// out unless ESPER_GPU_PREVIEW_TESTS=run, as in CI. Run before pushing a
// change to the page's code: a test file not thought of is the one that
// fails there.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs';

const count = Math.max(1, Math.floor(Number(process.argv[2]) || 3)), extra = process.argv.slice(Number(process.argv[2]) ? 3 : 2);
mkdirSync('test-results', { recursive: true });
const started = Date.now();
const runs = Array.from({ length: count }, (_, i) => new Promise(resolve => {
  const shard = i + 1, log = `test-results/shard-${shard}.log`;
  const child = spawn('npx', ['playwright', 'test', `--shard=${shard}/${count}`, '--trace', 'off', `--output=test-results/shard-${shard}`, ...extra], {
    env: { ...process.env, ESPER_TEST_PORT: String(4610 + shard), ESPER_GPU_PREVIEW_TESTS: process.env.ESPER_GPU_PREVIEW_TESTS ?? 'skip' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = createWriteStream(log);
  child.stdout.pipe(out); child.stderr.pipe(out);
  child.on('error', error => { out.write(`${error}\n`); resolve({ shard, code: 1, log }); });
  child.on('close', code => resolve({ shard, code: code ?? 1, log }));
}));
const results = await Promise.all(runs);
for (const { shard, code, log } of results) {
  const lines = readFileSync(log, 'utf8').split('\n');
  const counts = lines.filter(line => /^\s+\d+ (passed|failed|flaky|skipped|did not run)/.test(line)).map(line => line.trim()).join(', ');
  console.log(`shard ${shard}/${count}: ${code === 0 ? 'passed' : 'FAILED'} · ${counts || 'no summary: see the log'} · ${log}`);
  // (Each failed test's title, once: the list that ends a failed run.)
  if (code !== 0) for (const line of new Set(lines.filter(line => /^\s+\[?\S*\]? ?›? ?scripts\/browser\/.*›/.test(line) && !/[✓✘]/.test(line)).map(line => line.trim()))) console.log(`  ${line}`);
}
console.log(`${Math.round((Date.now() - started) / 60_000)} min`);
process.exit(results.some(result => result.code !== 0) ? 1 : 0);
