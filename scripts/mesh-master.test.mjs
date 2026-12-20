import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';

// Mesh Master's decimator (rust/src/meshmaster.rs, src/mesh-master.ts): it
// cleans a closed mesh of slivers and folded specks, then decimates it,
// keeping every step; each step's mesh must pass the 3D print check at the
// tolerance the steps were tested at.
const { prepareDecimation, countAt, positionOf, stepFor, RANGE } = await load('mesh-master');
const { stlTriangles, trianglesSTL } = await load('stl');
const { printCheck, describePrintReport } = await load('print-check');
const { meshSDF, sdfSeed } = await load('sdf');
const { stitchTriangleSeams } = await load('mesh-seams');
const rust = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;

const soup = geometry => Float32Array.from(geometry.toNonIndexed().getAttribute('position').array);
// An icosahedron split `levels` times, on the unit sphere, its corners shared.
function icosphere(levels) {
  const t = (1 + Math.sqrt(5)) / 2;
  const points = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let l = 0; l < levels; l++) {
    const middles = new Map();
    const middle = (a, b) => {
      const key = Math.min(a, b) * 1e6 + Math.max(a, b);
      if (!middles.has(key)) { points.push(points[a].map((v, k) => (v + points[b][k]) / 2)); middles.set(key, points.length - 1); }
      return middles.get(key);
    };
    faces = faces.flatMap(([a, b, c]) => { const [ab, bc, ca] = [middle(a, b), middle(b, c), middle(c, a)]; return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]; });
  }
  const positions = Float32Array.from(points.flatMap(p => { const l = Math.hypot(...p); return p.map(v => v / l); }));
  return { positions, index: Uint32Array.from(faces.flat()) };
}
const passes = (d, step) => {
  const { positions, index } = d.mesh(step);
  const report = printCheck(positions, index, 1, d.tolerance);
  assert.equal(report.passes, true, `step ${step} of ${d.counts.length}: ${describePrintReport(report)}`);
  assert.equal(report.triangles, d.counts[step]);
  return report;
};

test('a sphere decimates to any count, legal at every step looked at', () => {
  const { positions, index } = icosphere(4);
  const d = prepareDecimation(positions, index);
  assert.equal(d.tangled, 0);
  const base = d.counts[d.base], last = d.counts.length - 1;
  assert(base > 1000 && d.counts[last] < 50, `${base} → ${d.counts[last]}`);
  for (let s = d.base + 1; s <= last; s++) assert(d.counts[s] <= d.counts[s - 1], 'counts only fall');
  for (const share of [1, .5, .2, .05, .01]) {
    const step = d.stepFor(base * share), report = passes(d, step);
    assert(d.counts[step] >= Math.round(base * share) && (step === last || d.counts[step + 1] < Math.round(base * share)));
    // A coarse polyhedron holds less than the sphere: 256 triangles 2% less, 51 a tenth.
    const sphere = 4 / 3 * Math.PI, slack = share >= .2 ? .01 : share >= .05 ? .03 : .12;
    assert(Math.abs(report.volume - sphere) < slack * sphere, `${d.counts[step]} triangles: volume ${report.volume}`);
  }
  d.release();
});

test('an SDF group cleans to a print-legal mesh and keeps it legal all the way down', () => {
  const white = new THREE.MeshMatcapMaterial();
  const sdf = (kind, position) => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation: 'union', blend: .25 }, parentId: null };
    mesh.position.fromArray(position); mesh.updateMatrixWorld(); return mesh;
  };
  const parts = [];
  for (const [mesh, geometry] of meshSDF(rust, [sdf('cube', [0, 0, 0]), sdf('sphere', [.8, 0, 0])], {})) {
    const p = (geometry.index ? geometry.toNonIndexed() : geometry).getAttribute('position');
    for (let i = 0; i < p.count; i++) parts.push(...new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray());
  }
  const positions = stitchTriangleSeams(Float32Array.from(parts)).positions;
  const input = printCheck(positions, null);
  assert(input.counts.sliver > 0 && !input.passes, 'the mesher leaves slivers');
  const d = prepareDecimation(positions, null);
  assert.equal(d.tangled, 0);
  const base = passes(d, d.base);
  assert(base.minAngle > 1 && Math.abs(base.volume - input.volume) < 1e-3 * input.volume, JSON.stringify(base));
  const last = d.counts.length - 1;
  for (let k = 1; k <= 12; k++) passes(d, d.base + Math.round((last - d.base) * k / 12));
  assert(d.counts[last] < 100);
  // Below a fifth of the triangles, nothing under the 10° asked for.
  assert(passes(d, d.stepFor(d.counts[d.base] / 10)).minAngle >= 9.99);
  d.release();
});

test('open, pinched and broken meshes are refused, saying why; one decimation is held at a time', () => {
  const box = soup(new THREE.BoxGeometry());
  assert.throws(() => prepareDecimation(box.slice(0, -9), null), /not closed/);
  const index = new Uint32Array([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]), tetra = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const first = prepareDecimation(tetra, index);
  assert.equal(first.counts[first.base], 4, 'a tetrahedron is as low as it goes');
  assert.throws(() => prepareDecimation(tetra, new Uint32Array([0, 0, 1])), /repeats a corner/);
  assert.throws(() => prepareDecimation(tetra, new Uint32Array([0, 1, 9])), /cannot be read/);
  const second = prepareDecimation(box, null);
  assert.throws(() => first.mesh(0), /another mesh/);
  assert.equal(second.mesh(second.base).index.length, second.counts[second.base] * 3);
  second.release();
});

test('the slider spaces counts by ratio; a count finds the last step with at least as many', () => {
  assert.equal(countAt(0, 10000, 10), 10000);
  assert.equal(countAt(RANGE, 10000, 10), 10);
  assert.equal(countAt(RANGE / 2, 10000, 10), Math.round(Math.sqrt(10000 * 10)));
  for (const at of [0, 1, 250, 500, 999, RANGE]) assert(Math.abs(positionOf(countAt(at, 10000, 10), 10000, 10) - at) <= 1);
  assert.equal(positionOf(1e9, 10000, 10), 0); assert.equal(positionOf(1, 10000, 10), RANGE);
  // Counts: the input, cleaning down to 12 (step 2), then decimating with a flip (equal counts).
  const counts = [20, 16, 12, 10, 10, 8, 6, 4];
  assert.equal(stepFor(counts, 2, 12), 2);
  assert.equal(stepFor(counts, 2, 10), 4, 'the last of equal counts (after its flips)');
  assert.equal(stepFor(counts, 2, 9), 4);
  assert.equal(stepFor(counts, 2, 4), 7);
  assert.equal(stepFor(counts, 2, 1), 7);
  assert.equal(stepFor(counts, 2, 1000), 2, 'never above the cleaned mesh');
});

test('STL triangles read back as written, normals from their winding', () => {
  const { positions, index } = icosphere(1);
  const data = trianglesSTL(positions, index);
  assert.equal(data.getUint32(80, true), index.length / 3);
  const read = stlTriangles(data);
  assert.equal(read.length, index.length * 3);
  for (let c = 0; c < index.length; c++) for (let k = 0; k < 3; k++) assert.equal(read[c * 3 + k], positions[index[c] * 3 + k]);
  // An outward normal on a sphere points away from the centre.
  const n = [0, 1, 2].map(k => data.getFloat32(84 + k * 4, true)), centre = [0, 1, 2].map(k => (read[k] + read[3 + k] + read[6 + k]) / 3);
  assert(n[0] * centre[0] + n[1] * centre[1] + n[2] * centre[2] > 0);
  const cut = new DataView(new ArrayBuffer(84 + 60));
  cut.setUint32(80, 2, true);
  assert.throws(() => stlTriangles(cut), /ends before/, 'two triangles need 100 bytes');
});

// Mesh Master's worker on this thread: its module takes `self` as it first
// loads, so it is loaded once and every test asks the same one (each by
// ids of its own).
const turned = positions => { const out = positions.slice(); for (let t = 0; t < out.length; t += 9) for (let k = 0; k < 3; k++) [out[t + 3 + k], out[t + 6 + k]] = [out[t + 6 + k], out[t + 3 + k]]; return out; };
const ball = (radius = 1) => soup(new THREE.IcosahedronGeometry(radius, 3));
const joined = (...parts) => Float32Array.from(parts.flatMap(part => Array.from(part)));
let master = null;
async function masterWorker() {
  if (!master) {
    const previous = globalThis.self, messages = [];
    const scope = { onmessage: null, postMessage: message => messages.push(message) }; globalThis.self = scope;
    try { await load('mesh-master-worker'); } finally { globalThis.self = previous; }
    master = {
      prepare: (id, positions) => { scope.onmessage({ data: { id, type: 'prepare', positions, minAngle: 10 } }); return messages.find(m => m.id === id); },
      release: id => scope.onmessage({ data: { id, type: 'release' } }),
    };
  }
  return master;
}

// An inside-out mesh (an imported STL wound inwards, or a solid exported
// inside another, both facing out) stays inside out at every count: Mesh
// Master says so rather than offering counts that can never pass.
test('an inside-out mesh is refused, saying why and what turns it; a hollow one is taken', async () => {
  const { prepare, release } = await masterWorker();
  for (const [id, positions] of [[1, turned(ball())], [2, joined(ball(3), ball())]]) {
    const reply = prepare(id, positions);
    assert.equal(reply.type, 'refused', `${id}: ${reply.type}`);
    assert.equal(reply.input.counts.inverted, 1);
    assert.match(reply.reason, /inside out/);
    assert.match(reply.reason, /Repair Mesh/);
  }
  // A cavity facing in is a hollow solid, and taken as before.
  assert.equal(prepare(3, joined(ball(3), turned(ball()))).type, 'prepared');
  assert.equal(prepare(4, ball()).type, 'prepared');
  release(5);
});

// The SDF mesher's surface of a blended cube and sphere, stitched as export
// stitches it: a few specks in it are folded over a neighbour (crossings).
function sdfGroupSurface() {
  const white = new THREE.MeshMatcapMaterial();
  const sdf = (kind, position) => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation: 'union', blend: .25 }, parentId: null };
    mesh.position.fromArray(position); mesh.updateMatrixWorld(); return mesh;
  };
  const parts = [];
  for (const [mesh, geometry] of meshSDF(rust, [sdf('cube', [0, 0, 0]), sdf('sphere', [.8, 0, 0])], {})) {
    const p = (geometry.index ? geometry.toNonIndexed() : geometry).getAttribute('position');
    for (let i = 0; i < p.count; i++) parts.push(...new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray());
  }
  return stitchTriangleSeams(Float32Array.from(parts)).positions;
}

// Inside out with a few folded specks, as an export turned inside out
// elsewhere and brought back would be: cleaning undoes the specks and
// leaves it inside out, so no count could pass. Mesh Master says so then.
test('an inside-out mesh with folded specks is refused once they are undone, saying why', async () => {
  const { prepare, release } = await masterWorker();
  const surface = sdfGroupSurface(), inside = turned(surface);
  const reply = prepare(21, inside);
  assert(reply.input.counts.intersecting > 0 && reply.input.counts.inverted === 1, describePrintReport(reply.input));
  assert.equal(reply.type, 'refused', `the cleaned mesh is inside out at every count: ${reply.type}`);
  assert.match(reply.reason, /inside out/);
  assert.match(reply.reason, /Repair Mesh/);
  // The same surface the right way out is taken, as before.
  assert.equal(prepare(22, surface).type, 'prepared');
  release(23);
});

// What the panel says (mesh-master-panel.ts): its lines, cut out and run on
// the worker's answers without a page, as relief.test.mjs runs main.ts's
// Emboss, after the helpers the file holds above the panel.
const { default: ts } = await import('typescript');
const panelSource = readFileSync(new URL('../src/mesh-master-panel.ts', import.meta.url), 'utf8');
function panelJS(from, to) {
  const start = panelSource.indexOf(from), end = panelSource.indexOf(to, start);
  assert(start >= 0 && end > start, `mesh-master-panel.ts no longer holds "${from.trim()}"`);
  return ts.transpileModule(panelSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const panelHelpers = panelJS('const number = ', 'export function createMeshMasterPanel');
/** The line under the source once cleaning is done, for a prepared answer. */
function cleanedLine(prepared) {
  const cleaned = { textContent: '' };
  new Function('input', 'result', 'cleaned', `${panelHelpers}\n${panelJS('      const most = result.counts[result.base]', '      count.min = String(fewest);')}`)(prepared.input, prepared, cleaned);
  return cleaned.textContent;
}
/** The source line, and the report while cleaning, for triangles as exported (and what else was said of them). */
function exportedLines(label, positions, note) {
  const source = { textContent: '' }, reported = [];
  new Function('s', 'label', 'positions', 'note', 'source', 'setReport', `${panelHelpers}\n${panelJS('      s.label = label;', '      const result = await master.prepare(positions);')}`)({}, label, positions, note, source, (state, text) => reported.push(text));
  return [source.textContent, ...reported];
}

// Crossings cleaning could not undo are told as such, and not counted among
// the folded specks fixed as well.
test('Mesh Master counts as fixed only the crossings cleaning undid', async () => {
  const { prepare, release } = await masterWorker();
  const n = x => x.toLocaleString();
  // Two boxes through each other: six crossings, none a speck to undo.
  const boxes = prepare(31, joined(soup(new THREE.BoxGeometry()), soup(new THREE.BoxGeometry().translate(.5, .5, .5))));
  assert.equal(boxes.type, 'prepared');
  assert.deepEqual([boxes.input.counts.intersecting, boxes.tangled], [6, 6]);
  assert.equal(cleanedLine(boxes), `Cleaned to 24 triangles · 6 crossings could not be undone. As low as ${n(boxes.counts[boxes.counts.length - 1])}.`);
  // A blended group's surface with a small box through it: the surface's own
  // folded specks are undone; where the box crosses it, it stays crossed.
  const surface = sdfGroupSurface(), alone = prepare(32, surface);
  const crossed = prepare(33, joined(surface, soup(new THREE.BoxGeometry(.3, .3, .3).translate(-.5, -.5, -.5))));
  assert.equal(crossed.type, 'prepared');
  const found = crossed.input.counts.intersecting, left = crossed.tangled;
  assert(left > 0 && alone.tangled === 0 && found - left === alone.input.counts.intersecting, `${found} found, ${left} left; ${alone.input.counts.intersecting} in the surface alone`);
  const line = cleanedLine(crossed);
  assert(line.startsWith(`Cleaned to ${n(crossed.counts[crossed.base])} triangles: ${n(crossed.input.counts.sliver)} slivers and ${n(found - left)} folded specks fixed · `), line);
  assert(line.endsWith(` · ${n(left)} crossings could not be undone. As low as ${n(crossed.counts[crossed.counts.length - 1])}.`), line);
  // With nothing left crossed, every crossing found was undone, as before.
  assert.equal(cleanedLine(alone), `Cleaned to ${n(alone.counts[alone.base])} triangles: ${n(alone.input.counts.sliver)} slivers and ${n(alone.input.counts.intersecting)} folded specks fixed · ${n(alone.unfixed)} stay under 10° where the shape needs them. As low as ${n(alone.counts[alone.counts.length - 1])}.`);
  release(34);
});

// A count of one reads in the singular; every other count as it always has.
test('Mesh Master tells a count of one in the singular', () => {
  const answer = (counts, unfixed, tangled) => ({ input: { counts }, counts: new Uint32Array([120, 90, 40]), base: 1, unfixed, tangled });
  assert.equal(cleanedLine(answer({ sliver: 1, intersecting: 3 }, 1, 1)),
    'Cleaned to 90 triangles: 1 sliver and 2 folded specks fixed · 1 stays under 10° where the shape needs it · 1 crossing could not be undone. As low as 40.');
  assert.equal(cleanedLine(answer({ sliver: 0, intersecting: 2 }, 0, 1)), 'Cleaned to 90 triangles: 1 folded speck fixed · 1 crossing could not be undone. As low as 40.');
  assert.equal(cleanedLine(answer({ sliver: 3, intersecting: 5 }, 2, 0)), 'Cleaned to 90 triangles: 3 slivers and 5 folded specks fixed · 2 stay under 10° where the shape needs them. As low as 40.');
  assert.equal(cleanedLine(answer({ sliver: 1234, intersecting: 0 }, 0, 0)), 'Cleaned to 90 triangles: 1,234 slivers fixed. As low as 40.');
  assert.equal(cleanedLine(answer({ sliver: 0, intersecting: 0 }, 0, 0)), 'Cleaned to 90 triangles. As low as 40.');
  assert.deepEqual(exportedLines('Cube', new Float32Array(9)), ['Cube · 1 triangle as exported', 'Cleaning and decimating 1 triangle…']);
  assert.deepEqual(exportedLines('Cube', new Float32Array(9 * 1200)), ['Cube · 1,200 triangles as exported', 'Cleaning and decimating 1,200 triangles…']);
  // Cages left out of what was collected are said after it (main-bake.ts collectExport).
  assert.equal(exportedLines('Cube', new Float32Array(9), 'A Cage was left out: its form could not be made (This cell would fold over.)')[0],
    'Cube · 1 triangle as exported. A Cage was left out: its form could not be made (This cell would fold over.)');
});
