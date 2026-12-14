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
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testFiles, testJobs } from './node-test-plan.mjs';

// (Run from anywhere: the test files are found beside this file, and the tests run in the project's folder.)
const scripts = dirname(fileURLToPath(import.meta.url)), project = dirname(scripts);
const words = process.argv.slice(2).filter(word => !word.startsWith('-'));
const flags = process.argv.slice(2).filter(word => word.startsWith('-'));
const files = testFiles(readdirSync(scripts), words).map(name => join('scripts', name));
if (!files.length) {
  console.error(`No test file in scripts/ is named like: ${words.join(', ')}`);
  process.exit(1);
}
const jobs = testJobs(availableParallelism(), process.env.ESPER_TEST_JOBS);
const child = spawn(process.execPath, ['--test', `--test-concurrency=${jobs}`, ...flags, ...files], { stdio: 'inherit', cwd: project });
child.on('error', error => { console.error(String(error)); process.exit(1); });
child.on('close', (code, signal) => process.exit(signal ? 1 : code ?? 1));
