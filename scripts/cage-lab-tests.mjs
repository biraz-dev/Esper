// The cage lab's own Node tests, for `npm run test:cage`. The lab's page is built first, with
// both of its kernels (cage/build.py), since the tests read the kernels from it; then each
// cage/test-*.mjs runs, ESPER_TEST_JOBS at a time (four unless set). They need no browser. The
// lab's browser tests (cage/test-*-ui.cjs) need Playwright and a Chromium, and stay with the lab.
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lab = fileURLToPath(new URL('../cage/', import.meta.url));
execFileSync('python3', ['build.py'], { cwd: lab, stdio: 'inherit' });

const tests = readdirSync(lab).filter(name => /^test-.+\.mjs$/.test(name)).sort();
const jobs = Math.max(1, Number(process.env.ESPER_TEST_JOBS) || 4);
const failed = [];
const waiting = [...tests];
async function runner() {
  for (let name = waiting.shift(); name; name = waiting.shift()) {
    const started = Date.now();
    const { code, output } = await new Promise(resolve => {
      const child = spawn(process.execPath, [name], { cwd: lab, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { output += data; });
      child.on('close', code => resolve({ code, output }));
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (code === 0) console.log(`ok ${name} (${seconds} s)`);
    else {
      failed.push(name);
      console.log(`not ok ${name} (${seconds} s, exit ${code})\n${output}`);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, tests.length) }, runner));
console.log(`${tests.length - failed.length} of the lab's ${tests.length} Node tests passed`);
if (failed.length) process.exit(1);
