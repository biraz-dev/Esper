import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { dragged, elevenCages, labFile, labScripts, movablePoint } from './cage-grids.mjs';

// The cage helper's work (src/cage-build.ts, which src/cage-worker.ts runs off the
// page's thread): the lab's scripts wrapped at build time (scripts/build-wasm.mjs,
// src/generated/cage-scripts.js), the engine's build and true pass
// (src/cage-module.ts), and the grid in a converted mesh's form, in millimetres,
// with the surface the lab exports as its triangles (rust/src/volume/samples.rs).
// And the four starting forms of Add > Cage (src/cage-forms.ts).

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const labText = name => readFileSync(new URL(`../cage/${name}`, import.meta.url), 'utf8');
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder, cageTransfers } = await load('cage-build');
const { loadCageModule } = await load('cage-module');
const { CAGE_FORMS, cageForm } = await load('cage-forms');
const { cageOuterEdges, cageOuterFaces } = await load('cage-parts');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const builds = { simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') };
const builder = await createCageBuilder(builds, generated('sphere.wasm'), cageLab());
const nano = createVolumeKernel(await instantiateVolumeKernel(generated('sphere.wasm')));

test('the helper has the lab\'s scripts word for word, and nothing of the lab\'s checkpoints', () => {
  const wrapped = generated('cage-scripts.js').toString();
  const missing = ['cage.js', 'subdivision.js', 'surface-cage.js', 'junction-blend.js'].filter(name => !wrapped.includes(labText(name)));
  assert.deepEqual(missing, []);
  const project = labText('project-file.js'), reader = project.slice(0, project.indexOf('const CageRecovery='));
  assert.ok(wrapped.includes(reader.slice(0, reader.lastIndexOf('})();') + 5)), 'the lab\'s project reader');
  // (The checkpoints keep the lab's own page's work in the browser's storage, which they open as they load.)
  assert.deepEqual(['CageRecovery', 'indexedDB', 'sessionStorage'].filter(word => wrapped.includes(word)), []);
  // Each call makes a set of its own, as each holds one engine at a time.
  const [first, second] = [cageLab(), cageLab()];
  assert.ok(first.Cage !== second.Cage && typeof first.Subdivision.samples === 'function' && typeof first.JunctionBlend.configure === 'function');
});

test('Add > Cage offers the lab\'s four starting forms, in its order, each as the lab makes it', () => {
  // The lab's page lists them in its Preset choice (cage/template.html).
  const listed = [...labText('template.html').matchAll(/<option value="(\w+)"[^>]*>([^<]+)<\/option>/g)]
    .filter(([, name]) => ['curl', 'box', 'handle', 'horns'].includes(name)).map(([, name, label]) => `${name} ${label}`);
  assert.deepEqual(CAGE_FORMS.map(form => `${form.name} ${form.label}`), listed);
  // cage/editor.js, preset: the box and the curl from its scripts, the others from its example files.
  const { Cage } = labScripts();
  const lab = { curl: Cage.curl(), box: Cage.box(), handle: labFile('examples/open-handle.esper'), horns: labFile('examples/twin-horns.esper') };
  assert.deepEqual(CAGE_FORMS.filter(({ name }) => JSON.stringify(cageForm(name)) !== JSON.stringify(lab[name])).map(form => form.name), []);
  // A copy each time: a Cage made from one leaves the next as it was.
  cageForm('box').verts[0][0] = 9;
  assert.equal(cageForm('box').verts[0][0], -0.72);
});

/** The engine's own true grid of `model`, from another instance, as the lab's page builds it. */
async function engineGrid(model, pixel = 0) {
  const module = await loadCageModule(builds, labScripts());
  if (pixel) module.preview(model, pixel); else module.settle(model);
  return module.trueGrid();
}
/** How many of a built grid's nodes, read as the field reads them, are not `truth`'s values in millimetres (within
 * `tolerance` millimetres). */
function nodesRead(built, truth, tolerance = 1e-5 * built.band) {
  const [nx, ny, nz] = truth.dims, points = new Float32Array(nx * ny * nz * 3);
  for (let k = 0, n = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, n++) {
    [i, j, k].forEach((c, axis) => { points[n * 3 + axis] = (truth.frame[axis] + truth.origin[axis] + truth.spacing * c) * 25; });
  }
  const read = nano.sample(built.grid, points);
  let wrong = 0;
  for (let n = 0; n < read.length; n++) {
    const expected = Math.max(-built.band, Math.min(built.band, truth.values[n] * 25));
    if (!(Math.abs(read[n] - expected) <= tolerance)) wrong++;
  }
  return { nodes: read.length, wrong };
}

test('a Cage\'s grid holds the true pass\'s values in millimetres, kept, with the lab\'s surface as its triangles', async () => {
  for (const name of ['box', 'handle']) {
    const record = cageForm(name), built = builder.build(record), truth = await engineGrid(record);
    const header = new DataView(built.grid.buffer, built.grid.byteOffset, built.grid.byteLength);
    assert.equal(header.getUint32(28, true), 1, `${name}: its values kept`);
    assert.ok(Math.abs(built.voxel - truth.spacing * 25) < 1e-9 && Math.abs(built.band - 13 * built.voxel) < 1e-4 * built.voxel, `${name}: voxel and band`);
    const { nodes, wrong } = nodesRead(built, truth);
    assert.ok(nodes > 100_000, `${name}: ${nodes} nodes`);
    assert.equal(wrong, 0, `${name}: nodes read wrong`);
    // The surface it is measured to beyond the band is the grid's own: each corner within a fiftieth
    // of a grid step of the grid's zero (read between nodes), and within its box.
    assert.ok(built.triangles.length > 9 * 1000 && built.triangles.length % 9 === 0, `${name}: ${built.triangles.length / 9} triangles`);
    const furthest = nano.sample(built.grid, built.triangles).reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    assert.ok(furthest < 0.02 * built.voxel, `${name}: a corner ${furthest} mm off the grid's zero`);
    const outside = built.triangles.filter((value, i) => value < built.bounds[i % 3] || value > built.bounds[i % 3 + 3]).length;
    assert.equal(outside, 0);
  }
  // The Rounded box: its control points 36 mm apart, its surface within them.
  const box = builder.build(cageForm('box')), across = [0, 1, 2].map(a => box.bounds[a + 3] - box.bounds[a]);
  assert.ok(across.every(size => size > 25 && size < 36), across.join(' '));
});

test('a Cage far from the origin keeps its surface on its grid, its frame added back', async () => {
  // So far out that the lab builds it about a point near it (Cage.surfaceOrigin), keeping its precision.
  const box = cageForm('box'), far = { ...box, verts: box.verts.map(([x, y, z]) => [x + 3000, y, z]) };
  const built = builder.build(far), truth = await engineGrid(far);
  assert.ok(truth.frame[0] > 2000, `its frame ${truth.frame}`);
  // (In single precision, 75 metres out, a point is placed to within 4 micrometres along each axis: its value to 7.)
  assert.equal(nodesRead(built, truth, 0.01).wrong, 0);
  const furthest = nano.sample(built.grid, built.triangles).reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  assert.ok(furthest < 0.1 * built.voxel, `a corner ${furthest} mm off the grid's zero`);
  assert.ok(built.bounds[0] > 74_000 && built.bounds[3] < 76_000, `from ${built.bounds[0]} to ${built.bounds[3]}`);
});

test('while a point is dragged the grid is the engine\'s preview, as the lab shows it', async () => {
  const record = cageForm('curl'), moved = dragged(record, movablePoint(labScripts(), record), [0.05, 0.02, 0]);
  const pixel = 4 / 340, built = builder.build(moved, pixel), truth = await engineGrid(moved, pixel);
  assert.equal(built.preview, true, 'no branches touch and no crease is above 0.6: the quicker preview');
  assert.ok(Math.abs(built.voxel - truth.spacing * 25) < 1e-9);
  assert.equal(nodesRead(built, truth).wrong, 0);
  // Settled, the same cage's grid is the settled one, finer.
  const settled = builder.build(moved);
  assert.equal(settled.preview, false);
  assert.ok(settled.voxel < built.voxel, `${settled.voxel} against ${built.voxel}`);
});

// The control points' places on the surface, which the editor shows (docs/cage-in-esper.md, section 4): the lab's
// surface cage (cage/surface-cage.js) worked out by the helper with every build, settled or dragged, and sent with
// the grid. Measured on the note's eleven cages, settled and dragged: each place lies within 0.001 of a grid step
// of the grid's zero (the engine's own tolerance when it seats a point).
/** How `built`'s places and ways out differ from the lab's surface cage of `model`, built as the helper built it. */
async function placesAgainstLab(built, model, pixel = 0) {
  const module = await loadCageModule(builds, labScripts());
  if (pixel) module.preview(model, pixel); else module.settle(model);
  const lab = module.surfacePoints(), size = 3 * model.verts.length;
  const said = { counts: [built.points?.length, built.normals?.length].join(' '), differ: 0, missing: 0, off: 0, inward: 0, notUnit: 0 };
  if (said.counts !== `${size} ${size}`) return said;
  const placed = [], ways = [];
  lab.forEach((point, id) => {
    const at = built.points.subarray(3 * id, 3 * id + 3), way = built.normals.subarray(3 * id, 3 * id + 3);
    if (!point) {
      said.missing++;
      if (![...at, ...way].every(Number.isNaN)) said.differ++;
      return;
    }
    if (!point.every((value, axis) => Math.abs(value * 25 - at[axis]) <= 1e-6 * Math.max(1, Math.abs(at[axis])))) said.differ++;
    if (!(Math.abs(Math.hypot(...way) - 1) < 1e-3)) said.notUnit++;
    placed.push(...at); ways.push(...way);
  });
  // On the grid's zero, and a grid step out along its way out is outside, a step in is inside.
  const step = built.voxel, read = nano.sample(built.grid, new Float32Array(placed));
  const out = nano.sample(built.grid, new Float32Array(placed.map((value, i) => value + step * ways[i])));
  const inside = nano.sample(built.grid, new Float32Array(placed.map((value, i) => value - step * ways[i])));
  read.forEach((value, i) => {
    said.off = Math.max(said.off, Math.abs(value) / step);
    if (!(out[i] > 0 && inside[i] < 0)) said.inward++;
  });
  return said;
}

test('each build carries its control points\' places on its surface, as the lab\'s surface cage gives them, with the way out there', async () => {
  const crossing = labFile('examples/crossing.esper'), curl = cageForm('curl');
  const moved = dragged(curl, movablePoint(labScripts(), curl), [0.05, 0.02, 0]);
  for (const [name, model, pixel, missing] of [['box', cageForm('box'), 0, 0], ['horns', cageForm('horns'), 0, 0],
    // (Crossing's branches run into each other: 5 of its 52 points have no place on its surface.)
    ['crossing', crossing, 0, 5], ['curl dragged', moved, 4 / 340, 0]]) {
    const built = builder.build(model, pixel), said = await placesAgainstLab(built, model, pixel);
    const size = 3 * model.verts.length;
    assert.equal(said.counts, `${size} ${size}`, `${name}: three numbers a control point, each`);
    assert.deepEqual([said.differ, said.missing, said.inward, said.notUnit], [0, missing, 0, 0], `${name}: ${JSON.stringify(said)}`);
    assert.ok(said.off < 0.01, `${name}: a place ${said.off} grid steps off the grid's zero`);
    assert.ok(built.ms.points >= 0, `${name}: how long the places took`);
  }
  // Far out, the frame added back, as the grid's.
  const box = cageForm('box'), far = { ...box, verts: box.verts.map(([x, y, z]) => [x + 3000, y, z]) }, built = builder.build(far);
  const xs = [0, 1, 2, 3, 4, 5, 6, 7].map(id => built.points[3 * id]);
  assert.ok(xs.every(x => x > 74_000 && x < 76_000), xs.join(' '));
});

// The outer edges' and faces' places (cage-parts.ts; stage 2): sent with the grid as the points' are. An edge runs
// from its lower point's place to its higher point's, on the surface all the way; a face's middle is on the surface
// too, between its four points; and the way out at an edge's middle and at a face's points out of the form.
// Seen failing on edges sent higher point first, on a face's corner sent for its middle, on places left in the lab's
// units, on the ways out left out, and on an edge dropped whole for one place the surface lacks.
test('each build carries its outer edges\' and faces\' places on its surface, numbered as the page numbers them', async () => {
  const crossing = labFile('examples/crossing.esper'), curl = cageForm('curl');
  const moved = dragged(curl, movablePoint(labScripts(), curl), [0.05, 0.02, 0]);
  for (const [name, model, pixel] of [['box', cageForm('box'), 0], ['horns', cageForm('horns'), 0], ['crossing', crossing, 0], ['curl dragged', moved, 4 / 340]]) {
    const built = builder.build(model, pixel), { along, edges, edgeNormals, faces, faceNormals } = built.parts;
    const outerEdges = cageOuterEdges(model), outerFaces = cageOuterFaces(model), step = built.voxel;
    assert.ok(along >= 3, `${name}: ${along} places an edge`);
    assert.deepEqual([edges.length, edgeNormals.length, faces.length, faceNormals.length], [3 * along * outerEdges.length, 3 * outerEdges.length, 3 * outerFaces.length, 3 * outerFaces.length], name);
    const at = (array, i) => [...array.subarray(3 * i, 3 * i + 3)], gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const placed = [], ways = [], middles = [];
    let seen = 0, broken = 0;
    outerEdges.forEach(([a, b], e) => {
      const row = Array.from({ length: along }, (_, i) => at(edges, along * e + i)), has = row.map(place => place.every(Number.isFinite));
      const first = row[0], last = row[along - 1], middle = row[along >> 1];
      assert.ok(a < b);
      // Its ends are its two points' places, each there or not as the point's is.
      assert.deepEqual([first, last], [at(built.points, a), at(built.points, b)], `${name}: edge ${a}/${b} from its lower point's place to its higher point's`);
      row.forEach((place, i) => { if (has[i]) placed.push(...place); else assert.ok(place.every(Number.isNaN), `${name}: edge ${e}, place ${i}`); });
      // The way out at its middle, where the surface has its middle: an edge that lacks other places keeps it.
      assert.equal(at(edgeNormals, e).every(Number.isFinite), has[along >> 1], `${name}: edge ${a}/${b}'s way out`);
      if (!has[along >> 1]) { assert.ok(at(edgeNormals, e).every(Number.isNaN)); return; }
      seen++;
      middles.push(...middle); ways.push(...at(edgeNormals, e));
      if (!has.every(Boolean)) { broken++; return; }
      // Whole: its length along the surface is no less than straight across, and no more than three times it.
      let length = 0; for (let i = 1; i < along; i++) length += gap(row[i], row[i - 1]);
      assert.ok(length >= gap(first, last) * (1 - 1e-6) && length < 3 * gap(first, last) + 4 * step, `${name}: edge ${a}/${b} ${length} long, ${gap(first, last)} across`);
    });
    // (Crossing's branches run into each other: some edges lack places where they do, and keep their middles.)
    assert.equal(broken > 0, name === 'crossing', `${name}: ${broken} edges with a middle and a place missing`);
    let faced = 0;
    outerFaces.forEach((ids, f) => {
      const middle = at(faces, f);
      if (!middle.every(Number.isFinite)) return;
      faced++;
      const corners = ids.map(id => at(built.points, id)).filter(corner => corner.every(Number.isFinite));
      if (corners.length === 4) {
        const reach = Math.max(...corners.flatMap(a => corners.map(b => gap(a, b))));
        // (Nearer each corner than the corners' farthest two are apart, and at none of them.)
        for (const corner of corners) assert.ok(gap(middle, corner) < reach && gap(middle, corner) > .1 * reach, `${name}: face ${ids} middle ${middle}, a corner ${corner}`);
      }
      placed.push(...middle); middles.push(...middle); ways.push(...at(faceNormals, f));
    });
    assert.ok(seen >= .8 * outerEdges.length && faced >= .8 * outerFaces.length, `${name}: ${seen} of ${outerEdges.length} edges, ${faced} of ${outerFaces.length} faces`);
    const off = Math.max(...[...nano.sample(built.grid, new Float32Array(placed))].map(value => Math.abs(value) / step));
    assert.ok(off < 0.01, `${name}: a place ${off} grid steps off the grid's zero`);
    for (let i = 0; i < ways.length; i += 3) assert.ok(Math.abs(Math.hypot(ways[i], ways[i + 1], ways[i + 2]) - 1) < 1e-3, `${name}: a way out of length ${Math.hypot(ways[i], ways[i + 1], ways[i + 2])}`);
    const out = nano.sample(built.grid, new Float32Array(middles.map((value, i) => value + step * ways[i])));
    const inside = nano.sample(built.grid, new Float32Array(middles.map((value, i) => value - step * ways[i])));
    assert.ok(out.every((value, i) => value > 0 && inside[i] < 0), `${name}: a way out that points in`);
  }
});

test('a grid\'s arrays are its own, ready to be transferred, and later builds leave them alone', () => {
  const first = builder.build(cageForm('box')), grid = first.grid.slice(), triangles = first.triangles.slice();
  const points = first.points.slice(), normals = first.normals.slice();
  const arrays = [first.grid, first.triangles, first.points, first.normals, first.parts.edges, first.parts.edgeNormals, first.parts.faces, first.parts.faceNormals];
  for (const array of arrays) assert.ok(array.byteOffset === 0 && array.buffer.byteLength === array.byteLength);
  builder.build(cageForm('horns'));
  const same = (array, kept) => array.every((value, i) => Object.is(value, kept[i]));
  assert.ok(same(first.grid, grid) && same(first.triangles, triangles) && same(first.points, points) && same(first.normals, normals));
  // Sent as the helper sends it: moved, not copied (the helper keeps nothing of it).
  const { port1, port2 } = new MessageChannel();
  port1.postMessage(first, cageTransfers(first));
  assert.equal(arrays.reduce((sum, array) => sum + array.byteLength, 0), 0);
  port1.close(); port2.close();
});

test('the note\'s eleven cages each make a grid, and a cage the lab refuses is refused with its reason', () => {
  const failed = elevenCages(labScripts()).filter(([, model]) => {
    try { return !(builder.build(model).grid.byteLength > 128); } catch { return true; }
  }).map(([name]) => name);
  assert.deepEqual(failed, []);
  // A corner of the Rounded box pulled through its opposite one, the cage not free-form: the lab's own words.
  const box = cageForm('box'), folded = { ...box, verts: box.verts.map((point, id) => id ? point : [1, 1, 1]) };
  assert.throws(() => builder.build(folded), /This cell would fold over\./);
});
