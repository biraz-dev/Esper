// Random poses of the eleven cages (scripts/cage-grids.mjs), heavier than the random search's drags (cage-search.mjs):
// big drags, folds, crossings, thin cells, scaled points, jitter, collapsed cells and far spikes. Each is made as
// Esper's editor makes a drag's record (cage-edit.ts movedCage: a new list of points, free-form, the frozen guide
// dropped). Pose `seed` is the same pose on every computer: these are the poses of the census the cage note's next
// round measured (docs/cage-in-esper.md), seed 9 among them, the Concave inset with a point pulled out, whose surface
// reaches furthest past its control points (10.8% of their box's longest side). Used by scripts/cage-guess-box.test.mjs.
import { elevenCages, extent, labScripts } from './cage-grids.mjs';

/** A seeded generator of numbers from 0 to 1 (mulberry32). */
export function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const scripts = labScripts();
/** The eleven cages the poses are drawn from, each as [name, model]. */
export const cages = elevenCages(scripts);

const add = (a, b, k = 1) => a.map((x, i) => x + k * b[i]);
const mean = points => points.reduce((sum, point) => add(sum, point, 1 / points.length), [0, 0, 0]);

function moved(model, changes) {
  const next = { ...model, verts: model.verts.slice(), freeform: true };
  delete next.frozen;
  for (const [id, point] of changes) next.verts[id] = point;
  return next;
}

export const MODES = ['big drag', 'fold', 'crossing', 'thin', 'scale', 'jitter', 'collapse', 'spike'];

/** Pose `seed`: the cage's name, the kind of pose, its record, what was done in words, and the cage's size (the longest
 * side of its control points' box before the pose). `modes` limits the kinds drawn from. */
export function pose(seed, modes = MODES) {
  const r = rng(seed * 7919 + 17), pick = list => list[Math.floor(r() * list.length)];
  const [name, base] = cages[Math.floor(r() * cages.length)];
  const model = structuredClone(base);
  const size = extent(model), pinned = new Set(model.pins ?? []);
  const outside = [...new Set(scripts.Cage.topology(model).surface.flatMap(face => face.ids))].filter(id => !pinned.has(id));
  const free = model.verts.map((_, id) => id).filter(id => !pinned.has(id));
  const mode = pick(modes);
  const dir = () => { const v = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]; const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  let record, words;
  if (mode === 'big drag') {
    const count = 1 + Math.floor(r() * 4), changes = new Map();
    for (let i = 0; i < count; i++) { const id = pick(outside); changes.set(id, add(changes.get(id) ?? model.verts[id], dir(), size * (0.1 + r() * 0.5))); }
    record = moved(model, changes); words = `${count} points moved up to ${(0.6 * size).toFixed(2)}`;
  } else if (mode === 'fold') {
    // A corner of a cell taken through the cell's middle, so that the cell turns inside out.
    const cell = pick(model.cells), corner = pick(cell.filter(id => !pinned.has(id)));
    if (corner === undefined) return pose(seed + 100000, modes);
    const middle = mean(cell.map(id => model.verts[id])), k = 1.3 + r() * 1.2;
    record = moved(model, [[corner, add(model.verts[corner], add(middle, model.verts[corner], -1), k)]]);
    words = `corner ${corner} through its cell's middle (x${k.toFixed(2)})`;
  } else if (mode === 'crossing') {
    // A point on the outside taken to another part of the outside, far from it, and a little past.
    const id = pick(outside), from = model.verts[id];
    const far = outside.filter(other => other !== id).sort((a, b) => Math.hypot(...add(model.verts[b], from, -1)) - Math.hypot(...add(model.verts[a], from, -1)));
    const target = far[Math.floor(r() * Math.min(4, far.length))];
    const to = add(model.verts[target], add(model.verts[target], from, -1), 0.1 + r() * 0.3);
    record = moved(model, [[id, to]]); words = `point ${id} taken past point ${target}`;
  } else if (mode === 'thin') {
    // A cell squeezed to a few hundredths of its thickness, along one of its axes.
    const cell = pick(model.cells), axis = Math.floor(r() * 3), bit = 1 << axis, t = 0.01 + r() * 0.08;
    const changes = new Map();
    for (let i = 0; i < 8; i++) {
      if (i & bit) continue;
      const a = cell[i], b = cell[i | bit], m = mean([model.verts[a], model.verts[b]]);
      const half = add(model.verts[b], model.verts[a], -1).map(x => x * t / 2);
      if (!pinned.has(a)) changes.set(a, add(m, half, -1));
      if (!pinned.has(b)) changes.set(b, add(m, half));
    }
    record = moved(model, changes); words = `a cell squeezed to ${t.toFixed(3)} of its thickness`;
  } else if (mode === 'scale') {
    const count = 2 + Math.floor(r() * 8), ids = [...new Set(Array.from({ length: count }, () => pick(free)))];
    const centre = mean(ids.map(id => model.verts[id])), k = r() < 0.5 ? 0.05 + r() * 0.4 : 1.5 + r() * 1.5;
    record = moved(model, ids.map(id => [id, add(centre, add(model.verts[id], centre, -1), k)])); words = `${ids.length} points scaled x${k.toFixed(2)}`;
  } else if (mode === 'jitter') {
    const k = 0.05 + r() * 0.15;
    record = moved(model, free.map(id => [id, add(model.verts[id], dir(), size * k * r())])); words = `every point jittered up to ${k.toFixed(2)} of its size`;
  } else if (mode === 'collapse') {
    // The free corners of one cell all brought within a hair of its middle.
    const cell = pick(model.cells), middle = mean(cell.map(id => model.verts[id])), k = r() * 0.02;
    record = moved(model, cell.filter(id => !pinned.has(id)).map(id => [id, add(middle, add(model.verts[id], middle, -1), k)]));
    words = `a cell collapsed to x${k.toFixed(3)}`;
  } else {
    const id = pick(outside), k = 2 + r() * 10;
    record = moved(model, [[id, add(model.verts[id], dir(), size * k)]]); words = `point ${id} pulled ${k.toFixed(1)} times the cage's size away`;
  }
  return { seed, name, mode, record, words, size };
}
