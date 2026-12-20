import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// What the writer spends on the solids of a Slice written together (src/solids-apart.ts solidsInOrder): Mesh Master's
// verdict (its cleaning, then its print check) of each solid it set back, and, where one fails so, of the solid alone.
// Measured (a ball sliced three times at Detail 4, 15 s an export where it was 2.3 s before the guard): the verdicts
// took half, Mesh Master's cleaning three quarters of each. A reviewer found it slow. Asked here: nothing is asked that
// cannot change the order chosen or what the line says, and what is asked is asked once.
// - A solid known to fail alone can never be lost (lost: passes alone, fails as written), so it is not judged as
//   written again in another order.
// - An order tried is given up as soon as it has lost as many as the best so far: only one that loses fewer is taken.
// - The verdict checks the cleaned mesh only: the check of the triangles as they came told only whether they were inside
//   out, which the check of the cleaned mesh tells as well (cleaning keeps every shell facing as it faced).
// - A solid is set back from the solids before it that come within reach of it, not from every one.
// - And the search for a better order than the one given asks two verdicts a solid at most (ORDER_VERDICTS), then keeps
//   the best it found, and the line says not every order was tried: without a bound, the verdicts grew with the square
//   of the solids where their set-backs failed.
// (The order chosen, the solids lost and every file are what they were: scripts/slice-solids-order.test.mjs pins them.)
const { solidsInOrder, SOLIDS_NEAR } = await load('solids-apart');
const { meshMasterPasses, prepareAsMeshMaster } = await load('master-verdict');
const { setGeometryCore, getGeometryCore } = await load('geometry-core');
const { printCheck } = await load('print-check');
const { slicedExport, slicedExportNote } = await load('export-selection');

// Solids told apart by their first number; a stand-in set-back that marks where a solid was placed (how many before it)
// in its second number, so that each placement is a mesh of its own.
const solids = [1, 2, 3, 4].map(n => new Float32Array([n, 0, 0, 0, 1, 0, 0, 0, 1]));
const which = triangles => triangles[0] - 1;
const setBack = (earlier, triangles) => { triangles[1] = 10 + earlier.length; return { corners: 3, coincided: 1, moved: 1, farthest: .01, near: 0, turned: 0 }; };

test('a solid known to fail alone is not judged as written again in another order', () => {
  // b (1) fails wherever it is and alone; c (2) fails as written after two solids and passes alone: lost, so c is tried
  // first, and b, placed again, is not judged again.
  const asked = [];
  const passes = triangles => {
    const k = which(triangles), alone = solids.includes(triangles);
    asked.push(`${k} ${alone ? 'alone' : `after ${triangles[1] - 10}`}`);
    if (k === 1) return false;
    return alone || !(k === 2 && triangles[1] === 12);
  };
  const kept = solidsInOrder(solids.slice(0, 3), passes, setBack);
  assert.deepEqual([kept.order, kept.lost], [[2, 0, 1], []], 'c written first, nothing lost');
  assert.deepEqual(asked, ['1 after 1', '1 alone', '2 after 2', '2 alone', '0 after 1'], 'b judged as written once only');
});

test('an order tried is given up once it has lost as many as the best', () => {
  // d (3) is lost in the order given (it fails as written after three, passes alone). Tried first, it moves a (0),
  // which then fails as written and passes alone: one lost, no fewer than the order given, so b and c are not judged
  // there. The order given is kept, d named.
  const asked = [];
  const passes = triangles => {
    const k = which(triangles), alone = solids.includes(triangles);
    asked.push(`${k} ${alone ? 'alone' : `after ${triangles[1] - 10}`}`);
    if (alone) return true;
    return !(k === 3 && triangles[1] === 13) && !(k === 0 && triangles[1] === 11);
  };
  const kept = solidsInOrder(solids, passes, setBack);
  assert.deepEqual([kept.order, kept.lost], [[0, 1, 2, 3], [3]], 'the order given, d lost');
  assert.deepEqual(asked, ['1 after 1', '2 after 2', '3 after 3', '3 alone', '0 after 1', '0 alone'], 'b and c not judged in the order given up');
});

test('a solid is set back from the solids before it that come within reach, not from every one', () => {
  // Four boxes along x, 10 mm wide: 0 to 10, 10 to 20, 40 to 50, 50 to 60. The second touches the first; the fourth
  // touches the third, but is far from the first two.
  const box = x0 => { const t = boxTriangles(10, 10, 10); for (let i = 0; i < t.length; i += 3) t[i] += x0 + 5; return t; };
  const boxes = [box(0), box(10), box(40), box(50)], given = [];
  solidsInOrder(boxes, () => true, (earlier, triangles) => { given.push(earlier.length); return { corners: 0, coincided: 0, moved: 0, farthest: 0, near: 0, turned: 0 }; });
  assert.deepEqual(given, [1, 1], 'the second from the first, the fourth from the third (the third, near none, is not set back)');
  assert.ok(SOLIDS_NEAR > 0);
});

test('Mesh Master\'s verdict checks the cleaned mesh alone, and says what it said', () => {
  const kept = getGeometryCore(), checks = [];
  const box = boxTriangles(), inside = box.slice(), open = box.slice(0, box.length - 9);
  // (Inside out: every triangle turned over.)
  for (let at = 0; at < inside.length; at += 9) for (let k = 0; k < 3; k++) [inside[at + 3 + k], inside[at + 6 + k]] = [inside[at + 6 + k], inside[at + 3 + k]];
  const panel = triangles => {
    // The panel's way: what the worker prepares (the triangles checked as they came, then cleaned), then the check.
    const prepared = prepareAsMeshMaster(triangles, 10, false);
    if ('refused' in prepared) return false;
    const { decimation } = prepared, { positions, index } = decimation.mesh(decimation.base);
    const passes = printCheck(positions, index, 1, decimation.tolerance).passes;
    decimation.release(); return passes;
  };
  try {
    const module = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))), exports = new WebAssembly.Instance(module).exports;
    setGeometryCore({ ...exports, nv_print_check(...values) { checks.push(values[1]); return exports.nv_print_check(...values); } });
    for (const [name, triangles, verdict] of [['a box', box, true], ['a box inside out', inside, false], ['a box with a hole', open, false]]) {
      checks.length = 0;
      assert.equal(meshMasterPasses(triangles), verdict, `${name}: the verdict`);
      assert.ok(checks.length <= 1, `${name}: one check at most (${checks.length})`);
      assert.equal(panel(triangles), verdict, `${name}: as the panel judges it`);
    }
  } finally { setGeometryCore(kept); }
});

test('while it looks for a better order the guard asks at most two verdicts a solid, then keeps the best it found, and the line says so', () => {
  // Eight solids that fail as written wherever they are set back, and pass alone: every order loses seven. Without a
  // bound each was tried first in turn, and every solid after it judged again, set back anew: 64 verdicts, their count
  // growing with the square of the solids'. Now the order given is judged in full (14 verdicts) and the search asks 16
  // more at most: then the order given is kept, its lost solids named as ever, and the line says the search was cut
  // short (not that every order was not tried: the search tries only some, bound or not; the review of 19 December).
  // (Seen failing on the wrong cures: the bound counted from the first verdict, so the order given is not judged in
  // full; the order being tried when the verdicts ran out kept, half placed; the search stopped without saying so.)
  const eight = Array.from({ length: 8 }, (_, n) => new Float32Array([n + 1, 0, 0, 0, 1, 0, 0, 0, 1]));
  // (A stand-in set-back that marks the solids before it, in their order: each order tried sets every solid back anew.)
  const anew = (earlier, triangles) => {
    triangles[1] = 10 + earlier.length; triangles[2] = earlier.reduce((mark, solid) => (mark * 9 + solid[0]) % 16777213, 0);
    return { corners: 3, coincided: 1, moved: 1, farthest: .01, near: 0, turned: 0 };
  };
  let asked = 0;
  const kept = solidsInOrder(eight, triangles => { asked++; return eight.includes(triangles); }, anew);
  assert.deepEqual([asked, kept.stopped], [30, true], 'the verdicts asked, and that the guard stopped');
  assert.deepEqual([kept.order.join(' '), kept.lost.join(' ')], ['0 1 2 3 4 5 6 7', '1 2 3 4 5 6 7'], 'the order given, its lost solids named');
  // The export line says so, and only then.
  const told = { ...slicedExport(), order: [1, 2], lost: [2] };
  assert.match(slicedExportNote({ ...told, stopped: true }), / · The search for an order with fewer failing pieces was cut short, to save time$/);
  assert.doesNotMatch(slicedExportNote(told), /search|order/);
  // (A search that ends before the verdicts run out says nothing: the tests above, and slice-solids-order.test.mjs.)
  assert.equal('stopped' in solidsInOrder(solids.slice(0, 3), () => true, setBack), false);
});
