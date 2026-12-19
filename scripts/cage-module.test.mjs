import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { differingGrids, dragged, extent, labFile, labScripts, movablePoint } from './cage-grids.mjs';
import { moduleURL } from './load-typescript.mjs';

// The cage engine's entry module (src/cage-module.ts) driven as Esper's cage helper will drive it,
// on the builds `npm run wasm` makes, with the lab's own scripts and example files.
//
// Seen failing: before src/cage-module.ts existed; and on six wrong modules, each run in a scratch
// copy: one that leaves out the frame (the cage far from zero), one that reads the grid's origin
// a node off (the places lie 1.7 grid steps off the surface), one that reads the places by number
// in the order the surface's faces meet the points (the places stray from their own points), one
// that takes the lab's material anchors for the places (Crossing's buried points gain places 3.9
// grid steps inside the form),
// one that returns the engine's memory instead of a copy of the values (a grid read before the
// drag changes), and one that takes the quicker preview where branches touch (Crossing's drag).
// (Giving each point the chart point of the same number is no fault: the lab's subdivision keeps
// each control point's number for its own corner.)
const built = name => {
  try {
    return readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
  } catch {
    throw new Error(`src/generated/${name} is missing: run npm run wasm first.`);
  }
};
const simd = built('cage.wasm'), plain = built('cage-plain.wasm');
const { loadCageModule } = await import(await moduleURL('cage-module'));

// The grid's value at p, read between nodes as the engine reads it (trilinear).
function sample(grid, p) {
  const [nx, ny] = grid.dims;
  const at = [0, 1, 2].map(a => (p[a] - grid.frame[a] - grid.origin[a]) / grid.spacing);
  const corner = at.map((v, a) => Math.min(Math.max(Math.floor(v), 0), grid.dims[a] - 2));
  const t = at.map((v, a) => v - corner[a]);
  let value = 0;
  for (let k = 0; k < 8; k++) {
    const x = corner[0] + (k & 1), y = corner[1] + (k >> 1 & 1), z = corner[2] + (k >> 2 & 1);
    const weight = (k & 1 ? t[0] : 1 - t[0]) * (k & 2 ? t[1] : 1 - t[1]) * (k & 4 ? t[2] : 1 - t[2]);
    value += weight * grid.values[x + nx * (y + ny * z)];
  }
  return value;
}

// Each corner's own point on the cage's subdivision surface (its chart point), worked out by a
// set of the lab's scripts with an engine of its own, as cage/surface-cage.js picks its charts
// for a cage with no frozen guide (as these are).
async function chartPoints() {
  const scripts = labScripts();
  const engine = (await WebAssembly.instantiate(plain, {})).instance.exports;
  scripts.Cage.setKernel(engine);
  scripts.Subdivision.setKernel(engine);
  return model => {
    const top = scripts.Cage.topology(model);
    const { n, grids, vertices } = scripts.Subdivision.samples(scripts.Cage.pack(model, top)).guide;
    const corners = [0, n, (n + 1) * (n + 1) - 1, n * (n + 1)], at = new Map();
    top.surface.forEach((face, f) => corners.forEach((corner, side) => at.set(face.ids[side], vertices[grids[f][corner]])));
    return at;
  };
}

// The control points on the cage's outer faces, against their places on the surface as the module
// gives them and the grid as the module reads it: how far the farthest place lies off the grid's
// surface, in grid steps; how many places lie nearer another control point than their own; how
// many points have no place; and how many of those have their chart point outside the form.
function places(cage, grid, scripts, model, charts) {
  const outer = new Set(scripts.Cage.topology(model).surface.flatMap(face => face.ids));
  const points = cage.surfacePoints(), chart = charts(model);
  const length = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  let off = 0, strayed = 0, missing = 0, notBuried = 0;
  for (const id of outer) {
    const p = points[id];
    if (!p) {
      missing++;
      if (!(sample(grid, chart.get(id)) < 0)) notBuried++;
      continue;
    }
    off = Math.max(off, Math.abs(sample(grid, p)) / grid.spacing);
    const own = length(p, model.verts[id]);
    if (model.verts.some(q => length(p, q) < own)) strayed++;
  }
  return { off, strayed, missing, notBuried };
}

// A place lies off the surface by less than this many grid steps (measured: at most 0.001, the
// engine's own tolerance when it seats a point, on the eleven cages settled and dragged). A grid
// misread by a node reads about a step there.
const ON_SURFACE = 0.01;

// Whether two lists of values are the same to the bit.
function sameBits(a, b) {
  if (a.length !== b.length) return false;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length), y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

test('the cage module builds, drags and reads two of the lab examples as the lab does', async () => {
  const scripts = labScripts(), charts = await chartPoints();
  const cage = await loadCageModule({ simd, plain }, scripts);
  assert.equal(cage.simd, true, 'Node runs WebAssembly SIMD, so the SIMD build is the one started');
  // Crossing's branches touch, so its drag builds exactly; Twin horns takes the lab's quicker
  // preview. Crossing's branches run into each other, so a few of its points have no place on the
  // surface (5 of its 52, measured, their chart points 3.3 to 3.9 grid steps inside the form).
  for (const [file, drag, buried] of [['crossing', 'exact', true], ['twin-horns', 'preview', false]]) {
    const model = labFile(`examples/${file}.esper`);
    cage.settle(model);
    const grid = cage.grid();
    const count = grid.dims[0] * grid.dims[1] * grid.dims[2];
    assert.equal(grid.values.length, count, file);
    assert.ok(grid.spacing > 0, file);
    assert.deepEqual(grid.frame, [0, 0, 0], `${file}: a cage near zero needs no frame of its own`);
    let finite = 0, inside = 0;
    for (const v of grid.values) {
      if (Number.isFinite(v)) finite++;
      if (v < 0) inside++;
    }
    assert.equal(finite, count, `${file}: every value is a number`);
    assert.ok(inside > 0.01 * count, `${file}: ${inside} nodes inside`);

    // The frame, origin and spacing: the control points' places sit on the grid's surface, each
    // nearest its own control point, and a point has no place only where its part of the surface
    // lies inside the form.
    const settled = places(cage, grid, scripts, model, charts);
    assert.ok(settled.off < ON_SURFACE, `${file}: a control point's place lies ${settled.off} grid steps off the surface`);
    assert.equal(settled.strayed, 0, `${file}: places nearer another control point than their own`);
    assert.equal(settled.missing > 0, buried, `${file}: ${settled.missing} points with no place`);
    assert.equal(settled.notBuried, 0, `${file}: a point with no place whose part of the surface is outside`);

    // The true pass: the same frame, the engine's values within 4 grid steps to the bit, the
    // engine's sign everywhere, and values changed beyond.
    const truer = cage.trueGrid();
    assert.deepEqual([truer.frame, truer.origin, truer.spacing, truer.dims], [grid.frame, grid.origin, grid.spacing, grid.dims], file);
    const engineBits = new Uint32Array(grid.values.buffer, grid.values.byteOffset, count);
    const trueBits = new Uint32Array(truer.values.buffer, truer.values.byteOffset, count);
    let movedNear = 0, flipped = 0, changed = 0;
    for (let i = 0; i < count; i++) {
      const same = engineBits[i] === trueBits[i];
      if (Math.abs(grid.values[i]) <= 4 * grid.spacing) {
        if (!same) movedNear++;
      } else {
        if (!same) changed++;
        if (Math.sign(grid.values[i]) !== Math.sign(truer.values[i])) flipped++;
      }
    }
    assert.equal(movedNear, 0, `${file}: values within 4 grid steps changed`);
    assert.equal(flipped, 0, `${file}: values changed sign`);
    assert.ok(changed > 0.1 * count, `${file}: only ${changed} values changed`);

    // A short drag of a point on the outside, made and built as the lab makes and builds it, which
    // leaves the grid read before as it was; the settled grid of the dragged cage; then the first
    // cage settled again, which gives the first grid to the bit.
    const kept = grid.values.slice();
    const id = movablePoint(scripts, model), size = extent(model);
    let moved = model;
    for (let step = 0; step < 3; step++) {
      moved = dragged(moved, id, [0, 0.01 * size, 0]);
      assert.equal(cage.preview(moved, size / 300), drag, file);
    }
    assert.equal(sameBits(grid.values, kept), true, `${file}: a grid read before the drag changed with its builds`);
    const moving = cage.grid();
    assert.equal(sameBits(moving.values, kept), false, `${file}: the drag left the grid as it was`);
    const whileDragged = places(cage, moving, scripts, moved, charts);
    assert.ok(whileDragged.off < ON_SURFACE && !whileDragged.strayed && !whileDragged.notBuried,
      `${file}: dragged, ${JSON.stringify(whileDragged)}`);
    cage.settle(moved);
    const after = cage.grid();
    assert.equal(after.values.length, after.dims[0] * after.dims[1] * after.dims[2], file);
    cage.settle(model);
    assert.equal(sameBits(cage.grid().values, kept), true, `${file}: settled again, the grid differs`);
  }
});

test('a cage far from zero keeps its grid and its surface points together', async () => {
  const scripts = labScripts(), charts = await chartPoints();
  const cage = await loadCageModule({ simd, plain }, scripts);
  const far = labFile('examples/twin-horns.esper');
  far.verts = far.verts.map(([x, y, z]) => [x + 40960, y - 20480, z + 10240]);
  cage.settle(far);
  const grid = cage.grid();
  assert.ok(grid.frame[0] > 40000 && grid.frame[1] < -20000 && grid.frame[2] > 10000, `the frame is ${grid.frame}`);
  const near = places(cage, grid, scripts, far, charts);
  assert.equal(near.missing, 0);
  assert.equal(near.strayed, 0);
  assert.ok(near.off < ON_SURFACE, `a control point's place lies ${near.off} grid steps off the surface`);
});

test('the SIMD and plain builds give the same grids to the bit on the eleven cages', async () => {
  const fromPlain = await loadCageModule({ plain }, labScripts());
  assert.equal(fromPlain.simd, false, 'given only the plain build, the module starts it');
  const differ = await differingGrids(loadCageModule, { simd }, { plain });
  assert.equal(differ.length, 0, `SIMD and plain differ:\n${differ.join('\n')}`);
});
