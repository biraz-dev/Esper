import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { differingGrids, dragged, elevenCages, engineFingerprints, extent, flatFingerprint, labFile, labScripts, movablePoint } from './cage-grids.mjs';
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

    // The true pass: the same frame; the engine's sign everywhere (by the sign bit, so a buried -0
    // stays inside); the engine's value to the bit at every node with a neighbour of the other sign
    // among its 26, so every cell the surface crosses keeps its corners; within 4 grid steps the
    // engine's values stay, but where they lie off the true distance (beside the Crossing's crossing
    // branches; on the Twin horns 216 of 117,640 move, near their tips, none by half a step); and
    // values changed beyond.
    const truer = cage.trueGrid();
    assert.deepEqual([truer.frame, truer.origin, truer.spacing, truer.dims], [grid.frame, grid.origin, grid.spacing, grid.dims], file);
    const engineBits = new Uint32Array(grid.values.buffer, grid.values.byteOffset, count);
    const trueBits = new Uint32Array(truer.values.buffer, truer.values.byteOffset, count);
    const [nx, ny, nz] = grid.dims;
    const sideOf = i => engineBits[i] >>> 31;
    const besideSurface = (x, y, z) => {
      const side = sideOf(x + nx * (y + ny * z));
      for (let c = Math.max(z - 1, 0); c <= Math.min(z + 1, nz - 1); c++) for (let b = Math.max(y - 1, 0); b <= Math.min(y + 1, ny - 1); b++) {
        for (let a = Math.max(x - 1, 0); a <= Math.min(x + 1, nx - 1); a++) if (sideOf(a + nx * (b + ny * c)) !== side) return true;
      }
      return false;
    };
    let flipped = 0, movedBeside = 0, near = 0, movedNear = 0, movedFar = 0, changed = 0;
    for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
      const engine = Math.abs(grid.values[i]);
      if (engine <= 4 * grid.spacing) near++;
      if (engineBits[i] === trueBits[i]) continue;
      if (sideOf(i) !== trueBits[i] >>> 31) flipped++;
      if (besideSurface(x, y, z)) movedBeside++;
      if (engine <= 4 * grid.spacing) {
        movedNear++;
        if (Math.abs(engine - Math.abs(truer.values[i])) > 0.5 * grid.spacing) movedFar++;
      } else changed++;
    }
    assert.equal(flipped, 0, `${file}: values changed sign`);
    assert.equal(movedBeside, 0, `${file}: values beside the surface changed`);
    if (file === 'crossing') assert.ok(movedFar > 0, `${file}: no value within 4 grid steps moved beside its crossing branches`);
    else assert.ok(movedNear < 0.005 * near && movedFar === 0, `${file}: ${movedNear} of ${near} values within 4 grid steps moved, ${movedFar} by over half a step`);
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

// The engine's own grids of the eleven cages, settled, dragged (three moves) and settled after: each a
// fingerprint of the grid's frame, first node, spacing, size and every value (cage-grids.mjs), so that no
// value changes unseen. Taken when the engine began to measure to the smooth surface that a cage's flat
// facets stand for (cage/bent.rs, 24 December). Until then they were those of Cage stage 1's engine
// (commit e7e45cc, before a Cage had a Detail). The Crossing's was taken again when the engine began to
// lay a fillet in the hollows where a Cage's own parts pass through each other, and to tell what is
// seen of them from what is buried (cage/fillet.rs, cage/skins.rs, finished on 26 December): of the
// eleven it alone has such a hollow, and the others' must stay as they are whatever becomes of the
// fillets.
const ENGINE_GRIDS = [
  'Rounded box: afe082f4710f2df5 5d493753aff2ec26 8b7c517dd1d3852c',
  'Curled tentacle: c188ff2b2940ae88 62694c891fed1172 16df526c0af1933b',
  'Open handle: cc1ce63347d9d67b 89e6b08aaaec6906 477f11ca1d03ff87',
  'Twin horns: 83d0968a9e2dadac dcf320206c4c35ad 690c378c4931cbf7',
  'Crossing: 17959399e64acaf5 c0489e545db8a09e c0489e545db8a09e',
  'Needle: 55dc6544a34e72b3 117d938ba5c529d1 117d938ba5c529d1',
  'Pinch: 56575ae446dfb4c5 c1ddf7bf21248d48 c1ddf7bf21248d48',
  'Pinched curl: 305779f9151f3ecc 6cda88a22bfcc993 6cda88a22bfcc993',
  'Concave inset: afe082f4710f2df5 611131e39b390afd 48dee63b0e907b27',
  '32-cell arch: 4e05765244ddda39 28c927a5884939b4 e4321d7f5d0a9124',
  '64-cell block: 41104ad8d5729181 6689cb670e386094 91bf5f2fdea0f100',
];
// And those of a cube with every edge creased, whose facets are flat and need no bending: these are
// still the grids that the engine of stage 1 makes.
const FLAT_GRID = 'Creased cube: 0065646516f41365 3f15b0dd384c6af5 3f15b0dd384c6af5';
const unlike = lines => lines.flatMap((line, i) => line === ENGINE_GRIDS[i] ? [] : [line]);

// Seen failing: before the engine took a Detail (set_detail missing); on a module that sets the
// factor only when one is given, so that a build after an Extra fine one stays Extra fine; on the
// engine of stage 1 (the eleven); and on one that bends flat facets too (the cube).
test('at Detail 1 the engine makes the lab\'s own grids to the bit, and a finer Detail does not linger', async () => {
  for (const builds of [{ simd }, { plain }]) {
    const scripts = labScripts(), cage = await loadCageModule(builds, scripts);
    let differ = unlike(engineFingerprints(cage, scripts, 1));
    assert.equal(differ.length, 0, `at Detail 1 these grids are not the lab's own:\n${differ.join('\n')}`);
    assert.equal(flatFingerprint(cage, scripts, 1), FLAT_GRID, 'the grids of a cube with flat sides changed');
    if (!cage.simd) continue;
    differ = unlike(engineFingerprints(cage, scripts, 2));
    assert.equal(differ.length, 11, 'Extra fine makes every grid finer');
    differ = unlike(engineFingerprints(cage, scripts));
    assert.equal(differ.length, 0, `after Extra fine, these grids built unasked are not the lab's own:\n${differ.join('\n')}`);
  }
});

// The least round (CAGE_LEAST_ROUND in src/volume-quality.ts; cage/volume.rs, set_least_round). The module sets it
// before every build. So the Crossing, whose parts pass through each other, has at a Junction blend of 0 and at
// one of half the least round the very grid of a blend of 2.8 of its steps, to the bit: settled at Balanced and
// at a finer Detail, and as it is dragged. A blend well over it is not touched (the fingerprints above hold the
// eleven cages' grids at the lab's blend, the Crossing's among them), and the Rounded box, which meets nothing,
// is the same at any blend.
// The least round is 2.8 steps and no more: a blend of 3.2 steps makes another grid. And the points' places on the
// surface follow what was laid: on the Crossing pressed to a quarter of its height, the same at 0 as at 2.8 steps.
// Seen failing on a module that never sets it (the settled grid at 0 is another: its crease is bare), on one
// that takes it back while a point is dragged (the dragged grid), on ones that set 5 steps, twice the least
// round, or the least round times the Detail (3.2 steps), and on one that places the points by the blend asked
// for (2 of the 52 have no place at 0).
test('no join of a Cage is rounded by less than the least round, whatever Junction blend is asked for', async () => {
  const { CAGE_LEAST_ROUND } = await import(await moduleURL('volume-quality'));
  assert.equal(CAGE_LEAST_ROUND, 2.8);
  for (const builds of [{ simd }, { plain }]) {
    const scripts = labScripts(), cage = await loadCageModule(builds, scripts);
    const same = (a, b) => a.spacing === b.spacing && a.dims.join() === b.dims.join() && Buffer.compare(Buffer.from(a.values.buffer, a.values.byteOffset, a.values.byteLength), Buffer.from(b.values.buffer, b.values.byteOffset, b.values.byteLength)) === 0;
    const crossing = labFile('examples/crossing.esper'), id = movablePoint(scripts, crossing), pixel = extent(crossing) / 340;
    // (So many steps as the engine reckons them, in single precision.)
    const steps = (count, spacing) => Math.fround(Math.fround(count) * spacing);
    for (const detail of [1, 4 / 3]) {
      const settled = blend => { cage.settle({ ...crossing, blend }, detail); return cage.grid(); };
      const bare = settled(0), least = settled(steps(CAGE_LEAST_ROUND, bare.spacing));
      assert.ok(same(bare, least), `settled at Detail ${detail}: a blend of 0 makes another grid than one of the least round`);
      assert.ok(same(settled(steps(.5 * CAGE_LEAST_ROUND, bare.spacing)), least), `settled at Detail ${detail}: half the least round makes another grid`);
      assert.ok(!same(settled(.24), least), 'the lab\'s own blend is wider, and makes another grid');
      assert.ok(!same(settled(steps(3.2, bare.spacing)), least), `settled at Detail ${detail}: a blend of 3.2 steps makes the grid of the least round`);
      const moved = dragged(crossing, id, [0, .02 * extent(crossing), 0]);
      const drawn = blend => { cage.settle({ ...crossing, blend }, detail); assert.equal(cage.preview({ ...moved, blend }, pixel, detail), 'exact'); return cage.grid(); };
      const moving = drawn(0);
      assert.ok(same(moving, drawn(steps(CAGE_LEAST_ROUND, moving.spacing))), `dragged at Detail ${detail}: a blend of 0 makes another grid than one of the least round`);
    }
    const pressed = { ...crossing, verts: crossing.verts.map(([x, y, z]) => [x, y, .25 * z]) };
    const placed = blend => { cage.settle({ ...pressed, blend }); return { grid: cage.grid(), places: cage.surfacePoints() }; };
    const flat = placed(0), round = placed(steps(CAGE_LEAST_ROUND, flat.grid.spacing));
    assert.ok(same(flat.grid, round.grid), 'pressed flat: a blend of 0 makes another grid than one of the least round');
    assert.deepEqual(flat.places, round.places, 'pressed flat: the points\' places on the surface differ');
    assert.ok(flat.places.filter(Boolean).length > 40, 'pressed flat: few points have a place at all');
    const box = blend => { cage.settle({ ...scripts.Cage.box(), blend }); return cage.grid(); };
    assert.ok(same(box(0), box(.24)), 'a form that meets nothing changed with its Junction blend');
  }
});

// A cell of `model` squeezed along `axis` to `thickness` of what it was, about its middle (as the
// census of wild poses squeezes one): a thin part, where the engine's finer spacing for thin parts
// works.
function squeezed(model, cell, axis, thickness) {
  const pinned = new Set(model.pins ?? []), bit = 1 << axis;
  const next = { ...model, verts: model.verts.slice(), freeform: true };
  delete next.frozen;
  const corners = model.cells[cell];
  for (let i = 0; i < 8; i++) {
    if (i & bit) continue;
    const [a, b] = [corners[i], corners[i | bit]];
    const middle = model.verts[a].map((v, k) => (v + model.verts[b][k]) / 2);
    const half = model.verts[b].map((v, k) => (v - model.verts[a][k]) * thickness / 2);
    if (!pinned.has(a)) next.verts[a] = middle.map((v, k) => v - half[k]);
    if (!pinned.has(b)) next.verts[b] = middle.map((v, k) => v + half[k]);
  }
  return next;
}

// Seen failing: before the engine could tell (grid_layout missing); and on a module that scales
// the settled grid's nodes by the factor instead (the Needle at Fine: 216.2 nodes along, not 215).
test('the engine works out the grid a settle makes at each Detail without building it', async () => {
  const scripts = labScripts(), cage = await loadCageModule({ simd }, scripts);
  const poses = elevenCages(scripts).flatMap(([name, model]) => [[name, model],
    [`${name}, a cell squeezed thin`, squeezed(model, 0, 0, 0.04)],
    [`${name}, a point pulled far out`, dragged(model, movablePoint(scripts, model), [0, 2 * extent(model), 0])]]);
  const wrong = [];
  let thin = 0;
  for (const [name, model] of poses) {
    cage.settle(model);
    const told = [1, 4 / 3, 2].map(detail => [detail, cage.layout(detail)]);
    for (const [detail, layout] of told) {
      cage.settle(model, detail);
      const grid = cage.grid(), { spacing, dims, origin, bounds } = layout;
      // (The lab's own step, from the box, divided by the factor: finer still where a part is thin.)
      const size = [0, 1, 2].map(a => bounds[a + 3] - bounds[a]);
      if (spacing < Math.max(Math.max(...size) / 136, Math.cbrt(size[0] * size[1] * size[2]) / 76) / detail * 0.999) thin++;
      const same = spacing === grid.spacing && dims.every((n, a) => n === grid.dims[a]) && origin.every((v, a) => v === grid.origin[a]);
      if (!same) wrong.push(`${name} at ${detail}: told ${dims} by ${spacing} from ${origin}, built ${grid.dims} by ${grid.spacing} from ${grid.origin}`);
      if (!(bounds[0] < bounds[3] && bounds[1] < bounds[4] && bounds[2] < bounds[5])) wrong.push(`${name} at ${detail}: no box (${bounds})`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
  assert.ok(thin > 10, `only ${thin} of these grids took the finer spacing for thin parts`);
});
