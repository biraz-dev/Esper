// Wild poses of the eleven cages of the lab's tests (scripts/cage-grids.mjs), heavier than a mild drag: big drags,
// folds, crossings, thin and collapsed cells, scaled points, jitter and far spikes, each made as Esper's editor makes a
// drag's record. The census of a Cage's true distances (scripts/cage-census.mjs) runs them, and so does the random
// search (scripts/cage-search.mjs), so that a pose the census names is the same in both.
import { extent } from './cage-grids.mjs';

/** A seeded random number source (mulberry32). */
export function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const add = (a, b, k = 1) => a.map((x, i) => x + k * b[i]);
const mean = points => points.reduce((s, p) => add(s, p, 1 / points.length), [0, 0, 0]);
/** `model` with the points in `changes` moved, as a drag leaves it: freeform, its frozen guide dropped. */
function moved(model, changes) {
  const next = { ...model, verts: model.verts.slice(), freeform: true };
  delete next.frozen;
  for (const [id, point] of changes) next.verts[id] = point;
  return next;
}

/** The census's poses of `cages` (elevenCages, with the lab's `scripts`): pose(seed) is [the cage's name, how it was
 * moved, its record]. */
export function censusPoses(scripts, cages) {
  /** Pose `seed`: a random cage of the eleven and a random way of moving it. */
  return function pose(seed) {
    const r = rng(seed * 7919 + 17), pick = list => list[Math.floor(r() * list.length)];
    const [name, base] = cages[Math.floor(r() * cages.length)];
    const model = structuredClone(base);
    const size = extent(model), pinned = new Set(model.pins ?? []);
    const outside = [...new Set(scripts.Cage.topology(model).surface.flatMap(face => face.ids))].filter(id => !pinned.has(id));
    const free = model.verts.map((_, id) => id).filter(id => !pinned.has(id));
    const dir = () => { const v = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]; const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
    const mode = pick(['big drag', 'fold', 'crossing', 'thin', 'scale', 'jitter', 'collapse', 'spike']);
    if (mode === 'big drag') {
      const count = 1 + Math.floor(r() * 4), changes = new Map();
      for (let i = 0; i < count; i++) { const id = pick(outside); changes.set(id, add(changes.get(id) ?? model.verts[id], dir(), size * (0.1 + r() * 0.5))); }
      return [name, mode, moved(model, changes)];
    }
    if (mode === 'fold') {
      // A corner of a cell taken through the cell's middle, so that the cell turns inside out.
      const cell = pick(model.cells), corner = pick(cell.filter(id => !pinned.has(id)));
      if (corner === undefined) return pose(seed + 100000);
      const middle = mean(cell.map(id => model.verts[id])), k = 1.3 + r() * 1.2;
      return [name, mode, moved(model, [[corner, add(model.verts[corner], add(middle, model.verts[corner], -1), k)]])];
    }
    if (mode === 'crossing') {
      // A point on the outside taken to another part of the outside, far from it, and a little past.
      const id = pick(outside), from = model.verts[id];
      const far = outside.filter(o => o !== id).sort((a, b) => Math.hypot(...add(model.verts[b], from, -1)) - Math.hypot(...add(model.verts[a], from, -1)));
      const target = far[Math.floor(r() * Math.min(4, far.length))];
      return [name, mode, moved(model, [[id, add(model.verts[target], add(model.verts[target], from, -1), 0.1 + r() * 0.3)]])];
    }
    if (mode === 'thin') {
      // A cell squeezed to a few hundredths of its thickness, along one of its axes.
      const cell = pick(model.cells), bit = 1 << Math.floor(r() * 3), t = 0.01 + r() * 0.08, changes = new Map();
      for (let i = 0; i < 8; i++) {
        if (i & bit) continue;
        const a = cell[i], b = cell[i | bit], m = mean([model.verts[a], model.verts[b]]), half = add(model.verts[b], model.verts[a], -1).map(x => x * t / 2);
        if (!pinned.has(a)) changes.set(a, add(m, half, -1));
        if (!pinned.has(b)) changes.set(b, add(m, half));
      }
      return [name, mode, moved(model, changes)];
    }
    if (mode === 'scale') {
      const count = 2 + Math.floor(r() * 8), ids = [...new Set(Array.from({ length: count }, () => pick(free)))];
      const centre = mean(ids.map(id => model.verts[id])), k = r() < 0.5 ? 0.05 + r() * 0.4 : 1.5 + r() * 1.5;
      return [name, mode, moved(model, ids.map(id => [id, add(centre, add(model.verts[id], centre, -1), k)]))];
    }
    if (mode === 'jitter') {
      const k = 0.05 + r() * 0.15;
      return [name, mode, moved(model, free.map(id => [id, add(model.verts[id], dir(), size * k * r())]))];
    }
    if (mode === 'collapse') {
      // The free corners of one cell all brought within a hair of its middle.
      const cell = pick(model.cells), middle = mean(cell.map(id => model.verts[id])), k = r() * 0.02;
      return [name, mode, moved(model, cell.filter(id => !pinned.has(id)).map(id => [id, add(middle, add(model.verts[id], middle, -1), k)]))];
    }
    const id = pick(outside), k = 2 + r() * 10;
    return [name, 'spike', moved(model, [[id, add(model.verts[id], dir(), size * k)]])];
  };
}
