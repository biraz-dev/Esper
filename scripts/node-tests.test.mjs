// The Node tests' runner: how many files it runs at once, and which.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { testFiles, testJobs } from './node-tests.mjs';

test('a machine with eight cores or fewer runs what node --test would: a core kept free', () => {
  assert.equal(testJobs(4), 3);
  assert.equal(testJobs(8), 7);
  assert.equal(testJobs(2), 1);
  assert.equal(testJobs(1), 1);
});

test('a machine with many cores runs eight files at a time, not thirty-one', () => {
  assert.equal(testJobs(9), 8);
  assert.equal(testJobs(16), 8);
  assert.equal(testJobs(32), 8);
  assert.equal(testJobs(128), 8);
});

test('ESPER_TEST_JOBS sets the count, and nonsense in it is passed over', () => {
  assert.equal(testJobs(32, '4'), 4);
  assert.equal(testJobs(4, '12'), 12);
  assert.equal(testJobs(32, '2.9'), 2);
  for (const nonsense of ['', '0', '-3', 'many', undefined]) assert.equal(testJobs(32, nonsense), 8);
});

test('every test file is run, in name order, and nothing else', () => {
  const names = ['b.test.mjs', 'node-tests.mjs', 'a.test.mjs', 'browser', 'a.test.mjs.orig', 'fixture.json'];
  assert.deepEqual(testFiles(names, []), ['a.test.mjs', 'b.test.mjs']);
});

test('words pick the files whose names hold them', () => {
  const names = ['hollower.test.mjs', 'shell-wall.test.mjs', 'starting-wall.test.mjs', 'project.test.mjs'];
  assert.deepEqual(testFiles(names, ['wall']), ['shell-wall.test.mjs', 'starting-wall.test.mjs']);
  assert.deepEqual(testFiles(names, ['hollower', 'project']), ['hollower.test.mjs', 'project.test.mjs']);
  assert.deepEqual(testFiles(names, ['nothing-like-it']), []);
});

test('npm test and the checks before a push go through the runner', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts['test:node'], 'node scripts/node-tests.mjs');
  assert.match(scripts.test, /npm run test:node$/);
  assert.match(scripts['ci:checks'], /npm test$/);
  for (const [name, line] of Object.entries(scripts)) assert.doesNotMatch(line, /node --test /, `${name} starts node --test itself`);
});
