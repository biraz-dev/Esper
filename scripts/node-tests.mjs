// The Node tests (scripts/*.test.mjs), a few files at a time:
//
//   npm run test:node                  every test file
//   npm run test:node -- hollower      only files whose name holds "hollower"
//   ESPER_TEST_JOBS=4 npm run test:node
//
// `node --test` starts one process for each core but one. Many of these files
// load the WebAssembly kernels and mesh with them, so on a machine with many
// cores that is tens of gigabytes at once: on a 32-thread, 30 GB computer it
// used the memory up, and the system closed everything running beside it
// (13 December). So no more than eight files run at a time. A machine with
// eight cores or fewer runs exactly what `node --test` would (CI has four).
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';

/** How many test files run at once: a core kept free, eight at most, or what ESPER_TEST_JOBS says. */
export function testJobs(cores, asked) {
  const wanted = Math.floor(Number(asked));
  if (Number.isFinite(wanted) && wanted >= 1) return wanted;
  return Math.max(1, Math.min(Math.floor(cores) - 1, 8));
}

/** The test files to run: all of them in name order, or those whose names hold one of `words`. */
export function testFiles(names, words) {
  const files = names.filter(name => name.endsWith('.test.mjs')).sort();
  return words.length ? files.filter(name => words.some(word => name.includes(word))) : files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const words = process.argv.slice(2).filter(word => !word.startsWith('-'));
  const flags = process.argv.slice(2).filter(word => word.startsWith('-'));
  const files = testFiles(readdirSync('scripts'), words).map(name => `scripts/${name}`);
  if (!files.length) {
    console.error(`No test file in scripts/ is named like: ${words.join(', ')}`);
    process.exit(1);
  }
  const jobs = testJobs(availableParallelism(), process.env.ESPER_TEST_JOBS);
  const child = spawn(process.execPath, ['--test', `--test-concurrency=${jobs}`, ...flags, ...files], { stdio: 'inherit' });
  child.on('error', error => { console.error(String(error)); process.exit(1); });
  child.on('close', (code, signal) => process.exit(signal ? 1 : code ?? 1));
}
