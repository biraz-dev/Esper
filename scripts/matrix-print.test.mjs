import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's mother mould, step 4, the printing check without the mother mould (src/matrix-print.ts;
// docs/matrix-mother.md, pick 42): a half laid cavity up on its foot is a height field over its plan, so its only
// downward faces are its underside's triangles. Built here on small plans to pass and to fail. The halves themselves
// are tested in matrix-mother.test.mjs.
const { printCheck, printLimits, faultsSaid, cellFlags, eachEdge, planDistance, NodeHeap, BRIDGE_MM, LEDGE_MM, OVERHANG, RIB_WIDE_MM } = await load('matrix-print');

/** A plan `size` nodes a side, 1 mm apart, every node in it; `under(u, v)` the underside's height over the bed. */
const plain = (size, under, inside = () => true) => {
  const plan = { NU: size, NV: size, g: 1 }, region = new Uint8Array(size * size), b = new Float64Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) { const n = i + size * j; if (inside(i, j)) { region[n] = 1; b[n] = under(i, j); } }
  return { plan, region, b };
};

test('a cone standing on its point at 50 degrees prints; the same at 40 degrees leans past 45 and is found, reaching out from where it stands', () => {
  // (Its underside rising tan 50 for each millimetre out from a small foot on the bed.)
  for (const [degrees, prints] of [[50, true], [40, false]]) {
    const { plan, region, b } = plain(41, (i, j) => Math.max(0, Math.hypot(i - 20, j - 20) - 2) * Math.tan(degrees * Math.PI / 180));
    const { faults } = printCheck(plan, region, b);
    if (prints) assert.deepEqual(faults, [], `${degrees} degrees`);
    else {
      assert.ok(faults.length >= 1 && faults.every(fault => fault.kind === 'overhang'), JSON.stringify(faults.map(fault => fault.kind)));
      assert.ok(faults[0].reach > 15, `reaching ${faults[0].reach}`);
    }
  }
  assert.equal(OVERHANG, Math.PI / 4);
});

test('a bowl on its foot: flat near the foot, so it wants support there; a flat plate on the bed prints', () => {
  const bowl = plain(41, (i, j) => (Math.hypot(i - 20, j - 20) ** 2) / 60);
  const { faults } = printCheck(bowl.plan, bowl.region, bowl.b);
  assert.equal(faults.length, 1); assert.equal(faults[0].kind, 'overhang');
  const plate = plain(11, () => 0);
  assert.deepEqual(printCheck(plate.plan, plate.region, plate.b).faults, []);
});

test('nothing starting in mid-air: a stretch lower than everything round it, above the bed, is found as such', () => {
  // (Steep walls rising from a trough whose floor hangs 10 mm over the bed, and no part of it on the bed.)
  const { plan, region, b } = plain(21, (i, j) => 10 + 3 * Math.max(Math.abs(i - 10), Math.abs(j - 10)));
  const { faults } = printCheck(plan, region, b);
  assert.equal(faults.length, 1); assert.equal(faults[0].kind, 'air');
});

test('a bridge: a beam held at both ends prints where it is no longer than 25 mm, and is named where it is longer', () => {
  // (Two posts standing on the bed, steep all round, joined by a flat beam 20 mm over the bed, 3 wide.)
  for (const [span, prints] of [[20, true], [40, false]]) {
    const size = span + 21, left = 10, right = left + span, post = (i, j) => Math.hypot(i - (i < left + span / 2 ? left : right), j - 10);
    const { plan, region, b } = plain(size, (i, j) => (i > left && i < right) ? 20 : Math.min(20, 2 * post(i, j)), (i, j) => (i > left && i < right) ? Math.abs(j - 10) <= 1 : post(i, j) <= 10);
    const { faults } = printCheck(plan, region, b);
    if (prints) assert.deepEqual(faults, [], `a ${span} mm beam`);
    else { assert.equal(faults.length, 1); assert.equal(faults[0].kind, 'bridge'); assert.ok(Math.abs(2 * faults[0].reach - span) <= 3, `${2 * faults[0].reach} long`); }
  }
  assert.equal(BRIDGE_MM, 25);
});

test('after review: the printer\'s limits at the size the part prints: a 24 mm beam on the plan prints at the model\'s size, and is too long a bridge at the mould\'s, 7.5 per cent larger (25.8 mm as printed)', () => {
  // (The plan is in the scene's units; the half prints at the mould's size, so the printer's 25 mm bridge and 2 mm
  // ledge are the less on the plan as the mould is the larger. The 45 degrees do not change with size.)
  const span = 24, size = span + 21, left = 10, right = left + span, post = (i, j) => Math.hypot(i - (i < left + span / 2 ? left : right), j - 10);
  const { plan, region, b } = plain(size, (i, j) => (i > left && i < right) ? 20 : Math.min(20, 2 * post(i, j)), (i, j) => (i > left && i < right) ? Math.abs(j - 10) <= 1 : post(i, j) <= 10);
  assert.deepEqual(printCheck(plan, region, b, printLimits(1, 1)).faults, []);
  const fired = printCheck(plan, region, b, printLimits(1, 1 / .93)).faults;
  assert.equal(fired.length, 1); assert.equal(fired[0].kind, 'bridge');
  assert.deepEqual(printLimits(1, 1), { bridge: BRIDGE_MM, ledge: LEDGE_MM });
  // (In metres, at twice the size: 12.5 mm of bridge and 1 of ledge on the plan, in metres.)
  const metres = printLimits(.001, 2);
  assert.ok(Math.abs(metres.bridge - .0125) < 1e-12 && Math.abs(metres.ledge - .001) < 1e-12, JSON.stringify(metres));
  assert.deepEqual(printLimits(1, 0), printLimits(1, 1));
});

test('a tab standing out flat from a wall is an overhang, told apart as a clamp lug\'s; its reach is how far it stands out', () => {
  // (A cone standing on its point, rising 3 for 1 to about 30 mm over the bed at its side, 10 mm out from its middle; the
  // tab flat from its side at 30 mm.)
  const { plan, region, b } = plain(60, (i, j) => i > 25 ? 30 : 3 * Math.hypot(i - 15, j - 30), (i, j) => i <= 25 ? Math.hypot(i - 15, j - 30) <= 10.2 : i <= 50 && Math.abs(j - 30) <= 2);
  const tab = new Int32Array(plan.NU * plan.NV).fill(-1);
  for (let j = 0; j < plan.NV; j++) for (let i = 26; i < plan.NU; i++) if (region[i + plan.NU * j]) tab[i + plan.NU * j] = 0;
  const { faults } = printCheck(plan, region, b, { tab });
  assert.equal(faults.length, 1); assert.equal(faults[0].kind, 'overhang');
  assert.ok(faults[0].tabs * 2 >= faults[0].nodes.length);
  assert.ok(Math.abs(faults[0].reach - 25) <= 1.5, `${faults[0].reach}`);
});

test('the words: what wants support, the clamp lugs\' tabs apart, at the mould\'s size', () => {
  assert.equal(faultsSaid('upper half', [{ kind: 'overhang', reach: 30, tab: true }]), '');
  assert.equal(faultsSaid('upper half', [{ kind: 'overhang', reach: 14.2, tab: false }, { kind: 'overhang', reach: 3, tab: false }, { kind: 'air', reach: 0, tab: false }, { kind: 'bridge', reach: 20, tab: false }]),
    'the upper half would want support: past 45 degrees in 2 places (the widest reaching 14 mm out), in mid-air in 1 place, a bridge longer than 25 mm in 1 place (40 mm)');
  // (In metres, at the mould's size: 0.01 m out at × 1.1 is 11 mm.)
  assert.equal(faultsSaid('lower half', [{ kind: 'overhang', reach: .01, tab: false }], .001, 1.1), 'the lower half would want support: past 45 degrees in 1 place (the widest reaching 11 mm out)');
});

test('the plan\'s helpers: triangles and their edges, distances on the plan, the heap', () => {
  const plan = { NU: 3, NV: 3, g: 2 }, region = Uint8Array.of(1, 1, 0, 1, 1, 0, 0, 0, 0), { A, B } = cellFlags(plan, region);
  assert.deepEqual([...A], [1, 0, 0, 0, 0, 0, 0, 0, 0]); assert.deepEqual([...B], [1, 0, 0, 0, 0, 0, 0, 0, 0]);
  const edges = [];
  eachEdge(plan, A, B, 0, (q, d) => edges.push([q, +d.toFixed(3)]));
  assert.deepEqual(edges.sort((p, q) => p[0] - q[0]), [[1, 2], [3, 2], [4, 2.828]]);
  const from = new Uint8Array(9); from[0] = 1;
  assert.deepEqual([...planDistance(plan, from)].map(d => +d.toFixed(3)), [0, 2, 4, 2, 2.828, 4.828, 4, 4.828, 5.657]);
  const heap = new NodeHeap();
  for (const [node, key] of [[1, 5], [2, 1], [3, 3], [4, 4], [5, 2]]) heap.push(node, key);
  const out = [];
  while (heap.size) out.push(heap.pop()[0]);
  assert.deepEqual(out, [2, 5, 3, 4, 1]);
  assert.equal(RIB_WIDE_MM, 6);
});

test('after review: a flat shelf off one wall is an overhang, not a bridge, even where its wall is broken (held at two places, but both on one side)', () => {
  for (const notch of [false, true]) {
    const { plan, region, b } = plain(40, i => i < 10 ? 0 : 10, (i, j) => i < 20 && !(notch && i < 10 && j >= 18 && j < 22));
    const { faults } = printCheck(plan, region, b);
    assert.equal(faults.length, 1, `${notch}`); assert.equal(faults[0].kind, 'overhang'); assert.ok(faults[0].reach >= 9, `${faults[0].reach}`);
  }
});

test('after review: what wants support beside a clamp lug\'s tab is a place of its own, not taken for the tab\'s', () => {
  // (A wall rising 3 for 1 from the bed to 30 mm, a flat tab 25 mm out from its top, and beside the tab a flat shelf
  // 8 mm out: before, more than half of the two together was tab, and the shelf went unnamed.)
  const { plan, region, b } = plain(40, i => Math.min(30, 3 * i), (i, j) => i <= 10 || (j >= 10 && j <= 14 && i <= 35) || (j >= 15 && j <= 24 && i <= 18));
  const tab = new Int32Array(plan.NU * plan.NV).fill(-1);
  for (let j = 10; j <= 14; j++) for (let i = 11; i <= 35; i++) tab[i + plan.NU * j] = 0;
  const { faults } = printCheck(plan, region, b, { tab });
  assert.ok(faults.some(fault => fault.tabs > 0), 'no tab');
  assert.ok(faults.some(fault => fault.tabs === 0 && fault.kind === 'overhang' && fault.reach >= 5), JSON.stringify(faults.map(f => [f.kind, f.tabs, f.reach])));
});
