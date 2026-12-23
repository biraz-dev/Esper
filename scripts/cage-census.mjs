// A census of a Cage's true distances (cage/true_distance.rs) on wild poses: the eleven cages of the lab's tests,
// settled and in a short drag's preview, and random poses of them heavier than stage 1's search tried (big drags,
// folds, crossings, thin and collapsed cells, scaled points, jitter, far spikes: scripts/cage-poses.mjs, which the
// search's stage 1c scenes share), each made as Esper's editor makes a drag's record. For each case and each engine given, the grid's nodes are held to the distance to the engine's own surface
// (its exported triangles, the form the mesher makes):
//   ghosts: nodes reading under a quarter of a grid step, with no node of the other sign beside them, more than 3 steps
//     from the surface (a sheet read as a surface: a blend would add clay to nothing, the display would draw it);
//   gross: sampled nodes (every 37th within 20 steps, more than 2 steps from the surface) reading under half the
//     distance;
//   beyond the bounds of cage/true_distance_tests.rs (over 1.07 times the distance at 4 to 8 steps, 1.06 at 8 to 13),
//     the furthest over at 4 to 13 steps, how many over 1.1 at 2 to 4 steps and under 0.9 at 4 to 13;
//   moved: nodes whose sign changed, or whose value changed at a corner of a cell the surface crosses (the surface
//     itself moved); and band: values within 4 steps changed;
//   the pass's time (the true grid asked of the module, the median, ninth decile and longest).
// It is no test: run it when the pass changes (after npm run wasm), as
//   node scripts/cage-census.mjs <first seed> <last seed> [name=engine.wasm ...]
// with seed 0 or below for the eleven cages settled and dragged as well, and engines to compare beside the built
// cage.wasm (an older build, say). Each case is settled at Balanced, or at the Detail CAGE_CENSUS_DETAIL names (fine or
// extra-fine); a drag's preview stays at the level the page drags at (volume-quality.ts CAGE_DRAG_DETAIL). One line for
// each case where an engine finds a ghost, a gross reading or a moved surface (every case with CAGE_CENSUS_ALL=1), then
// each engine's counts.
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { distances } from './cage-walls.mjs';
import { elevenCages, labScripts, extent, movablePoint, dragged } from './cage-grids.mjs';
import { censusPoses } from './cage-poses.mjs';
import { cageLab } from '../src/generated/cage-scripts.js';

const [first, last] = [Number(process.argv[2] ?? 0), Number(process.argv[3] ?? 300)];
const engines = [['built', new URL('../src/generated/cage.wasm', import.meta.url)],
  ...process.argv.slice(4).map(arg => { const at = arg.indexOf('='); return [arg.slice(0, at), arg.slice(at + 1)]; })];
const { loadCageModule } = await load('cage-module');
const { CAGE_DETAIL_LEVELS, CAGE_DRAG_DETAIL } = await load('volume-quality');
const levelOf = id => CAGE_DETAIL_LEVELS.find(level => level.id === id);
const level = levelOf(process.env.CAGE_CENSUS_DETAIL ?? 'balanced');
if (!level) throw new Error(`CAGE_CENSUS_DETAIL names no Detail: ${process.env.CAGE_CENSUS_DETAIL}`);
const dragFactor = (CAGE_DRAG_DETAIL ? levelOf(CAGE_DRAG_DETAIL) : level).factor;
const scripts = labScripts(), cages = elevenCages(scripts);

const pose = censusPoses(scripts, cages);

const cases = [];
if (first <= 0) {
  for (const [name, model] of cages) {
    cases.push([`${name} settled`, cage => cage.settle(model, level.factor)]);
    const id = movablePoint(scripts, model), size = extent(model);
    let next = model;
    for (let step = 0; step < 3; step++) next = dragged(next, id, [0, 0.01 * size, 0]);
    cases.push([`${name} dragged`, cage => cage.preview(next, size / 300, dragFactor)]);
  }
}
for (let seed = Math.max(first, 1); seed <= last; seed++) {
  const [name, mode, record] = pose(seed);
  cases.push([`seed ${seed}, ${name}, ${mode}`, cage => cage.settle(record, level.factor)]);
}

/** What `values` (a true grid's) read against the engine's grid `grid` and its surface `triangles` (cage units). */
function census(grid, values, triangles) {
  const h = grid.spacing, [nx, ny, nz] = grid.dims, origin = [0, 1, 2].map(a => grid.frame[a] + grid.origin[a]);
  const engineBits = new Uint32Array(grid.values.buffer, grid.values.byteOffset, grid.values.length);
  const bits = new Uint32Array(values.buffer, values.byteOffset, values.length);
  const side = i => engineBits[i] >>> 31;
  const besideOther = (i, j, k, of) => {
    for (let c = Math.max(k - 1, 0); c <= Math.min(k + 1, nz - 1); c++) for (let b = Math.max(j - 1, 0); b <= Math.min(j + 1, ny - 1); b++) {
      for (let a = Math.max(i - 1, 0); a <= Math.min(i + 1, nx - 1); a++) if (of(a + nx * (b + ny * c))) return true;
    }
    return false;
  };
  const found = { ghosts: 0, gross: 0, sampled: 0, over: 0, furthest: 0, over2to4: 0, under: 0, moved: 0, band: 0 };
  // Nodes to measure: every node reading under a quarter step with no node of the other sign beside it (a ghost if
  // more than 3 steps from the surface), and every 37th node within 20 steps.
  const ghostCandidates = [], samples = [];
  let n = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const at = i + nx * (j + ny * k), v = values[at];
    if (engineBits[at] !== bits[at]) {
      if (side(at) !== bits[at] >>> 31 || besideOther(i, j, k, o => side(o) !== side(at))) found.moved++;
      else if (Math.abs(grid.values[at]) <= 4 * h) found.band++;
    }
    if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) continue;
    if (Math.abs(v) < 0.25 * h) {
      const inside = bits[at] >>> 31;
      if (!besideOther(i, j, k, o => bits[o] >>> 31 !== inside)) ghostCandidates.push(at);
    }
    if (++n % 37 === 0 && Math.abs(v) < 20 * h) samples.push(at);
  }
  const point = at => { const i = at % nx, j = Math.floor(at / nx) % ny, k = Math.floor(at / (nx * ny)); return [origin[0] + i * h, origin[1] + j * h, origin[2] + k * h]; };
  const measured = list => distances(triangles, Float64Array.from(list.flatMap(point)), Infinity);
  measured(ghostCandidates).forEach(d => { if (d > 3 * h) found.ghosts++; });
  const exact = measured(samples);
  samples.forEach((at, s) => {
    const d = exact[s];
    if (!(d > 2 * h) || !Number.isFinite(d)) return;
    found.sampled++;
    const ratio = Math.abs(values[at]) / d;
    if (ratio < 0.5) found.gross++;
    if ((d >= 4 * h && d < 8 * h && ratio > 1.07) || (d >= 8 * h && d < 13 * h && ratio > 1.06)) found.over++;
    if (d >= 4 * h && d < 13 * h) { found.furthest = Math.max(found.furthest, ratio); if (ratio < 0.9) found.under++; }
    if (d < 4 * h && ratio > 1.1) found.over2to4++;
  });
  return found;
}

const totals = Object.fromEntries(engines.map(([name]) => [name, { cases: 0, refused: 0, ghosts: 0, withGhosts: 0, gross: 0, sampled: 0,
  over: 0, withOver: 0, furthest: 0, over2to4: 0, under: 0, moved: 0, band: 0, ms: [] }]));
const modules = {};
for (const [name, path] of engines) modules[name] = await loadCageModule({ simd: readFileSync(path) }, cageLab());
for (const [label, build] of cases) {
  const said = [];
  for (const [name, path] of engines) {
    const total = totals[name];
    total.cases++;
    let grid, values, triangles, ms;
    try {
      build(modules[name]);
      grid = modules[name].grid();
      const started = performance.now();
      values = modules[name].trueGrid().values;
      ms = performance.now() - started;
      triangles = modules[name].surface();
    } catch {
      total.refused++;
      modules[name] = await loadCageModule({ simd: readFileSync(path) }, cageLab());
      said.push(`${name} refused`);
      continue;
    }
    const found = census(grid, values, triangles);
    total.ms.push(ms);
    for (const key of ['ghosts', 'gross', 'sampled', 'over', 'over2to4', 'under', 'moved', 'band']) total[key] += found[key];
    if (found.ghosts) total.withGhosts++;
    if (found.over) total.withOver++;
    total.furthest = Math.max(total.furthest, found.furthest);
    if (found.ghosts || found.gross || found.moved || process.env.CAGE_CENSUS_ALL) said.push(`${name} ${JSON.stringify({ ...found, furthest: +found.furthest.toFixed(3), ms: +ms.toFixed(1) })}`);
  }
  if (said.length) console.log(`${label}: ${said.join('; ')}`);
}
console.log(`At ${level.label}:`);
for (const [name, total] of Object.entries(totals)) {
  const ms = total.ms.sort((a, b) => a - b), at = f => ms[Math.min(ms.length - 1, Math.floor(f * ms.length))]?.toFixed(1);
  console.log(`${name}: ${JSON.stringify({ ...total, furthest: +total.furthest.toFixed(3), ms: { median: at(0.5), p90: at(0.9), max: at(1) } })}`);
}
