// What the Node tests' runner (node-tests.mjs) decides: how many test files run at once, and which.
// Apart from the runner, so that the runner has nothing to decide about whether it is being run:
// it once compared its own path with the one Node was given, and in a folder with a space in its name,
// or one reached through a link, the two were spelt differently, so it did nothing and reported success.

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
