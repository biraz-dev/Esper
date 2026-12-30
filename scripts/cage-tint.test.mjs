import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hand } from './cage-hand.mjs';
import { load } from './load-typescript.mjs';

// A soft selection's gradient where the reach goes along the cage (src/cage-tint.ts, docs/soft-selection.md): spread
// over the clay's own skin and read from a grid, on forms the engine itself makes. Each check below is of clay on
// show, and says how much it judged.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const THREE = await import('three');
const { createCageBuilder } = await load('cage-build'), { cageLinks, cageOuterEdges, cageOuterFaces } = await load('cage-parts'), { newCageMesh } = await load('cage-record');
const { softAlong, softWeight, SOFT_CURVES } = await load('cage-soft'), { cageTintGrid, skinGrid } = await load('cage-tint');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageBuilt } = await load('cage-volumes'), { CAGE_MM_PER_UNIT: MM } = await load('grid-shape');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** What the display reads at a place of the world, as it filters a texture; beyond the sides, the edge's own. */
function read({ data, dims, rows }, at) {
  const p = [0, 1, 2].map(k => (rows[4 * k] * at[0] + rows[4 * k + 1] * at[1] + rows[4 * k + 2] * at[2] + rows[4 * k + 3]) * dims[k] - .5), low = p.map(Math.floor), held = (value, k) => Math.min(dims[k] - 1, Math.max(0, value));
  let sum = 0;
  for (let c = 0; c < 8; c++) {
    const o = [c & 1, c >> 1 & 1, c >> 2], share = o.reduce((all, one, k) => all * (one ? p[k] - low[k] : 1 - p[k] + low[k]), 1);
    sum += share * data[held(low[0] + o[0], 0) + dims[0] * (held(low[1] + o[1], 1) + dims[1] * held(low[2] + o[2], 2))] / 255;
  }
  return sum;
}
const tinted = (grid, at, curve) => softWeight(Math.min(1, 2 * read(grid, at)), 1, curve);
/** A Cage of `record` with its form made, `run` on it: its mesh, the clay's places in the world, and its gradient. */
async function withCage(record, run, pose = () => {}) {
  const mesh = newCageMesh(structuredClone(record), new THREE.MeshBasicMaterial(), 'white'); pose(mesh); mesh.updateMatrixWorld(true);
  setCageGridMaker({ build: (model, pixel) => builder.build(model, pixel) }, () => cageShown(mesh));
  try {
    cageShown(mesh); await cagesSettled([mesh]);
    const built = cageBuilt(mesh), world = (list, i) => new THREE.Vector3(list[i], list[i + 1], list[i + 2]).applyMatrix4(mesh.matrixWorld).toArray(), clay = [];
    for (let i = 0; i < built.triangles.length; i += 9) clay.push(world(built.triangles, i));
    const places = record.verts.map((_, id) => world(built.points, 3 * id));
    await run({ mesh, built, clay, places, tint: (weights, reach, curve) => cageTintGrid(mesh, places.map((at, id) => ({ at, weight: weights[id] })), reach, curve) });
  } finally { clearCageGrids(); }
}

test('the skin the helper sends: a chart for each outer face, its corners by the cage\'s own points, each where that point shows', async () => {
  // (A Loop cut and an Inset hold the form from before them (`frozen`), whose own patches are numbered otherwise.)
  const plain = hand(3).record, loop = builder.edit(plain, { kind: 'loop', edge: [...cageOuterEdges(plain)[0]], at: .5 }).model, inset = builder.edit(plain, { kind: 'inset', faces: [cageOuterFaces(plain)[0]] }).model;
  assert.ok(loop.frozen && inset.frozen);
  for (const [name, record] of Object.entries({ plain, loop, inset })) await withCage(record, ({ built }) => {
    const { side, at, charts, corners } = built.skin, faces = cageOuterFaces(record);
    assert.deepEqual([charts.length, corners.length], [side * side * faces.length, 4 * faces.length]);
    assert.ok(at.every(Number.isFinite));
    const apart = (i, j) => Math.hypot(...[0, 1, 2].map(axis => at[3 * i + axis] - at[3 * j + axis]));
    faces.forEach((ids, f) => {
      assert.deepEqual([...corners.subarray(4 * f, 4 * f + 4)].sort((a, b) => a - b), [...ids].sort((a, b) => a - b), `${name}, face ${f}`);
      [0, side - 1, side * (side - 1), side * side - 1].forEach((i, k) => {
        const place = charts[side * side * f + i], id = corners[4 * f + k];
        assert.ok(Math.hypot(...[0, 1, 2].map(axis => at[3 * place + axis] - built.points[3 * id + axis])) < .1 * MM, `${name}, face ${f}, corner ${k}`);
      });
      for (let i = 0; i < side * side; i++) if (i % side < side - 1) assert.ok(apart(charts[side * side * f + i], charts[side * side * f + i + 1]) < .3 * MM, `${name}, face ${f}: a chart with no leap in it`);
    });
  });
});

test('a finger is tinted evenly from its tip down, and the finger beside it not at all, however near', async () => {
  // (A twentieth of a finger's width apart: less than a step of the grid.)
  for (const gap of [.5, .05]) {
    const { record, at } = hand(5, gap), tip = at.left.at(-1), links = cageLinks(record), pose = mesh => { mesh.position.set(12, -5, 3); mesh.rotation.set(.4, .7, -.2); mesh.scale.multiplyScalar(1.3); };
    await withCage(record, ({ mesh, clay, places, tint }) => {
      const reach = 4 * places[at.left[1][0]].reduce((sum, v, k) => sum + (v - places[at.left[2][0]][k]) ** 2, 0) ** .5;
      const back = mesh.matrixWorld.clone().invert(), own = p => new THREE.Vector3(...p).applyMatrix4(back).toArray().map(v => v / MM), split = 1 + gap / 2;
      for (const curve of SOFT_CURVES) {
        const weights = softAlong(places, links, tip.map(id => ({ a: places[id], b: places[id], weight: 1, ends: [id, id] })), reach, curve), grid = tint(weights, reach, curve);
        let beside = 0, down = 0;
        const bands = new Map();
        for (const p of clay) {
          const [x, y] = own(p), w = tinted(grid, p, curve);
          if (y < 1.6) continue;
          if (x > split + .08) { assert.ok(w < .02, `${curve}, gap ${gap}: the other finger tinted ${w.toFixed(3)} at ${x.toFixed(2)}, ${y.toFixed(2)}`); beside++; }
          // (But for the side that looks at the other finger, where the two may share a node.)
          else if (x < split - .5) { const band = Math.floor(y * 4); (bands.get(band) ?? bands.set(band, []).get(band)).push(w); down++; }
        }
        assert.ok(beside > 200 && down > 200, `${beside} and ${down} places judged`);
        // Round the finger the tint is one, and it never brightens on the way down.
        let above = Infinity;
        for (const [band, all] of [...bands].sort((a, b) => b[0] - a[0])) {
          const mean = all.reduce((sum, w) => sum + w, 0) / all.length;
          assert.ok(mean <= above + .01, `${curve}: brighter at ${band / 4}`); above = mean;
        }
        assert.ok(bands.get(Math.max(...bands.keys())).every(w => w > .8), `${curve}: the tip itself is tinted whole`);
      }
    }, pose);
  }
});

test('the same grid while nothing changes; another for another weight, reach, falloff or place; none with no form or other points', async () => {
  const { record, at } = hand(3), links = cageLinks(record);
  await withCage(record, ({ mesh, places, tint }) => {
    const weights = softAlong(places, links, at.left.at(-1).map(id => ({ a: places[id], b: places[id], weight: 1, ends: [id, id] })), 30, 'smooth'), first = tint(weights, 30, 'smooth');
    assert.ok(first.data.length === first.dims[0] * first.dims[1] * first.dims[2] && first.rows.length === 12);
    assert.equal(tint(weights, 30, 'smooth'), first);
    assert.notEqual(tint(weights.map(w => w / 2), 30, 'smooth'), first); assert.notEqual(tint(weights, 31, 'smooth'), first); assert.notEqual(tint(weights, 30, 'sharp'), first);
    const again = tint(weights, 30, 'smooth'); mesh.position.x += 1; mesh.updateMatrixWorld(true); assert.notEqual(tint(weights, 30, 'smooth'), again);
    assert.equal(cageTintGrid(mesh, [], 30, 'smooth'), null);
    // The nodes at the sides are told nothing, so nothing beyond them is tinted.
    const { data, dims: [w, h, d] } = again;
    for (let k = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (i % (w - 1) === 0 || j % (h - 1) === 0 || k % (d - 1) === 0) assert.equal(data[i + w * (j + h * k)], 255);
  });
  const bare = newCageMesh(record, new THREE.MeshBasicMaterial(), 'white');
  assert.equal(cageTintGrid(bare, record.verts.map(at => ({ at, weight: 1 })), 1, 'smooth'), null);
  assert.equal(skinGrid({ side: 2, at: new Float32Array(12), charts: new Uint32Array([0, 1, 2, 3]), corners: new Int32Array([0, 1, 2, 3]) }, [0, 0, 0, 0]), null, 'a form with no size');
});
