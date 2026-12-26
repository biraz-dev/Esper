// The cage lab's shared scripts, the eleven cages of the cage note (docs/cage-in-esper.md,
// section 9), a drag made as the lab's editor makes it, and a fingerprint of the grids one build
// of the cage engine makes of them, for comparing builds to the bit. Used by
// scripts/cage-module.test.mjs and scripts/cage-lab-tests.mjs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const lab = name => readFileSync(new URL(`../cage/${name}`, import.meta.url), 'utf8');

/** A fresh set of the lab's shared scripts: each holds one engine at a time. */
export function labScripts() {
  return vm.runInNewContext(['cage.js', 'subdivision.js', 'surface-cage.js', 'junction-blend.js'].map(lab).join('\n;\n')
    + '\n;({ Cage, Subdivision, SurfaceCage, JunctionBlend })');
}

/** One of the lab's example files, as its model. */
export const labFile = path => JSON.parse(lab(path)).model;

// A tube of `count` cells along a half circle.
function arch(count) {
  const verts = [], cells = [];
  for (let i = 0; i <= count; i++) {
    const a = Math.PI * i / count, c = Math.cos(a), s = Math.sin(a), r = 0.3;
    for (let v = 0; v < 4; v++) {
      const u = v & 1 ? r : -r, w = v & 2 ? r : -r;
      verts.push([c * 1.6 - c * u, s * 1.6 - s * u, w]);
    }
    if (i) cells.push(Array.from({ length: 8 }, (_, k) => 4 * (i - 1) + k));
  }
  return { verts, cells, creases: {}, blend: 0.24 };
}
// An n by n by n block of cells, as wide as the Rounded box.
function block(n) {
  const id = (x, y, z) => x + (n + 1) * (y + (n + 1) * z), verts = [], cells = [];
  for (let z = 0; z <= n; z++) for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++)
    verts.push([x, y, z].map(v => -0.72 + 1.44 * v / n));
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
    cells.push(Array.from({ length: 8 }, (_, i) => id(x + (i & 1), y + (i >> 1 & 1), z + (i >> 2 & 1))));
  return { verts, cells, creases: {}, blend: 0.24 };
}

/** The eleven cages, each as [name, model]. */
export function elevenCages({ Cage }) {
  return [
    ['Rounded box', Cage.box()], ['Curled tentacle', Cage.curl()],
    ['Open handle', labFile('examples/open-handle.esper')], ['Twin horns', labFile('examples/twin-horns.esper')],
    ['Crossing', labFile('examples/crossing.esper')], ['Needle', labFile('examples/needle.esper')],
    ['Pinch', labFile('examples/pinch.esper')], ['Pinched curl', labFile('examples/pinched-curl.esper')],
    ['Concave inset', labFile('review/concave-inset-after.esper')], ['32-cell arch', arch(32)], ['64-cell block', block(4)],
  ];
}

/** The longest side of the box around a cage's control points. */
export const extent = model => Math.max(...[0, 1, 2].map(a =>
  Math.max(...model.verts.map(p => p[a])) - Math.min(...model.verts.map(p => p[a]))));

/** The first control point on the cage's outside that the lab lets you drag: one not pinned. */
export function movablePoint({ Cage }, model) {
  const pinned = new Set(model.pins ?? []);
  return Cage.topology(model).surface.flatMap(face => face.ids).find(id => !pinned.has(id));
}

/**
 * The cage with control point `id` moved by `offset`, made as the lab's editor makes it while a
 * point is dragged (cage/editor.js, reshape, with its drag limits off, as Esper keeps them): a
 * new list of points, folds allowed (freeform), and a frozen guide dropped, so that the move shows.
 */
export function dragged(model, id, offset) {
  const candidate = { ...model, verts: model.verts.slice() };
  delete candidate.frozen;
  candidate.verts[id] = model.verts[id].map((v, a) => v + offset[a]);
  candidate.freeform = true;
  return candidate;
}

const hash = grid => createHash('sha256').update(JSON.stringify([grid.frame, grid.origin, grid.spacing, grid.dims]))
  .update(new Uint8Array(grid.values.buffer, grid.values.byteOffset, grid.values.byteLength)).digest('hex').slice(0, 16);

/**
 * For each of the eleven cages, one line naming it and fingerprinting its grids as `cage` (a
 * module from src/cage-module.ts) makes them: settled, while a point on its outside is dragged
 * (three moves, each built as the lab builds it while dragging), and settled after the drag,
 * each with the engine's own values and with the true-distance pass.
 */
export function gridFingerprints(cage, scripts) {
  return elevenCages(scripts).map(([name, model]) => {
    const both = () => `${hash(cage.grid())} ${hash(cage.trueGrid())}`;
    cage.settle(model);
    const settled = both();
    const id = movablePoint(scripts, model), size = extent(model);
    let moved = model, kind;
    for (let step = 0; step < 3; step++) {
      moved = dragged(moved, id, [0, 0.01 * size, 0]);
      kind = cage.preview(moved, size / 300);
    }
    const moving = both();
    cage.settle(moved);
    return `${name}: settled ${settled}, ${kind} ${moving}, settled after ${both()}`;
  });
}

// One line: `name`, and the engine's own grids of `model` as `cage` makes them, settled, while it is
// dragged (three times `move`) and settled after, built at the Detail in `at`, if one is.
function engineFingerprint(cage, name, model, move, at) {
  cage.settle(model, ...at);
  const settled = hash(cage.grid()), size = extent(model);
  let moved = model;
  for (let step = 0; step < 3; step++) {
    moved = move(moved, 0.01 * size);
    cage.preview(moved, size / 300, ...at);
  }
  const moving = hash(cage.grid());
  cage.settle(moved, ...at);
  return `${name}: ${settled} ${moving} ${hash(cage.grid())}`;
}

/**
 * For each of the eleven cages, one line fingerprinting the engine's own grids (without the
 * true-distance pass) as `gridFingerprints` makes them: settled, dragged and settled after, each
 * built at Detail `detail` (src/cage-module.ts) where one is given, and as the module builds
 * unasked where not.
 */
export function engineFingerprints(cage, scripts, detail) {
  return elevenCages(scripts).map(([name, model]) => {
    const id = movablePoint(scripts, model);
    return engineFingerprint(cage, name, model, (from, by) => dragged(from, id, [0, by, 0]), detail === undefined ? [] : [detail]);
  });
}

/**
 * The same line of a cube with every edge creased, its lid drawn up by the drag: all its facets are
 * flat, settled and dragged, so that the engine has none to bend (cage/bent.rs).
 */
export function flatFingerprint(cage, { Cage }, detail) {
  const cube = Cage.box();
  for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) if (!(a & bit)) cube.creases[`${a}/${a | bit}`] = 1;
  const lid = [4, 5, 6, 7], drawUp = (from, by) => lid.reduce((model, id) => dragged(model, id, [0, 0, by]), from);
  return engineFingerprint(cage, 'Creased cube', cube, drawUp, detail === undefined ? [] : [detail]);
}

/**
 * The lab's own builds of the engine, from its page (cage/index.html, which cage/build.py makes
 * with the engine's project parts): SIMD under the id "kernel", plain under "kernel-portable".
 */
export function labKernels(page = lab('index.html')) {
  const kernel = id => Buffer.from(page.match(new RegExp(`id="${id}"[^>]*>([^<]+)<`))[1], 'base64');
  return { simd: kernel('kernel'), plain: kernel('kernel-portable') };
}

/**
 * The lines of `gridFingerprints` on which two builds of the engine differ, each given as the
 * argument `loadCageModule` takes (src/cage-module.ts), as the first build's line and the
 * second's; none when they give the same grids to the bit on all eleven cages.
 */
export async function differingGrids(loadCageModule, first, second) {
  const lines = [];
  for (const builds of [first, second]) {
    const scripts = labScripts();
    lines.push(gridFingerprints(await loadCageModule(builds, scripts), scripts));
  }
  const [a, b] = lines;
  if (a.length !== 11 || b.length !== 11) return [`${a.length} and ${b.length} cages, not 11`];
  return a.flatMap((line, i) => line === b[i] ? [] : [`${line}\n  against ${b[i]}`]);
}
