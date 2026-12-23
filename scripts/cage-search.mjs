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
// Each scene's Cage is also exported alone (at the scene's turn and size, nothing done to it, at the first Detail
// asked), run through the print check, and held by volume to its own surface (the engine's triangles, at the scene's
// size), within CAGE_SEARCH_TOLERANCE (1% unset), so that a Cage made at the wrong size is found as well as one that
// does not print; and each scene's export is held by volume to the same scene's with its To SDF mesh, a yardstick
// that converts a thin form up to 5% small, and that a Field bends from the same surface (the export bends the Cage's
// surface and converts it again, not reading its grid): each volume apart says which yardstick it was held to.
// CAGE_SEARCH_PLANT=small makes every Cage's grid 1% small where it stands, its nodes kept on the lattice a Cage alone
// is exported on (cage-search-kit.mjs plantedSmall), and exports each Cage alone first unplanted, then planted: the
// plant is found where it made the Cage alone more than the tolerance smaller beside its own surface, which every
// scene whose Cage alone exports should show. The coarsening of the Cage alone (how much coarser than its grid the
// mesher took it, and whether for memory or for the mesher's cells) is held to the Inspector's note for its level,
// reckoned for the Cage alone (about so many samples across; none where there is no note); a scene's own coarsening
// is said, not held to it.
// Shapes fold in the order of their ids, which three.js draws from Math.random: each scene's are drawn from its own
// number, the same in every run (scripts/cage-search-kit.mjs idsOf), and a scene that fails the print check is made
// again with CAGE_SEARCH_DRAWS sets of ids in all (4 unset; 1 for none again), and how many of them fail is said.
// It is no test: run it when Cages, the mesher or the export change (after npm run wasm), as
//   node scripts/cage-search.mjs <first scene> <last scene>
// or with a list of scenes (162,211,239, say) for the first; with, besides the settings above,
// CAGE_SEARCH_FOLD=sound to draw every scene sound (each cage sound as saved, its points moved again until the lab's
// check finds it sound); CAGE_SEARCH_DETAIL=extra-fine (say) to make every scene at that level, or the finest the page
// allows it below; CAGE_SEARCH_DETAILS=1 (say) to export at those Details alone; and CAGE_SEARCH_ONLY=sliced (say) for
// only the scenes that do that. (CAGE_SEARCH_REACH=0.08 is not stage 1's search: only unset repeats it.)
// One line a scene as it goes (the Cage alone, then the Cage's verdict at each Detail beside its To SDF mesh's), then
// the counts, split by how folded each scene's cage is (sound, folded as saved, folded by the drag) and by cage, every
// scene that fails with the Cage where it passes with its To SDF mesh, every Slice that lost or changed a sample, every
// volume apart and every note the Cage alone does not keep to.
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles, printReady, shellsOf, taken, volumeOf, openEdges } from './slice-export-kit.mjs';
import { page, wasm, sdfJobObjects, volumeFieldAt, instantiateVolumeKernel, createVolumeKernel } from './slice-kit.mjs';
import { elevenCages, labScripts } from './cage-grids.mjs';
import { rng } from './cage-poses.mjs';
import { foldOf, idsOf, levelFor, plantFound, plantedSmall, refusalWords, searchScenes, volumeChecks, withIds } from './cage-search-kit.mjs';
import { cageLab } from '../src/generated/cage-scripts.js';

const [from, to] = [Number(process.argv[2] ?? 1), Number(process.argv[3] ?? 14)];
const seeds = process.argv[2]?.includes(',') ? process.argv[2].split(',').map(Number) : Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
if (!seeds.every(Number.isInteger)) throw new Error(`scenes are numbered: ${process.argv.slice(2).join(' ')}`);
const setting = name => process.env[`CAGE_SEARCH_${name}`];
const reach = setting('REACH') === undefined ? undefined : Number(setting('REACH'));
if (reach !== undefined && !(reach > 0)) throw new Error(`CAGE_SEARCH_REACH is a share of the cage's size: ${setting('REACH')}`);
const details = (setting('DETAILS') ?? '1,2,3,4').split(',').map(Number);
if (!details.every(detail => [1, 2, 3, 4].includes(detail))) throw new Error(`CAGE_SEARCH_DETAILS names Details 1 to 4: ${setting('DETAILS')}`);
const tolerance = Number(setting('TOLERANCE') ?? .01), plant = setting('PLANT'), fold = setting('FOLD'), draws = Number(setting('DRAWS') ?? 4);
if (plant !== undefined && plant !== 'small') throw new Error(`CAGE_SEARCH_PLANT plants 'small' alone: ${plant}`);
if (!(Number.isInteger(draws) && draws >= 1)) throw new Error(`CAGE_SEARCH_DRAWS is how many sets of ids a failing scene is made with: ${setting('DRAWS')}`);
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { createCageBuilder } = await load('cage-build');
const { newCageMesh, setCageDetail } = await load('cage-record');
const { setCageGridMaker, cagesSettled, cageBuilt, clearCageGrids } = await load('cage-volumes');
const { cageDetailShown } = await load('cage-detail');
const { CAGE_DETAIL_LEVELS, volumeDetailSettings, volumeDetailRefusal, VOLUME_DETAIL_PRESETS } = await load('volume-quality');
const { defaultVolumeSettings, volumeAllowanceMB } = await load('volume-types');
const { sdfFormParts, NEW_SDF } = await load('sdf');
const held = setting('DETAIL');
if (held !== undefined && !CAGE_DETAIL_LEVELS.some(level => level.id === held)) throw new Error(`CAGE_SEARCH_DETAIL names no level: ${held}`);

const scripts = labScripts(), cages = elevenCages(scripts), sceneOf = searchScenes(scripts, cages, reach, { fold });
const maker = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
// (Planting, each Cage's grid is made planted while `planting` is set: unset, the Cage alone is exported as it is first.)
let planting = false;
setCageGridMaker(plant ? { build: async (...ask) => { const built = await maker.build(...ask); return planting ? plantedSmall(built) : built; } } : maker);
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
  'To SDF exports print ready': 0, 'To SDF exports not print ready': 0, 'Cages alone not print ready': 0, newly: [], both: [], mended: [], alone: [],
  apart: [], 'apart alone': [], open: [] }]));
const byCage = {}, notes = [], coarsenedInScene = [], planted = { found: [], 'not found': [] }, spread = { scene: [], alone: [] }, times = {};
const count = (key, by = 1) => { totals[key] = (totals[key] ?? 0) + by; };
const percent = ratio => ratio === undefined ? '-' : `${(ratio * 100).toFixed(2)}%`;
// (Coarsened, and for what: memory or the mesher's cells, rust/src/volume.ts's ladder; '-' where the export stopped.)
const shown = (c, why) => c === undefined ? '-' : `${+c.toFixed(3)}${c > 1 + 1e-9 && why ? ` for ${why}` : ''}`;
const started = Date.now(), only = setting('ONLY');
/** The export of `objects` at Detail `resolution`: its verdict (`apart`: a sliced form's solids each by itself), its
 * volume, and how much coarser than asked its most coarsened job was meshed, and why. */
async function exported(objects, resolution, apart) {
  try {
    const made = await exportedSTL(objects, [], { resolution }), triangles = stlTriangles(made.stl);
    const most = Math.max(1, ...made.coarser), job = made.coarser.indexOf(most);
    return { verdict: judged(triangles, apart), volume: volumeOf(triangles), coarsened: most, why: job < 0 ? undefined : made.coarsenedFor?.[job] ?? undefined };
  } catch (error) {
    return { verdict: { passes: false, said: `export stopped: ${error?.message ?? error}` } };
  }
}
for (const seed of seeds) {
  const scene = sceneOf(seed), began = Date.now();
  let probe = newCageMesh(scene.record, material, 'white');
  // (CAGE_SEARCH_ONLY=sliced, say: only the scenes that do that.)
  if (only && scene.thing !== only) continue;
  const fold = foldOf(scripts, scene.base, scene.record), named = `${scene.name}, ${scene.how}, ${scene.thing}`;
  // (Planting: the grid made first is the Cage's own, kept by nobody from the scene before.)
  if (plant) { planting = false; clearCageGrids(); }
  let refused = await cagesSettled([probe]);
  if (refused.length) { count('scenes refused by the cage engine'); console.log(`scene ${seed}: ${named} (${fold}), refused: ${refusalWords(refused[0])}`); continue; }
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
    if (refused.length) { count('scenes refused by the cage engine'); console.log(`scene ${seed}: ${named} (${fold}) at ${level.label}, refused: ${refusalWords(refused[0])}`); continue; }
  }
  const cage = () => { const mesh = newCageMesh(scene.record, material, 'white'); if (level) setCageDetail(mesh, level.id); return mesh; };
  // The Cage alone, beside its own surface: the engine's triangles, at the scene's size (its turn keeps volumes).
  const alone = async built => {
    const made = await exported(scene.alone(cage()), details[0], false), own = volumeOf(built.triangles) * scene.scale ** 3;
    return { ...made, own };
  };
  let unplanted;
  if (plant) {
    unplanted = await alone(cageBuilt(probe));
    planting = true; clearCageGrids();
    // (A probe of its own: a Cage still showing a grid keeps it again, unplanted, rather than have it made again.)
    probe = newCageMesh(scene.record, material, 'white');
    if (level) setCageDetail(probe, level.id);
    refused = await cagesSettled([probe]);
    if (refused.length) { count('scenes refused by the cage engine'); console.log(`scene ${seed}: ${named} (${fold}), refused when planted: ${refusalWords(refused[0])}`); continue; }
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
  const tally = byCage[scene.name] ??= { scenes: 0, sound: 0, 'Cage exports not print ready': 0, 'To SDF exports not print ready': 0, 'Cages alone not print ready': 0, newly: 0 };
  tally.scenes++; if (fold === 'sound') tally.sound++;
  if (scene.redrawn) { count('scenes drawn again until sound'); count('draws of a pose not sound', scene.redrawn); }
  const open = unread(built.triangles);
  if (open) byClass[fold].open.push(`scene ${seed} (${named}; ${level?.label ?? 'Balanced'}): ${open}`);
  if (level) count(`scenes at ${level.label}`);
  const where = `scene ${seed} (${named}; ${label}${level && built.factor !== level.factor ? `, built at factor ${built.factor}` : ''})`;
  // The Cage alone: its print check, its volume beside its own surface, and its coarsening beside the note.
  const lone = await alone(built);
  count('exports');
  if (!lone.verdict.passes) { byClass[fold]['Cages alone not print ready']++; tally['Cages alone not print ready']++; byClass[fold].alone.push(`${where} at Detail ${details[0]}: ${lone.verdict.said}`); }
  const versions = { Cage: cage, 'To SDF': converted };
  /** Both versions of the scene at every Detail, made with the `draw`th set of ids (the first: the Slice's samples
   * checked as well). */
  async function exportsOf(draw) {
    const verdicts = {}, volumes = {}, coarsened = [], said = [];
    for (const [which, stand] of Object.entries(versions)) {
      verdicts[which] = []; volumes[which] = [];
      for (const resolution of details) {
        const objects = scene.made(stand(), bounds, built.band, idsOf(seed, draw));
        if (scene.thing === 'sliced') {
          const whole = new THREE.Box3();
          for (const mesh of sdfFormParts(objects)) whole.union(bounds.clone().applyMatrix4(mesh.matrixWorld));
          const view = page(objects), [a, b] = scene.line(whole), cut = () => {
            const before = objects.length;
            withIds(idsOf(seed, draw, 1), () => view.cut(view.pixel(a.x, a.y), view.pixel(b.x, b.y)));
            // (A cut that missed the form would pass every check here: what it did is said, and counted.)
            const pieces = objects.length - before;
            if (draw === 0) count(`slices adding ${pieces} object${pieces === 1 ? '' : 's'}`);
            if (resolution === details[0] && draw === 0) said.push(`${which}: the Slice added ${pieces} (${view.reports.at(-1)})`);
          };
          if (resolution !== details[0] || draw > 0) cut();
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
        const made = await exported(objects, resolution, scene.thing === 'sliced');
        if (which === 'Cage') coarsened.push(made);
        count(draw ? 'exports with other ids' : 'exports'); verdicts[which].push(made.verdict); volumes[which].push(made.volume);
      }
    }
    return { verdicts, volumes, coarsened, said };
  }
  const { verdicts, volumes, coarsened, said } = await exportsOf(0);
  // A scene that fails the print check, made again with other ids: how many of the draws fail, version by version.
  const failing = Object.fromEntries(Object.entries(verdicts).map(([which, list]) => [which, list.map(verdict => verdict.passes ? 0 : 1)]));
  const again = draws > 1 && Object.values(verdicts).some(list => list.some(verdict => !verdict.passes));
  if (again) {
    count('scenes made again with other ids');
    for (let draw = 1; draw < draws; draw++) {
      const other = await exportsOf(draw);
      for (const which of Object.keys(failing)) other.verdicts[which].forEach((verdict, i) => { if (!verdict.passes) failing[which][i]++; });
    }
  }
  const inDraws = (which, i) => again ? ` (fails in ${failing[which][i]} of ${draws} sets of ids)` : '';
  // The volumes: the Cage alone beside its own surface, and the scene, Cage beside To SDF, at each Detail both exported at.
  const [byItself] = volumeChecks({ alone: lone.volume, own: lone.own }, tolerance);
  const ratios = details.map((_, i) => volumeChecks({ scene: volumes.Cage[i], converted: volumes['To SDF'][i] }, tolerance)[1]);
  const furthest = ratios.filter(check => check.ratio !== undefined).reduce((most, check) => !most || Math.abs(check.ratio) > Math.abs(most.ratio) ? check : most, undefined);
  if (furthest) spread.scene.push(Math.abs(furthest.ratio));
  if (byItself.ratio !== undefined) spread.alone.push(Math.abs(byItself.ratio));
  // (Bent by a Field, the export bends the Cage's surface and converts it again, as its To SDF mesh's: the scene's check
  // does not read the Cage's grid, which the Cage alone is held to.)
  const bent = scene.thing === 'bent by a Field' ? ' (bent by a Field: this check reads the bent surface, not the grid)' : '';
  if (furthest?.apart) byClass[fold].apart.push(`${where}: the Cage's volume ${percent(furthest.ratio)} ${furthest.yardstick} (${convertedAt})${bent}`);
  if (byItself.apart) byClass[fold]['apart alone'].push(`${where}: the Cage's volume ${percent(byItself.ratio)} ${byItself.yardstick}`);
  if (plant) {
    const before = volumeChecks({ alone: unplanted.volume, own: unplanted.own }, tolerance)[0].ratio;
    (plantFound(before, byItself.ratio, tolerance) ? planted.found : planted['not found']).push(`${where}: the Cage alone ${percent(before)} unplanted, ${percent(byItself.ratio)} planted, beside its own surface; in the scene ${percent(furthest?.ratio)} beside its To SDF mesh${bent}`);
  }
  // The Cage alone's coarsening against the note (reckoned for the Cage alone): so many samples across, or none
  // coarser. (Planted, its grid's step is not its own: not held.) A scene's own coarsening is said beside it.
  const across = Math.round(longest / (built.voxel * (lone.coarsened ?? 1)));
  if (!plant && lone.coarsened !== undefined && (told !== undefined ? told !== across : lone.coarsened > 1 + 1e-9)) {
    notes.push(`${where}: ${told !== undefined ? `the note says about ${told} samples across` : 'no note'}, the export took the Cage alone ${+lone.coarsened.toFixed(3)}x coarser${lone.why ? `, for ${lone.why}` : ''} (${across} across)`);
  }
  if (coarsened.some(made => made.coarsened > 1 + 1e-9)) coarsenedInScene.push(`${where}: ${coarsened.map(made => shown(made.coarsened, made.why)).join('/')}`);
  const seconds = (Date.now() - began) / 1000;
  (times[label] ??= []).push(seconds);
  const line = which => verdicts[which].map((v, i) => `D${details[i]} ${v.passes ? 'ok' : v.said}${v.solids ? ` (${v.solids} solids)` : ''}${v.passes ? '' : inDraws(which, i)}`).join(', ');
  // (With the memory the run holds, as a run its memory limit stops is tried again with less.)
  const memory = Math.round(process.memoryUsage().rss / 2 ** 20);
  console.log(`scene ${seed} (${seconds.toFixed(1)} s, ${Math.round((Date.now() - started) / 1000)} s in all, ${memory} MB held): ${named} (${fold}) at ${label}`
    + `${level && built.factor !== level.factor ? ` built at factor ${built.factor}` : ''}`
    + ` · alone: D${details[0]} ${lone.verdict.passes ? 'ok' : lone.verdict.said}, volume ${percent(byItself.ratio)} beside its own surface${plant ? ` (unplanted ${percent(volumeChecks({ alone: unplanted.volume, own: unplanted.own }, tolerance)[0].ratio)})` : ''}, coarsened ${shown(lone.coarsened, lone.why)}${told !== undefined ? ` (note: about ${told} across)` : ''}`
    + `${open ? ` · its own surface: ${open}` : ''} · in the scene coarsened ${coarsened.map(made => shown(made.coarsened, made.why)).join('/')} · Cage: ${line('Cage')} · To SDF (${convertedAt}): ${line('To SDF')}`
    + ` · volume ${percent(furthest?.ratio)} beside its To SDF mesh${said.length ? ` · ${said.join('; ')}` : ''}`);
  for (let i = 0; i < details.length; i++) {
    const [c, s] = [verdicts.Cage[i], verdicts['To SDF'][i]], at = `${where} at Detail ${details[i]}, coarsened ${shown(coarsened[i].coarsened, coarsened[i].why)}`;
    if (!c.passes && s.passes) { byClass[fold].newly.push(`${at}: ${c.said}${inDraws('Cage', i)}`); tally.newly++; }
    if (!c.passes && !s.passes) byClass[fold].both.push(`${at}: Cage ${c.said}${inDraws('Cage', i)}; To SDF ${s.said}${inDraws('To SDF', i)}`);
    if (c.passes && !s.passes) byClass[fold].mended.push(`${at}: To SDF ${s.said}${inDraws('To SDF', i)}`);
    byClass[fold][c.passes ? 'Cage exports print ready' : 'Cage exports not print ready']++;
    byClass[fold][s.passes ? 'To SDF exports print ready' : 'To SDF exports not print ready']++;
    if (!c.passes) tally['Cage exports not print ready']++;
    if (!s.passes) tally['To SDF exports not print ready']++;
  }
}
const spreadOf = list => {
  const sorted = list.sort((a, b) => a - b), at = share => sorted.length ? +(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] * 100).toFixed(3) : undefined;
  return [at(.5), at(.9), at(1)];
};
const time = Object.fromEntries(Object.entries(times).map(([name, list]) => { const s = list.sort((a, b) => a - b); return [name, { scenes: s.length, median: +s[Math.floor(s.length / 2)].toFixed(1), longest: +s.at(-1).toFixed(1) }]; }));
const split = key => Object.fromEntries(CLASSES.map(name => [name, byClass[name][key]]));
console.log(JSON.stringify({ totals, 'by fold': Object.fromEntries(CLASSES.map(name => [name, Object.fromEntries(Object.entries(byClass[name]).map(([key, value]) => [key, Array.isArray(value) ? value.length : value]))])),
  'by cage': byCage,
  'Cage surfaces not closed (every volume job of the Cage stops, its To SDF mesh\'s too)': split('open'),
  'Cages alone not print ready': split('alone'),
  'newly failing (the Cage fails where its To SDF mesh passes)': split('newly'), 'failing with both': split('both'), 'passing with the Cage only': split('mended'),
  [`volumes over ${tolerance * 100}% apart: the Cage alone, beside its own surface`]: split('apart alone'),
  [`volumes over ${tolerance * 100}% apart: in the scene, beside its To SDF mesh`]: split('apart'),
  'volume apart, % (median, ninth decile, most): alone beside its own surface': spreadOf(spread.alone),
  'volume apart, % (median, ninth decile, most): in the scene beside its To SDF mesh': spreadOf(spread.scene),
  'the Cage alone coarsened otherwise than the note says': notes, 'scenes coarsened (said, not held to the note)': coarsenedInScene,
  'Slice faults': faults, ...(plant ? { 'planted fault': planted } : {}),
  'seconds a scene, by level': time, seconds: Math.round((Date.now() - started) / 1000) }, null, 1));
