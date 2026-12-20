// The first random search for Cages through the page's export path (docs/cage-in-esper.md, stage 1). Random Cages:
// the eleven cages of the lab's tests (its starting forms and examples among them), each with one to three points on
// its outside moved at random, each by at most 8% of the cage's size along each axis (mild poses: folds are not ruled
// out, but wild ones are not tried; a Cage the engine refuses is counted and skipped). Each scene does one thing to its Cage, in turn: blends it with a shape, cuts it hard or soft, shells it
// (within its band, or deeper), bends it by a Field, or slices it with the page's own Slice (the cut tools' code, run
// by scripts/slice-kit.mjs). Each scene is exported at every Detail as Export STL makes it and run through Mesh
// Master's print check (a sliced form's solids each by itself), beside the same scene with the Cage replaced by its
// own To SDF mesh (its surface converted as To SDF converts an imported mesh). A Slice is checked at sample points
// against the form before it, as the slice search checks it (scripts/slice-apart-search.test.mjs, "together"):
// nothing inside lost, nothing outside changed, bit for bit, nothing allowed for noise.
// It is no test: run it when Cages, the mesher or the export change (after npm run wasm), as
//   node scripts/cage-search.mjs <first scene> <last scene>
// (with CAGE_SEARCH_ONLY=sliced, say, only the scenes among them that do that).
// One line a scene as it goes (the Cage's verdict at each Detail beside its To SDF mesh's), then the counts, every
// scene that fails with the Cage where it passes with its To SDF mesh, and every Slice that lost or changed a sample.
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles, printReady, shellsOf, taken } from './slice-export-kit.mjs';
import { page, wasm, sdfJobObjects, volumeFieldAt, instantiateVolumeKernel, createVolumeKernel } from './slice-kit.mjs';
import { elevenCages, labScripts, dragged, extent } from './cage-grids.mjs';
import { cageLab } from '../src/generated/cage-scripts.js';

const [from, to] = [Number(process.argv[2] ?? 1), Number(process.argv[3] ?? 14)];
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { createCageBuilder } = await load('cage-build');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, cagesSettled, cageBuilt } = await load('cage-volumes');
const { defaultVolumeSettings, volumeAllowanceMB } = await load('volume-types');
const { sdfSeed, NEW_SDF, normalizeSDF, sdfFormParts } = await load('sdf');

const scripts = labScripts(), cages = elevenCages(scripts);
setCageGridMaker(await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab()));
const nano = createVolumeKernel(await instantiateVolumeKernel(generated('sphere.wasm')));
const material = new THREE.MeshMatcapMaterial();
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const THINGS = ['blended with a shape', 'cut hard', 'cut soft', 'shelled', 'shelled deeper than its band', 'bent by a Field', 'sliced'];
const shape = (kind, sdf, at) => {
  const mesh = new THREE.Mesh(sdfSeed(), material);
  mesh.userData = { kind: `sdf-${kind}`, shading: 'white', parentId: null, sdf: normalizeSDF({ ...NEW_SDF, ...sdf }) };
  mesh.position.copy(at); mesh.updateMatrixWorld();
  return mesh;
};
/** Scene `seed`: its Cage's record, what is done to it, and the scene made around a stand-in (the Cage, or its To SDF mesh). */
function sceneOf(seed) {
  const r = rng(seed), pick = list => list[Math.floor(r() * list.length)];
  const [name, model] = cages[Math.floor(r() * cages.length)];
  let record = structuredClone(model);
  const pinned = new Set(record.pins ?? []), outside = [...new Set(scripts.Cage.topology(record).surface.flatMap(face => face.ids))].filter(id => !pinned.has(id));
  const moves = 1 + Math.floor(r() * 3), reach = extent(record) * .08;
  for (let m = 0; m < moves; m++) record = dragged(record, pick(outside), [0, 1, 2].map(() => (r() * 2 - 1) * reach));
  const thing = THINGS[(seed - 1) % THINGS.length];
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(r() * 6.3, r() * 6.3, r() * 6.3));
  // (Each at its own size, sliced ones too: the cut tools' view in slice-kit.mjs is 8 by 6 across, and a line across a
  // larger form is drawn through pixels beyond it, which serves, as a Line cut's box is made from the scene's bounds
  // (screen-cut.ts). Made a 25th of their size to fit the view, a few millimetres across, all six sliced scenes of the
  // first 42 failed the print check in their second solid, with the Cage and with its To SDF mesh alike; at their own
  // size all passed.)
  const scale = .8 + r() * .4;
  const numbers = Array.from({ length: 8 }, r);
  return { seed, name, record, moves, thing, made(stand, bounds, band) {
    stand.userData.sdf = normalizeSDF({ ...NEW_SDF });
    stand.quaternion.copy(turn); stand.scale.setScalar(scale); stand.updateMatrixWorld();
    const box = bounds.clone().applyMatrix4(stand.matrixWorld), size = box.getSize(new THREE.Vector3()), across = Math.max(size.x, size.y, size.z);
    const somewhere = new THREE.Vector3(numbers[0], numbers[1], numbers[2]).multiply(size).add(box.min);
    if (thing === 'blended with a shape') {
      const blend = across * (.03 + numbers[3] * .1);
      stand.userData.sdf = normalizeSDF({ ...NEW_SDF, blend });
      return [stand, shape(numbers[4] < .5 ? 'sphere' : 'cube', { radius: across * .2, width: across * .3, height: across * .3, depth: across * .3, blend }, somewhere)];
    }
    if (thing === 'cut hard' || thing === 'cut soft') {
      const at = box.getCenter(new THREE.Vector3()).lerp(somewhere, .6);
      return [stand, shape(numbers[4] < .5 ? 'sphere' : 'cube', { radius: across * .25, width: across * .4, height: across * .4, depth: across * .4, operation: 'subtract',
        ...(thing === 'cut hard' ? { hardCut: true, blend: 0 } : { blend: across * (.02 + numbers[3] * .06) }) }, at)];
    }
    if (thing.startsWith('shelled')) {
      const group = new THREE.Mesh(new THREE.BufferGeometry(), material);
      const wall = band * scale * (thing === 'shelled' ? .3 + numbers[3] * .5 : 1.3 + numbers[3]);
      group.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', blend: 0, wall } };
      stand.userData.parentId = group.uuid;
      return [group, stand];
    }
    if (thing === 'bent by a Field') {
      // (As the scene test bends one, scripts/cage-scene.test.mjs: a Field with no surface of its own, as on the page.)
      const field = new THREE.Mesh(new THREE.BufferGeometry(), material);
      field.userData = { kind: 'field', parentId: stand.uuid, field: { translation: [0, 0, .1 + numbers[3] * .25], radius: 1.25 } };
      field.scale.setScalar(across * .3); field.position.copy(somewhere); field.updateMatrixWorld();
      return [stand, field];
    }
    return [stand];
  }, line(box) {
    // (A line across the form, near its middle, in the front view; a Line cut reaches across the whole scene.)
    const middle = box.getCenter(new THREE.Vector3()), angle = numbers[5] * Math.PI, along = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0).multiplyScalar(2);
    const off = (numbers[6] - .5) * .5 * Math.min(box.max.x - box.min.x, box.max.y - box.min.y);
    const centre = middle.clone().add(new THREE.Vector3(-Math.sin(angle), Math.cos(angle), 0).multiplyScalar(off));
    return [centre.clone().sub(along), centre.clone().add(along)];
  } };
}
const fieldOf = (objects, points) => {
  const models = sdfFormParts(objects);
  return volumeFieldAt(wasm, nano, { objects: sdfJobObjects(models, objects), quality: 'export', settings: { resolution: 1, decimation: 0 } }, points, 0);
};
const bits = values => new Uint32Array(values.buffer, values.byteOffset, values.length);
// (A sliced form's pieces are written as two solids that touch at the cut, each to be print ready by itself, as a
// slicer takes them apart: scripts/slice-two-solids.test.mjs. Each solid is judged by itself.)
function judged(triangles, apart) {
  if (!apart) return printReady(triangles);
  const verdicts = shellsOf(triangles).map(faces => printReady(taken(triangles, faces))), failing = verdicts.findIndex(verdict => !verdict.passes);
  return failing < 0 ? { passes: true, said: 'print ready', solids: verdicts.length } : { passes: false, said: `solid ${failing + 1} of ${verdicts.length}: ${verdicts[failing].said}`, solids: verdicts.length };
}
const totals = { scenes: 0, 'scenes refused by the cage engine': 0, exports: 0, 'slice samples': 0 }, newly = [], both = [], mended = [], faults = [];
const count = (key, by = 1) => { totals[key] = (totals[key] ?? 0) + by; };
const started = Date.now(), only = process.env.CAGE_SEARCH_ONLY;
for (let seed = from; seed <= to; seed++) {
  const scene = sceneOf(seed), probe = newCageMesh(scene.record, material, 'white');
  // (CAGE_SEARCH_ONLY=sliced, say: only the scenes that do that.)
  if (only && scene.thing !== only) continue;
  const refused = await cagesSettled([probe]);
  if (refused.length) { count('scenes refused by the cage engine'); console.log(`scene ${seed}: ${scene.name}, ${scene.moves} moved, refused: ${refused[0].reason}`); continue; }
  const built = cageBuilt(probe), bounds = new THREE.Box3(new THREE.Vector3(...built.bounds.slice(0, 3)), new THREE.Vector3(...built.bounds.slice(3)));
  // Its own To SDF mesh: its surface as To SDF converts an imported mesh (volume-conversion.ts), one geometry for the scene.
  const surface = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(built.triangles.slice(), 3));
  surface.computeBoundingBox();
  const own = surface.boundingBox.getSize(new THREE.Vector3()), settings = defaultVolumeSettings(Math.max(own.x, own.y, own.z));
  settings.memoryLimitMB = volumeAllowanceMB(built.triangles.length / 9, 0);
  const converted = () => {
    const mesh = new THREE.Mesh(surface, material);
    mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, volume: { ...settings }, sdf: { ...NEW_SDF } };
    return mesh;
  };
  count('scenes'); count(`scenes ${scene.thing}`);
  const versions = { Cage: () => newCageMesh(scene.record, material, 'white'), 'To SDF': converted }, verdicts = {}, said = [];
  for (const [which, stand] of Object.entries(versions)) {
    verdicts[which] = [];
    for (const resolution of [1, 2, 3, 4]) {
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
          if (resolution === 1) said.push(`${which}: the Slice added ${pieces} (${view.reports.at(-1)})`);
        };
        if (resolution > 1) cut();
        else {
          const r = rng(seed * 31 + (which === 'Cage' ? 1 : 2)), total = 3000, points = new Float32Array(total * 3), size = whole.getSize(new THREE.Vector3());
          for (let i = 0; i < total; i++) for (let axis = 0; axis < 3; axis++) points[i * 3 + axis] = whole.min.getComponent(axis) + (r() * 1.2 - .1) * size.getComponent(axis);
          const before = fieldOf(objects, points);
          cut();
          const after = fieldOf(objects, points), b0 = bits(before), b1 = bits(after);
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
      let verdict;
      try { verdict = judged(stlTriangles((await exportedSTL(objects, [], { resolution })).stl), scene.thing === 'sliced'); }
      catch (error) { verdict = { passes: false, said: `export stopped: ${error?.message ?? error}` }; }
      count('exports'); verdicts[which].push(verdict);
    }
  }
  const line = which => verdicts[which].map((v, i) => `D${i + 1} ${v.passes ? 'ok' : v.said}${v.solids ? ` (${v.solids} solids)` : ''}`).join(', ');
  console.log(`scene ${seed} (${Math.round((Date.now() - started) / 1000)} s): ${scene.name}, ${scene.moves} moved, ${scene.thing} · Cage: ${line('Cage')} · To SDF: ${line('To SDF')}${said.length ? ` · ${said.join('; ')}` : ''}`);
  for (let i = 0; i < 4; i++) {
    const [c, s] = [verdicts.Cage[i], verdicts['To SDF'][i]];
    if (!c.passes && s.passes) newly.push(`scene ${seed} (${scene.name}, ${scene.moves} moved, ${scene.thing}) at Detail ${i + 1}: ${c.said}`);
    if (!c.passes && !s.passes) both.push(`scene ${seed} (${scene.thing}) at Detail ${i + 1}`);
    if (c.passes && !s.passes) mended.push(`scene ${seed} (${scene.thing}) at Detail ${i + 1}: To SDF ${s.said}`);
    count(c.passes ? 'Cage exports print ready' : 'Cage exports not print ready');
    count(s.passes ? 'To SDF exports print ready' : 'To SDF exports not print ready');
  }
}
console.log(JSON.stringify({ totals, 'newly failing (the Cage fails where its To SDF mesh passes)': newly, 'failing with both': both,
  'passing with the Cage only': mended, 'Slice faults': faults, seconds: Math.round((Date.now() - started) / 1000) }, null, 1));
