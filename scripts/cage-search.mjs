// The random search for Cages through the page's export path (docs/cage-in-esper.md: stage 1, and item F of stage
// 1c). Random Cages: the eleven cages of the lab's tests (its starting forms and examples among them), posed, each
// scene's made by scripts/cage-search-kit.mjs. Stage 1's search (CAGE_SEARCH_REACH unset): one to three points on the
// outside moved, each by at most 8% of the cage's size along each axis, every scene at Balanced. Stage 1c's
// (CAGE_SEARCH_REACH=0.5, say: half the cage's size): even scenes move one to four points by at most that share, odd
// ones take the census's wild pose of their number (folds, crossings, thin and collapsed cells, spikes:
// scripts/cage-poses.mjs), and each scene is made at a level the page allows it (the Inspector's refusal,
// cageDetailRefusal, on the engine's own layout), at random among them. A cage the engine refuses is counted and
// skipped. Each scene does one thing to its Cage, in turn: blends it with a shape, cuts it hard or soft, shells it
// (within its band, or deeper), bends it by a Field, or slices it with the page's own Slice (the cut tools' code, run by
// scripts/slice-kit.mjs). Each scene is exported at every Detail as Export STL makes it and run through Mesh Master's
// print check (a sliced form's solids each by itself), beside the same scene with the Cage replaced by its own To SDF
// mesh (its surface converted as To SDF converts an imported mesh; in stage 1c's search at To SDF's level of the same
// name, or the finest To SDF allows below it). A Slice is checked at sample points against the form before it, as the
// slice search checks it (scripts/slice-apart-search.test.mjs, "together"): nothing inside lost, nothing outside
// changed, bit for bit, nothing allowed for noise.
// Each scene's Cage export is also held to its To SDF mesh's by volume (within CAGE_SEARCH_TOLERANCE, 1% unset), so that
// a Cage made at the wrong size is found as well as one that does not print (CAGE_SEARCH_PLANT=small makes every
// Cage's grid 1% small: every scene should then be found); and the export's coarsening (how much coarser than its grid
// the mesher took it) is held to the Inspector's note for its level (about so many samples across; none where there is
// no note).
// It is no test: run it when Cages, the mesher or the export change (after npm run wasm), as
//   node scripts/cage-search.mjs <first scene> <last scene>
// with, besides the settings above, CAGE_SEARCH_DETAIL=extra-fine (say) to make every scene at that level, or the
// finest the page allows it below; CAGE_SEARCH_DETAILS=1 (say) to export at those Details alone; and
// CAGE_SEARCH_ONLY=sliced (say) for only the scenes that do that.
// One line a scene as it goes (the Cage's verdict at each Detail beside its To SDF mesh's), then the counts, split by
// how folded each scene's cage is (sound, folded as saved, folded by the drag), every scene that fails with the Cage
// where it passes with its To SDF mesh, every Slice that lost or changed a sample, every volume apart and every note
// the export does not keep to.
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles, printReady, shellsOf, taken, volumeOf, openEdges } from './slice-export-kit.mjs';
import { page, wasm, sdfJobObjects, volumeFieldAt, instantiateVolumeKernel, createVolumeKernel } from './slice-kit.mjs';
import { elevenCages, labScripts } from './cage-grids.mjs';
import { rng } from './cage-poses.mjs';
import { foldOf, levelFor, plantedSmall, searchScenes } from './cage-search-kit.mjs';
import { cageLab } from '../src/generated/cage-scripts.js';

const [from, to] = [Number(process.argv[2] ?? 1), Number(process.argv[3] ?? 14)];
const setting = name => process.env[`CAGE_SEARCH_${name}`];
const reach = setting('REACH') === undefined ? undefined : Number(setting('REACH'));
if (reach !== undefined && !(reach > 0)) throw new Error(`CAGE_SEARCH_REACH is a share of the cage's size: ${setting('REACH')}`);
const details = (setting('DETAILS') ?? '1,2,3,4').split(',').map(Number);
if (!details.every(detail => [1, 2, 3, 4].includes(detail))) throw new Error(`CAGE_SEARCH_DETAILS names Details 1 to 4: ${setting('DETAILS')}`);
const tolerance = Number(setting('TOLERANCE') ?? .01), plant = setting('PLANT');
if (plant !== undefined && plant !== 'small') throw new Error(`CAGE_SEARCH_PLANT plants 'small' alone: ${plant}`);
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { createCageBuilder } = await load('cage-build');
const { newCageMesh, setCageDetail } = await load('cage-record');
const { setCageGridMaker, cagesSettled, cageBuilt } = await load('cage-volumes');
const { cageDetailShown } = await load('cage-detail');
const { CAGE_DETAIL_LEVELS, volumeDetailSettings, volumeDetailRefusal, VOLUME_DETAIL_PRESETS } = await load('volume-quality');
const { defaultVolumeSettings, volumeAllowanceMB } = await load('volume-types');
const { sdfFormParts, NEW_SDF } = await load('sdf');
const held = setting('DETAIL');
if (held !== undefined && !CAGE_DETAIL_LEVELS.some(level => level.id === held)) throw new Error(`CAGE_SEARCH_DETAIL names no level: ${held}`);

const scripts = labScripts(), cages = elevenCages(scripts), sceneOf = searchScenes(scripts, cages, reach);
const maker = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
setCageGridMaker(plant ? { build: async (...ask) => plantedSmall(await maker.build(...ask)) } : maker);
const nano = createVolumeKernel(await instantiateVolumeKernel(generated('sphere.wasm')));
const material = new THREE.MeshMatcapMaterial();
const fieldOf = (objects, points) => {
  const models = sdfFormParts(objects);
  return volumeFieldAt(wasm, nano, { objects: sdfJobObjects(models, objects), quality: 'export', settings: { resolution: 1, decimation: 0 } }, points, 0);
};
const bits = values => new Uint32Array(values.buffer, values.byteOffset, values.length);
/** What keeps the Cage's own surface (its grid's triangles, cage-build.ts) from being read as a closed mesh, as
 * read_mesh in rust/src/volume.rs reads one (every volume job of a Cage reads it): edges not walked once each way, and
 * triangles whose corners make no area (their cross product nothing, in float64 from their float32 corners). */
function unread(triangles) {
  let flat = 0;
  for (let t = 0; t < triangles.length / 9; t++) {
    const at = (k, axis) => triangles[t * 9 + k * 3 + axis], u = [0, 1, 2].map(axis => at(1, axis) - at(0, axis)), v = [0, 1, 2].map(axis => at(2, axis) - at(0, axis));
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (!(n[0] * n[0] + n[1] * n[1] + n[2] * n[2] > 0)) flat++;
  }
  const open = openEdges(triangles);
  return open || flat ? `${open} open edges, ${flat} triangles with no area` : '';
}
// (A sliced form's pieces are written as two solids that touch at the cut, each to be print ready by itself, as a
// slicer takes them apart: scripts/slice-two-solids.test.mjs. Each solid is judged by itself.)
function judged(triangles, apart) {
  if (!apart) return printReady(triangles);
  const verdicts = shellsOf(triangles).map(faces => printReady(taken(triangles, faces))), failing = verdicts.findIndex(verdict => !verdict.passes);
  return failing < 0 ? { passes: true, said: 'print ready', solids: verdicts.length } : { passes: false, said: `solid ${failing + 1} of ${verdicts.length}: ${verdicts[failing].said}`, solids: verdicts.length };
}
/** The To SDF mesh's settings for a surface `longest` across of `triangles` triangles: stage 1's (To SDF's own on an
 * import, Balanced), or in stage 1c's search the level of the Cage's name, the finest To SDF allows below it where it
 * refuses that one (`extent`: the surface's size along each axis). */
function convertedSettings(longest, extent, triangles, level) {
  const own = { ...defaultVolumeSettings(longest), memoryLimitMB: volumeAllowanceMB(triangles, 0) };
  if (!level) return { settings: own, id: 'balanced' };
  const index = VOLUME_DETAIL_PRESETS.findIndex(preset => preset.id === level.id);
  const id = VOLUME_DETAIL_PRESETS.slice(0, index + 1).reverse().find(preset => preset.id !== 'fast' && !volumeDetailRefusal(extent, preset.id, own))?.id ?? 'balanced';
  return { settings: volumeDetailSettings(longest, id, own), id };
}
const CLASSES = ['sound', 'folded as saved', 'folded by the drag'];
const totals = { scenes: 0, 'scenes refused by the cage engine': 0, exports: 0, 'slice samples': 0 }, faults = [];
const byClass = Object.fromEntries(CLASSES.map(name => [name, { scenes: 0, 'Cage exports print ready': 0, 'Cage exports not print ready': 0,
  'To SDF exports print ready': 0, 'To SDF exports not print ready': 0, newly: [], both: [], mended: [], apart: [], open: [] }]));
const notes = [], planted = { found: [], 'not found': [] }, spread = [], times = {};
const count = (key, by = 1) => { totals[key] = (totals[key] ?? 0) + by; };
const started = Date.now(), only = setting('ONLY');
for (let seed = from; seed <= to; seed++) {
  const scene = sceneOf(seed), probe = newCageMesh(scene.record, material, 'white'), began = Date.now();
  // (CAGE_SEARCH_ONLY=sliced, say: only the scenes that do that.)
  if (only && scene.thing !== only) continue;
  const fold = foldOf(scripts, scene.base, scene.record), named = `${scene.name}, ${scene.how}, ${scene.thing}`;
  let refused = await cagesSettled([probe]);
  if (refused.length) { count('scenes refused by the cage engine'); console.log(`scene ${seed}: ${named} (${fold}), refused: ${refused[0]}`); continue; }
  // Its level: stage 1's search makes every scene at Balanced; stage 1c's, at random among those the page allows it.
  let level;
  if (reach !== undefined || held !== undefined) {
    const sizes = cageBuilt(probe).sizes;
    if (!sizes) throw new Error(`scene ${seed}: its settled grid gives no sizes at the levels`);
    const chosen = levelFor(seed, sizes, held);
    if (!chosen.level) { count('scenes the page allows no level'); console.log(`scene ${seed}: ${named} (${fold}), no level allowed`); continue; }
    level = chosen.level;
    setCageDetail(probe, level.id);
    refused = await cagesSettled([probe]);
    if (refused.length) { count('scenes refused by the cage engine'); console.log(`scene ${seed}: ${named} (${fold}) at ${level.label}, refused: ${refused[0]}`); continue; }
  }
  const built = cageBuilt(probe), bounds = new THREE.Box3(new THREE.Vector3(...built.bounds.slice(0, 3)), new THREE.Vector3(...built.bounds.slice(3)));
  const label = level?.label ?? 'Balanced';
  // The Inspector's note for its level: so many samples across, where it exports coarser than it shows.
  const note = cageDetailShown([probe]).note, told = note?.startsWith(`${label} shows more on screen than it exports`) ? Number(/about (\d+) samples across/.exec(note)?.[1]) : undefined;
  const longest = Math.max(...[0, 1, 2].map(axis => built.bounds[axis + 3] - built.bounds[axis]));
  // Its own To SDF mesh: its surface as To SDF converts an imported mesh (volume-conversion.ts), one geometry for the scene.
  const surface = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(built.triangles.slice(), 3));
  surface.computeBoundingBox();
  const own = surface.boundingBox.getSize(new THREE.Vector3());
  const { settings, id: convertedAt } = convertedSettings(Math.max(own.x, own.y, own.z), own.toArray(), built.triangles.length / 9, level);
  const converted = () => {
    const mesh = new THREE.Mesh(surface, material);
    mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, volume: { ...settings }, sdf: { ...NEW_SDF } };
    return mesh;
  };
  count('scenes'); count(`scenes ${scene.thing}`); byClass[fold].scenes++;
  const open = unread(built.triangles);
  if (open) byClass[fold].open.push(`scene ${seed} (${named}; ${level?.label ?? 'Balanced'}): ${open}`);
  if (level) count(`scenes at ${level.label}`);
  const versions = { Cage: () => { const mesh = newCageMesh(scene.record, material, 'white'); if (level) setCageDetail(mesh, level.id); return mesh; }, 'To SDF': converted };
  const verdicts = {}, volumes = {}, coarsened = [], said = [];
  for (const [which, stand] of Object.entries(versions)) {
    verdicts[which] = []; volumes[which] = [];
    for (const resolution of details) {
      const objects = scene.made(stand(), bounds, built.band);
      if (scene.thing === 'sliced') {
        const whole = new THREE.Box3();
        for (const mesh of sdfFormParts(objects)) whole.union(bounds.clone().applyMatrix4(mesh.matrixWorld));
        const view = page(objects), [a, b] = scene.line(whole), cut = () => {
          const before = objects.length;
          view.cut(view.pixel(a.x, a.y), view.pixel(b.x, b.y));
          // (A cut that missed the form would pass every check here: what it did is said, and counted.)
          const pieces = objects.length - before;
          count(`slices adding ${pieces} object${pieces === 1 ? '' : 's'}`);
          if (resolution === details[0]) said.push(`${which}: the Slice added ${pieces} (${view.reports.at(-1)})`);
        };
        if (resolution !== details[0]) cut();
        else {
          const r = rng(seed * 31 + (which === 'Cage' ? 1 : 2)), total = 3000, points = new Float32Array(total * 3), size = whole.getSize(new THREE.Vector3());
          for (let i = 0; i < total; i++) for (let axis = 0; axis < 3; axis++) points[i * 3 + axis] = whole.min.getComponent(axis) + (r() * 1.2 - .1) * size.getComponent(axis);
          // (A field the volume jobs cannot read, its Cage's surface not closed, say, is said and counted; the Slice
          // is still made and exported.)
          const read = () => { try { return fieldOf(objects, points); } catch (error) { said.push(`${which}: its field could not be read (${error?.message ?? error})`); } };
          const before = read();
          cut();
          const after = before && read();
          if (!after) count('slices whose field could not be read');
          else {
            const b0 = bits(before), b1 = bits(after);
            let lost = 0, changed = 0, inside = 0;
            for (let i = 0; i < total; i++) {
              if (before[i] < 0) { inside++; if (!(after[i] < 0)) lost++; }
              else if (b0[i] !== b1[i]) changed++;
            }
            count('slice samples', total); count('slice samples inside the form', inside);
            said.push(`${which} sliced (${view.reports.at(-1)?.split(' · ')[0]}): ${inside} of ${total} samples inside, ${lost} lost, ${changed} outside changed`);
            if (lost || changed) faults.push(`scene ${seed} (${scene.name}, ${which}): ${lost} samples lost, ${changed} outside changed`);
          }
        }
      }
      let verdict, volume;
      try {
        const exported = await exportedSTL(objects, [], { resolution }), triangles = stlTriangles(exported.stl);
        verdict = judged(triangles, scene.thing === 'sliced');
        volume = volumeOf(triangles);
        if (which === 'Cage') coarsened.push(Math.max(1, ...exported.coarser));
      } catch (error) {
        verdict = { passes: false, said: `export stopped: ${error?.message ?? error}` };
        if (which === 'Cage') coarsened.push(undefined);
      }
      count('exports'); verdicts[which].push(verdict); volumes[which].push(volume);
    }
  }
  // The volumes, Cage beside To SDF, at each Detail both exported at.
  const ratios = details.map((_, i) => volumes.Cage[i] > 0 && volumes['To SDF'][i] > 0 ? volumes.Cage[i] / volumes['To SDF'][i] - 1 : undefined);
  const furthest = ratios.reduce((most, ratio) => ratio === undefined || Math.abs(ratio) <= Math.abs(most ?? 0) ? most : ratio, undefined);
  if (furthest !== undefined) spread.push(Math.abs(furthest));
  const apart = furthest !== undefined && Math.abs(furthest) > tolerance;
  const where = `scene ${seed} (${named}; ${label}${level && built.factor !== level.factor ? `, built at factor ${built.factor}` : ''})`;
  if (apart) byClass[fold].apart.push(`${where}: the Cage's volume ${(furthest * 100).toFixed(2)}% from its To SDF mesh's (${convertedAt})`);
  if (plant) (apart ? planted.found : planted['not found']).push(`${where}: ${furthest === undefined ? 'no volume' : `${(furthest * 100).toFixed(2)}%`}`);
  // The export's coarsening against the note: so many samples across, or none coarser.
  const most = Math.max(1, ...coarsened.filter(Number.isFinite)), across = Math.round(longest / (built.voxel * most));
  if (told !== undefined ? told !== across : most > 1 + 1e-9) {
    notes.push(`${where}: ${told !== undefined ? `the note says about ${told} samples across` : 'no note'}, the export took it ${+most.toFixed(3)}x coarser (${across} across)`);
  }
  const seconds = (Date.now() - began) / 1000;
  (times[label] ??= []).push(seconds);
  const line = which => verdicts[which].map((v, i) => `D${details[i]} ${v.passes ? 'ok' : v.said}${v.solids ? ` (${v.solids} solids)` : ''}`).join(', ');
  // (With the memory the run holds, as a run its memory limit stops is tried again with less.)
  const memory = Math.round(process.memoryUsage().rss / 2 ** 20), shown = c => c === undefined ? '-' : +c.toFixed(3);
  console.log(`scene ${seed} (${seconds.toFixed(1)} s, ${Math.round((Date.now() - started) / 1000)} s in all, ${memory} MB held): ${named} (${fold}) at ${label}`
    + `${level && built.factor !== level.factor ? ` built at factor ${built.factor}` : ''}, coarsened ${coarsened.map(shown).join('/')}${told !== undefined ? ` (note: about ${told} across)` : ''}`
    + `${open ? ` · its own surface: ${open}` : ''} · Cage: ${line('Cage')} · To SDF (${convertedAt}): ${line('To SDF')} · volume ${furthest === undefined ? '-' : `${(furthest * 100).toFixed(2)}%`}${said.length ? ` · ${said.join('; ')}` : ''}`);
  for (let i = 0; i < details.length; i++) {
    const [c, s] = [verdicts.Cage[i], verdicts['To SDF'][i]], at = `${where} at Detail ${details[i]}, coarsened ${shown(coarsened[i])}`;
    if (!c.passes && s.passes) byClass[fold].newly.push(`${at}: ${c.said}`);
    if (!c.passes && !s.passes) byClass[fold].both.push(`${at}: Cage ${c.said}; To SDF ${s.said}`);
    if (c.passes && !s.passes) byClass[fold].mended.push(`${at}: To SDF ${s.said}`);
    byClass[fold][c.passes ? 'Cage exports print ready' : 'Cage exports not print ready']++;
    byClass[fold][s.passes ? 'To SDF exports print ready' : 'To SDF exports not print ready']++;
  }
}
const sorted = spread.sort((a, b) => a - b), at = share => sorted.length ? +(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] * 100).toFixed(3) : undefined;
const time = Object.fromEntries(Object.entries(times).map(([name, list]) => { const s = list.sort((a, b) => a - b); return [name, { scenes: s.length, median: +s[Math.floor(s.length / 2)].toFixed(1), longest: +s.at(-1).toFixed(1) }]; }));
const split = key => Object.fromEntries(CLASSES.map(name => [name, byClass[name][key]]));
console.log(JSON.stringify({ totals, 'by fold': Object.fromEntries(CLASSES.map(name => [name, Object.fromEntries(Object.entries(byClass[name]).map(([key, value]) => [key, Array.isArray(value) ? value.length : value]))])),
  'Cage surfaces not closed (every volume job of the Cage stops, its To SDF mesh\'s too)': split('open'),
  'newly failing (the Cage fails where its To SDF mesh passes)': split('newly'), 'failing with both': split('both'), 'passing with the Cage only': split('mended'),
  [`volumes over ${tolerance * 100}% apart`]: split('apart'), 'volume apart, % (median, ninth decile, most)': [at(.5), at(.9), at(1)],
  'coarsened otherwise than the note says': notes, 'Slice faults': faults, ...(plant ? { 'planted fault': planted } : {}),
  'seconds a scene, by level': time, seconds: Math.round((Date.now() - started) / 1000) }, null, 1));
