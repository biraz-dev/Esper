import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { jobs, answerHash } from './matrix-identity-kit.mjs';

// Matrix's checks answer the same as they did: whole jobs, run as the worker runs them, against hashes of their
// whole answers (matrix-identity-kit.mjs: every number, and every arrangement's labels and border bytes).
//
// The hashes were recorded from the code as it stood before the labels were packed and the pieces found in steps
// (21 November 2026), with Node 22, and are the same with Node 24. A change that is meant to leave the answers
// alone (a quicker loop, less memory, another pause) must leave these alone. A change that is meant to alter
// what Matrix finds records them again, and says so.
const { executeMatrixJob } = await load('matrix-job');
const { expandLabels, packedBytes } = await load('matrix-labels');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = async () => (await WebAssembly.instantiate(bytes)).instance.exports;

const RECORDED = {
  'two holes, rough': '848a05a09aa4106a106733d89fb425d5ff811e056eaedcc53bb021fa57792af9',
  'two holes, Normal': '116cefccdff09c0fca0438a38bd58bc396c918be2e6680f3223f3fbeed861ce1',
  'bust, Normal': '945291326b46abcc3a1d1f552c017943fadd28b36fada56416e0672cbaf390b2',
  'two holes with pins, Normal': '1aa7942010d9d105109e65334e46756bcdde018899a8c14ea7ad75a233fd1388',
  'many holes, Normal': '355e7866cbf69a6ca1dbe151d90f4b7f796ae33962c3a0c7cc87f8564a436d7d',
  // (Recorded again on 23 November 2026, for a change meant to alter the division at Fine: the last tidying of the
  // pieces looks as wide on the form at Fine as at Normal. Here 13 points of 79,202 round the holes' rims pass from
  // a block, at low draft, to the hole's own piece, cleanly; the pieces, their pulls and nothing trapped as before.)
  'two holes, Fine': 'b0f9175df339ebfca6eaa1082bade3ed2b58417415b3faf301f98f691dfc29e5',
  'bust, Fine': '0dd9c8a6e93d0a3d64d6218e9e47d9ae8bf33a8e50a69b137df7427d45777a4f',
};

/** A job run as the worker runs it, its labels packed; and when each check was made (each follows a pause). */
async function asTheWorker(name) {
  const checks = [], module = await wasm(), started = performance.now();
  const result = await executeMatrixJob(module, undefined, jobs[name](), () => { checks.push(performance.now()); return true; }, { packed: true });
  return { result, checks, started };
}
/** An arrangement's labels written out whole, as the page writes them for its texture: `grid`, then `edge`. */
function whole(result, arrangement, into = new Uint8Array(3 * result.dims[0] * result.dims[1] * result.dims[2]), over = null) {
  expandLabels(result.cells, arrangement.packed, into, over);
  const cells = into.length / 3;
  return { grid: into.subarray(0, cells), edge: into.subarray(cells) };
}

for (const name of Object.keys(RECORDED)) {
  const fine = name.endsWith('Fine');
  test(`${name}: the same answer as before, from labels sent packed and written out again`, { timeout: 300_000 }, async () => {
    const { result, checks, started } = await asTheWorker(name);
    const [w, h, d] = result.dims, cells = w * h * d, arrangements = result.arrangements;
    // Nothing whole is sent: the cells that carry a label once, and each arrangement's packed labels.
    assert(result.cells instanceof Int32Array && result.cells.length > 0 && result.cells.length < cells);
    for (const arrangement of arrangements) {
      assert.equal('grid' in arrangement, false); assert.equal('edge' in arrangement, false);
      assert.equal(arrangement.packed.labels.length, result.cells.length);
      assert.equal(arrangement.packed.border.length, 2 * arrangement.packed.bordered.length);
    }
    // Written out whole, every arrangement is byte for byte what the job answered before.
    assert.equal(answerHash(result, arrangement => whole(result, arrangement)), RECORDED[name]);
    // A move of the slider writes one arrangement over another in the same bytes: the same as written out afresh,
    // forward through the budgets and back again.
    const into = new Uint8Array(3 * cells), steps = [...arrangements.keys(), ...[...arrangements.keys()].reverse()];
    let held = null;
    for (const index of steps) {
      whole(result, arrangements[index], into, held);
      held = arrangements[index].packed;
      const afresh = whole(result, arrangements[index]);
      assert.equal(Buffer.compare(into.subarray(0, cells), afresh.grid), 0, `arrangement ${index}: labels`);
      assert.equal(Buffer.compare(into.subarray(cells), afresh.edge), 0, `arrangement ${index}: border bytes`);
    }
    // What the page keeps, were every one of the eleven budgets an arrangement of its own (each as large as the
    // largest here): under a fifth of the eleven whole grids it kept before. (At Fine, where it matters: a ball's
    // eleven were 121 million bytes.)
    const kept = result.cells.byteLength + 11 * Math.max(...arrangements.map(arrangement => packedBytes(arrangement.packed)));
    if (fine) assert(kept * 5 < 11 * 3 * cells, `${kept} bytes kept against ${11 * 3 * cells}`);
    // At Fine the pieces take long enough to find that the job pauses on the way, to hear whether it is still
    // wanted: checks fall inside that step, not only at its ends. (One before the pieces are looked for, then one
    // for every 25 ms; the step takes 200 ms and more.)
    if (fine && arrangements.length > 1) {
      let from = started;
      for (const step of ['mesh', 'field', 'prepare', 'share', 'classify']) from += result.timings[step] ?? 0;
      const to = from + result.timings.pieces, inside = checks.filter(at => at > from + 1 && at < to - 1).length;
      assert(result.timings.pieces < 100 || inside >= 2, `${inside} checks in the ${Math.round(result.timings.pieces)} ms the pieces took`);
    }
  });
}

test('labels sent whole, as a test asks for them, are the same answer too', async () => {
  const result = await executeMatrixJob(await wasm(), undefined, jobs['two holes, rough']());
  assert.equal('cells' in result, false);
  for (const arrangement of result.arrangements) assert.equal('packed' in arrangement, false);
  assert.equal(answerHash(result), RECORDED['two holes, rough']);
});
