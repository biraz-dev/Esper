// The cage lab's own Node tests, for `npm run test:cage`. The lab's page is built first, with
// both of its kernels (cage/build.py), since the tests read the kernels from it; then each
// cage/test-*.mjs runs, ESPER_TEST_JOBS at a time (four unless set). They need no browser. The
// lab's browser tests (cage/test-*-ui.cjs) need Playwright and a Chromium, and stay with the lab.
//
// Last, Esper's builds of the engine (src/generated/cage.wasm and cage-plain.wasm, which
// `npm run wasm` makes without the engine's project parts) must give the same grids, to the bit,
// as the lab's own builds of the same source with them, on the eleven cages of the cage note:
// settled, while a point is dragged, and settled after, each with the engine's own values and
// with the true-distance pass (scripts/cage-grids.mjs). Seen failing on lab builds made, in a
// scratch copy, with the true pass keeping 4.5 grid steps, and with the preview's spacing changed.
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { differingGrids, labKernels } from './cage-grids.mjs';
import { moduleURL } from './load-typescript.mjs';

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

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { loadCageModule } = await import(await moduleURL('cage-module'));
const theirs = labKernels();
let differing = 0;
for (const [build, ours] of [['simd', 'cage.wasm'], ['plain', 'cage-plain.wasm']]) {
  const differ = await differingGrids(loadCageModule, { [build]: generated(ours) }, { [build]: theirs[build] });
  if (differ.length) {
    differing++;
    console.log(`not ok src/generated/${ours} and the lab's own ${build} build differ:\n${differ.join('\n')}`);
  } else console.log(`ok src/generated/${ours} gives the grids of the lab's own ${build} build on the eleven cages`);
}
if (failed.length || differing) process.exit(1);
