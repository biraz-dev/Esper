// One tree's answers, in seeded scenes without a Cage, from what stage 1c changed there or beside it: Shell's words and
// Matrix's line with nothing selected (as shown, and with everything hidden), the Hollower opened on each shape set to
// Add that is shown, alone and with each cutter at the scene's root, and Bake SDF of the scene, of each such shape and of
// each such pair. To compare with another tree's (scripts/no-cage-compare.mjs, which names each difference and says which
// of the round's meant changes for scenes without a Cage it is, or that it is none of them). Run by hand, as
// scripts/no-cage-run.mjs is; not by the tests. Each tree runs in a process of its own, with its own sources and modules;
// a tree is a copy of the repository at a commit, outside it, with its node_modules and src/generated built.
//
// The round meant three changes for such scenes (docs/cage-in-esper.md, stage 1c): the Hollower stops and says where its
// bakes would hide a cutter that may cut a hidden shape ('Stop and say'); it keeps a cutter that may cut a shape on show
// through the form's Blend or a bend, where it hid it with the originals; and Bake SDF judges a cutter or a shape that a
// mirror, an array, a Field or a Lattice moves by the cut's reach, where it refused every such pair (and the Hollower,
// for a cutter in its form, with it). The scenes of scripts/no-cage-run.mjs reach none of them (the final review of 22
// December), so seeds above 1000 make scenes that do: Ball, a shape set to Add; Dent, a cutter at the scene's root
// biting its side; Pot, a shape set to Add beyond Dent, a few millimetres clear of it (within a Blend's reach or not) or
// far off, shown, hidden by its eye or in a group hidden; Pot moved by a Symmetry or a Radial group, a Field or a
// Lattice, or Dent bent by a Field, or neither; sometimes Hole, a second cutter, biting Pot. Seeds above 2000 move the
// cutter instead (in those above 1000 only a Field bends Dent, and no mirror or array copies a cutter: the check of 22
// December): Dent bent by a Lattice beneath it, or Ball, Dent and Pot held together in a Symmetry or a Radial group, which
// copies each of them, Dent cut where it stands; there a selection pairs each shape with the cutters beside it in its
// group too. Seeds up to 1000 make no-cage-run.mjs's own scenes, by its own code, and their first answers are those its
// first copy gave (track P's, 21 December), so that runs recorded then can be compared seed for seed.
//
// Answers: those first ones (Shell, Matrix, and the Hollower's note as a short hash); the scene's hidden shapes and those
// a modifier moves; the Hollower's answer in words (stopped, and why; or opened, the cutters its bakes hide with the
// originals and those that stay, its label and a hash of the form); Bake SDF's (refused, in its words; or baked: its
// line, what it hid, and for each cutter it hid and each shape set to Add it left out, whether a cut there was lost:
// the form sampled about that shape, shown for it, with the cutter and without, counted where that shape's material is
// nearer than the bake's form, the scene otherwise as it was, each bent shape bent before it blends (formAt below));
// with each of those two, what its bake would take a cut away from, worked out before anything is meshed (bakeSubject's
// `taken`). Last, the scene's evidence, which the compare holds the Hollower's differences to (evidenceOf): for each
// cutter and each shape set to Add, whether the cut may reach the shape by the rule Bake SDF and the Hollower judge it
// by, and what the cut does there, sampled; and the shapes on show that each selection's bakes leave. About 7 s a scene
// of no-cage-run.mjs's and 20 s a reach scene here, a full bake being made for each selection; a process's memory grows
// from scene to scene, so a long run goes in batches (twenty scenes or so each).
// Usage: node scripts/no-cage-extra.mjs <tree> <out.json> <first> <last>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [root, out, firstArg, lastArg] = process.argv.slice(2);
const first = Number(firstArg ?? 1), last = Number(lastArg ?? 5);

// three.js deals uuids from Math.random: seeded, and set again before each scene is made, so that both trees deal the
// same ids to the same objects and geometries.
let state = 1;
Math.random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };

const THREE = await import(`${root}/node_modules/three/build/three.module.js`);
const { mergeVertices } = await import(`${root}/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js`);
const ts = (await import(`${root}/node_modules/typescript/lib/typescript.js`)).default;
const { load } = await import(`${root}/scripts/load-typescript.mjs`);
const { bakery } = await import(`${root}/scripts/bake-kit.mjs`);
const slice = await import(`${root}/scripts/slice-kit.mjs`);
const sdf = await load('sdf'), types = await load('volume-types'), visibility = await load('object-visibility');
const exportSelection = await load('export-selection'), { withDescendants, parentOf } = await load('hierarchy');
const { sdfAddingSolids, sdfAssemblies, sdfScopeGroups, sdfScopeReaches, sdfAssemblyReaches } = await load('sdf-scope');
const { isLocator, createLocatorGeometry } = await load('locator'), { isModifier } = await load('modifier-objects');
const deformation = await load('sdf-deformation'), { scopedModifiers, deformationDescriptor } = deformation, { localExtent } = await load('object-extent');

const sha = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) {
    if (typeof part === 'string') hash.update(part);
    else if (ArrayBuffer.isView(part)) hash.update(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
    else hash.update(JSON.stringify(part) ?? 'undefined');
    hash.update('|');
  }
  return hash.digest('hex').slice(0, 20);
};

// no-cage-run.mjs's scenes, by its own code (this runner's folder's copy of it, the tree's modules handed in).
const runSource = readFileSync(new URL('./no-cage-run.mjs', import.meta.url), 'utf8');
const runFrom = runSource.indexOf('function rng(seed)'), runTo = runSource.indexOf('// (As main.ts makes a scene\'s', runFrom);
if (runFrom < 0 || runTo < runFrom) throw new Error('no-cage-run.mjs no longer holds its scenes as this runner reads them');
const { sceneOf, rng } = new Function('THREE', 'mergeVertices', 'sdf', 'types', `${runSource.slice(runFrom, runTo)}\nreturn { sceneOf, rng };`)(THREE, mergeVertices, sdf, types);

// Scenes that reach the round's meant changes (above): millimetres throughout; the modifiers at 40 times their own size,
// as scripts/bake-cuts-kept.test.mjs has them. `cutterMoved` (seeds above 2000): Dent bent by a Lattice, or the three
// held in a Symmetry or a Radial group (Pot's eye closed or not, as before; Hole, where there is one, outside it).
function reachSceneOf(seed, cutterMoved = false) {
  const r = rng(seed), pick = list => list[Math.floor(r() * list.length)], chance = p => r() < p, objects = [];
  const add = (mesh, id) => { mesh.uuid = id; mesh.name = id; objects.push(mesh); return mesh; };
  const at = (mesh, x, y = 0, scale = 1) => { mesh.position.set(x, y, 0); mesh.scale.setScalar(scale); return mesh; };
  const ball = (id, x, y, radius, made) => { const mesh = at(add(slice.sphere(0, id, radius), id), x, y); Object.assign(mesh.userData.sdf, made); return mesh; };
  const group = (kind, id, x, members, more = {}) => {
    const mesh = add(new THREE.Mesh(createLocatorGeometry(), new THREE.MeshBasicMaterial()), id);
    mesh.userData = { kind, shading: 'white', parentId: null, symmetrySize: .5, ...more };
    for (const member of members) member.userData.parentId = mesh.uuid;
    return at(mesh, x, 0, 40);
  };
  // (A Field or a Lattice beneath `mesh`, bending it by `by` millimetres.)
  const field = (mesh, by) => { const bend = at(add(slice.field(null, mesh), `${mesh.name} field`), mesh.position.x, mesh.position.y, 40); bend.userData.field.translation = [by[0] / 40, by[1] / 40, 0]; return bend; };
  const lattice = (mesh, by) => at(add(slice.lattice(null, mesh, [by[0] / 40, by[1] / 40, 0]), `${mesh.name} lattice`), mesh.position.x, mesh.position.y, 40);
  const blend = pick([0, 4, 10, 10]);
  ball('Ball', 0, 0, 50, { blend });
  const dent = ball('Dent', 52, 0, 12, { operation: 'subtract', blend: chance(.3) ? 2 : 0, ...(chance(.3) ? { hardCut: true } : {}) });
  const far = chance(.3), gap = pick([-2, 2, 2, 5, 8, 12, 30]);
  const pot = ball('Pot', far ? 300 : 52 + 12 + 15 + gap, far ? 0 : pick([0, 0, 21]), 15, { blend });
  let eye = pot;
  const moved = cutterMoved ? pick(['dent lattice', 'dent lattice', 'all mirrored', 'all in a ring']) : pick(['none', 'none', 'symmetry', 'radial', 'field', 'lattice', 'dent']);
  if (moved === 'symmetry') eye = chance(.5) ? group('symmetry', 'Mirror', far ? pot.position.x - 10 : (pot.position.x + 44) / 2, [pot]) : pot;
  if (moved === 'radial') eye = chance(.5) ? group('radial', 'Ring', pot.position.x - 10, [pot], { radial: { count: 8, radius: 50 } }) : pot;
  if (moved === 'field') field(pot, pick([[-30, 0], [0, 12]]));
  if (moved === 'lattice') lattice(pot, pick([[-12, 0], [0, 4]]));
  if (moved === 'dent') field(dent, pick([[8, 0], [0, 12]]));
  if (moved === 'dent lattice') lattice(dent, pick([[6, 0], [-6, 0], [0, 4]]));
  if (moved === 'all mirrored') group('symmetry', 'Mirror', -60, [objects[0], dent, pot]);
  if (moved === 'all in a ring') group('radial', 'Ring', -60, [objects[0], dent, pot], { radial: { count: 4, radius: 50 } });
  if (chance(.3)) ball('Hole', pot.position.x + 15, pot.position.y, 6, { operation: 'subtract', blend: 0 });
  if (chance(.5)) eye.userData.hidden = true;
  for (const mesh of objects) mesh.updateMatrixWorld(true);
  return objects;
}
// (As main.ts makes a scene's: the seed set again, then the scene.)
const seedOf = s => 9000 + s * 7919;
function made(s) { const seed = seedOf(s); state = seed >>> 0; const objects = s > 1000 ? reachSceneOf(seed, s > 2000) : sceneOf(seed); visibility.applyObjectVisibility(objects); return objects; }

const arrangeSource = readFileSync(`${root}/src/main-arrange.ts`, 'utf8');
const shellStart = arrangeSource.indexOf('  function shellSelection():'), shellEnd = arrangeSource.indexOf('  function shellCommand() {', shellStart);
if (shellStart < 0 || shellEnd < shellStart) throw new Error('main-arrange.ts no longer holds shellSelection');
const shellJS = ts.transpileModule(arrangeSource.slice(shellStart, shellEnd), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
// (Shell as the page runs it, nothing selected: the names of what its new group would hold, or why it refused.)
function shelled(objects) {
  let grouped = null;
  const scope = { isInteracting: () => false, getSelected: () => [], objects, shellForm: exportSelection.shellForm, isModifier, isLocator, withDescendants,
    sdfAddingSolids, isSDF: sdf.isSDF, normalizeSDF: sdf.normalizeSDF, isObjectHidden: visibility.isObjectHidden, formlessSaid: visibility.formlessSaid, beginEdit() {},
    groupUnder: roots => { grouped = roots; return { userData: {} }; }, normalizeShellSDF: () => ({ operation: 'shell', wall: 2 }), defaultShellWall: () => 2,
    shellShapeBounds: () => null, modifiers: { update() {} }, selection: { select() {} }, updateObjectCount() {}, commitEdit() {},
    // (What Shell keeps of a Field or Lattice beside what it hollows, sdf-deformation.ts keepingBends: none of it in a tree
    // from before Shell did so, whose Shell asks for none of these.)
    bendsOf: deformation.bendsOf, keepingBends: deformation.keepingBends, changedBendsLine: deformation.changedBendsLine, keysFor: () => [] };
  const done = new Function(...Object.keys(scope), `${shellJS}\nreturn shellSelection;`)(...Object.values(scope))();
  return done.group ? `grouped ${grouped.map(object => object.name).join(', ')}` : `refused ${done.refused}`;
}

/** Whether `object`'s eye, or an ancestor's, is closed. */
const eyeClosed = (object, objects) => {
  for (let at = object, seen = new Set(); at && !seen.has(at); seen.add(at), at = parentOf(at, objects)) if (at.userData.hidden === true) return true;
  return false;
};
const adds = mesh => sdf.isSDF(mesh) && sdf.normalizeSDF(mesh.userData.sdf).operation === 'union';
const cuts = mesh => sdf.isSDF(mesh) && sdf.normalizeSDF(mesh.userData.sdf).operation !== 'union';
/** What is selected for each answer: each shape set to Add that is shown, alone, and with each cutter at the scene's root
 * that is shown (by name, so that a scene made again finds them); `grouped` (seeds above 2000), and with each cutter
 * shown in its own group. */
function selections(objects, grouped = false) {
  const solids = objects.filter(object => adds(object) && visibility.isObjectVisible(object, objects));
  const shown = object => cuts(object) && visibility.isObjectVisible(object, objects), cutters = objects.filter(object => shown(object) && !object.userData.parentId);
  const beside = solid => grouped && solid.userData.parentId ? objects.filter(object => shown(object) && object.userData.parentId === solid.userData.parentId) : [];
  return solids.flatMap((solid, i) => [{ key: `shape ${i}`, names: [solid.name], alone: i }, ...[...cutters, ...beside(solid)].map(cutter => ({ key: `shape ${i} and ${cutter.name}`, names: [solid.name, cutter.name] }))]);
}
const named = (objects, names) => names.map(name => objects.find(object => object.name === name));
/** What the Hollower or Bake SDF would take a cut away from, worked out before anything is meshed (bakeSubject's
 * `taken`, of a bake that hides what it stands for): the cutters, whether as fact or "may", and the shapes, by name. */
function takenOf(objects, names) {
  const taken = bakery(objects).subject(named(objects, names), true).taken;
  return taken ? `${taken.cutters.map(mesh => mesh.name).join('+')} ${taken.may ? 'may cut' : 'cut'} ${taken.shapes.map(mesh => mesh.name).join('+')}` : 'none';
}
/** The Hollower opened on `names` (its outcome: `opened`, what collectExport gave, or `stopped`, what it threw), in words. */
function hollowerSaid(objects, names, { opened, stopped }) {
  const taken = `taken: ${takenOf(objects, names)}`;
  if (!opened) return `stopped: ${stopped?.message ?? stopped}${stopped?.detail ? ` ${stopped.detail}` : ''} · ${taken}`;
  const note = opened.note ?? '';
  // (Its note's sentences: the cutters it hides with the originals, and those that stay.)
  const said = pattern => note.split('. ').map(sentence => pattern.exec(sentence)?.[1]).find(Boolean) ?? 'none';
  const own = said(/^(.+?) cuts? this form: a bake keeps/), kept = said(/^(.+?) cuts? this form and other shapes: a bake keeps/);
  return `opened · own: ${own} · kept: ${kept} · ${opened.label} · note ${sha(note)} · form ${sha(opened.positions ?? new Float32Array())} · ${taken}`;
}
const outcome = promise => promise.then(opened => ({ opened }), stopped => ({ stopped }));
/** Samples about `mesh` (its box, grown), at most about 25,000, off the grid's own steps. */
function samplesAbout(mesh, grow) {
  const size = localExtent(mesh) ?? new THREE.Vector3(10, 10, 10), box = new THREE.Box3(size.clone().multiplyScalar(-.5), size.clone().multiplyScalar(.5));
  if (mesh.userData.kind === 'sdf-volume') { mesh.geometry.computeBoundingBox(); box.copy(mesh.geometry.boundingBox); }
  mesh.updateWorldMatrix(true, false); box.applyMatrix4(mesh.matrixWorld);
  const extent = box.getSize(new THREE.Vector3());
  box.expandByScalar(Math.max(8, .3 * Math.max(extent.x, extent.y, extent.z)) + grow);
  const span = box.getSize(new THREE.Vector3()), step = Math.max(1, Math.cbrt(span.x * span.y * span.z / 25_000)), points = [];
  for (let x = box.min.x; x <= box.max.x; x += step) for (let y = box.min.y; y <= box.max.y; y += step) for (let z = box.min.z; z <= box.max.z; z += step) points.push(x + .013, y + .021, z + .017);
  return Float32Array.from(points);
}
// The form at points as a field job has it (src/volume.ts volumeFieldAt, as scripts/bake-kit.mjs formAt asks it), but
// with each shape a Lattice bends bent before it blends, as the worker bends one. Where a form's Lattices bend its
// finished surface (sdf.ts sdfBentWhole), a field job leaves the bend out, and whether they do turns on what else is
// near: hiding a cutter beside a bent shape switched its bend off and seemed to take a cut away (reach scene 1011, a
// Lattice lifting Pot 4 mm, Dent 5 mm clear of it: 110 samples "lost" where Pot moved, though Export STL draws Pot in
// the same place either way).
const sphereKernel = new WebAssembly.Module(readFileSync(`${root}/src/generated/sphere.wasm`));
function formAt(objects, points) {
  for (const mesh of objects) mesh.updateMatrixWorld(true);
  const models = sdf.sdfFormParts(objects).filter(sdf.isSDF);
  const entries = sdf.sdfJobObjects(models, objects).map((entry, i) => entry.deformation || entry.volume ? entry
    : { ...entry, deformation: deformationDescriptor(models[i], objects) });
  return slice.volumeFieldAt(slice.wasm, slice.createVolumeKernel(new WebAssembly.Instance(sphereKernel).exports),
    { objects: entries, quality: 'export', indexed: false, settings: { resolution: 2, decimation: 0 } }, points, 0);
}
/** Whether hiding `cutter` (as a bake that hid `hid` does) takes a cut away from `shape`, left out of it: samples about
 * the shape, shown for it, that change side without the cutter, of those nearer the shape than the bake's form. */
function lostOn(s, hid, cutterName, shapeName) {
  const objects = made(s), [cutter, shape] = named(objects, [cutterName, shapeName]), form = named(objects, hid).filter(adds);
  const moved = [cutter, shape].some(mesh => scopedModifiers(mesh, objects).length > 0);
  const points = samplesAbout(shape, moved ? 30 : 0);
  // (The shape shown, with what holds it.)
  for (let at = shape; at; at = parentOf(at, objects)) delete at.userData.hidden;
  const eyes = new Map(objects.map(object => [object, object.userData.hidden]));
  const sampled = () => { visibility.applyObjectVisibility(objects); return formAt(objects, points); };
  const withCutter = sampled();
  cutter.userData.hidden = true;
  const without = sampled();
  // (Whose material each sample is: the shape's alone, then the bake's form's alone.)
  const only = keep => { for (const object of objects.filter(sdf.isSDF)) object.userData.hidden = !keep.includes(object) && !withDescendants([object], objects).includes(shape) ? true : eyes.get(object); };
  only([shape]); const own = sampled();
  only(form); for (const object of objects.filter(sdf.isSDF)) if (object === shape) object.userData.hidden = true; const theForm = sampled();
  let changed = 0, counted = 0;
  for (let i = 0; i < withCutter.length; i++) {
    if (!(own[i] < theForm[i])) continue;
    counted++;
    if ((withCutter[i] < 0) !== (without[i] < 0)) changed++;
  }
  return { changed, counted };
}
/** Bake SDF of `names` (none: the scene), as a key runs it, on the scene made afresh: refused, in its words; or baked,
 * its line, what it hid, and whether it took a cut away from a shape it left out (lostOn). With what it would take a cut
 * away from, worked out first (takenOf). */
async function baked(s, names) {
  const taken = `taken: ${takenOf(made(s), names)}`;
  const objects = made(s), before = new Set(objects), hiddenBefore = new Map(objects.map(object => [object, eyeClosed(object, objects)]));
  const line = await bakery(objects).command(named(objects, names));
  const fresh = objects.filter(object => !before.has(object));
  if (!fresh.length) return `refused · ${line} · ${taken}`;
  const hid = objects.filter(object => before.has(object) && !hiddenBefore.get(object) && eyeClosed(object, objects)).map(object => object.name);
  const left = objects.filter(object => before.has(object) && adds(object) && !hid.includes(object.name)).map(object => object.name);
  const lost = [];
  for (const cutter of objects.filter(object => hid.includes(object.name) && cuts(object))) for (const shape of left) {
    const { changed, counted } = lostOn(s, hid, cutter.name, shape);
    lost.push(`${cutter.name} on ${shape}: ${changed ? `${changed} of ${counted} samples lost` : `none of ${counted} lost`}`);
  }
  return `baked · ${line} · hid ${hid.join(', ') || 'nothing'} · made ${fresh.map(object => object.name).join(', ')}${lost.length ? ` · cuts: ${lost.join('; ')}` : ''} · ${taken}`;
}
// The scene's evidence, which no-cage-compare.mjs holds the Hollower's differences to. `pairs`: for each cutter on show
// and each shape set to Add (hidden ones too; not one put by, nor one held in a cutting group), "Dent on Pot": first the
// rule Bake SDF and the Hollower judge a cut by as stage 1c has it (main-bake.ts cutJudge: the cutter's scope, then
// sdf.ts sdfCutReach, anything but 'no' taken as 'may' where a mirror, an array, a Field or a Lattice moves either),
// worked out here from the tree's own parts, which are main's too; then what the cut does, sampled: the shape shown,
// with what holds it, the scene otherwise as it was, the form sampled about the shape with the cutter and without,
// counted where the shape's own material is nearer than that of every other shape set to Add on show (so that a cut of
// another shape is not taken for one of this), `touched` those whose distance the cutter changes, `lost` those that
// change side. `outside`: for each selection, the shapes set to Add on show that the Hollower's bakes leave (not in
// bakeSubject's form nor among its sources): a cutter it keeps, it keeps for them.
const TOUCHED = 1e-3;
function evidenceOf(s, chosen) {
  const objects = made(s), models = objects.filter(sdf.isSDF), held = sdfAssemblies(models, objects);
  const putBy = mesh => { for (let at = mesh; at; at = parentOf(at, objects)) if (at.userData.bakeOriginals === true && at.userData.hidden === true) return true; return false; };
  const cutters = models.filter(model => (cuts(model) || held.has(model)) && !visibility.isObjectHidden(model, objects));
  const shapes = models.filter(model => adds(model) && !held.has(model) && !putBy(model));
  const paths = sdfScopeGroups(models, objects), reach = sdf.sdfCutReach([...shapes, ...cutters], objects);
  const moved = mesh => scopedModifiers(mesh, objects).length > 0;
  const rule = (cutter, shape) => {
    const assembly = held.get(cutter)?.[0];
    if (!(assembly ? sdfAssemblyReaches(assembly.scope, paths.get(shape)) : sdfScopeReaches(paths.get(cutter), paths.get(shape)))) return 'no';
    const how = reach(cutter, shape);
    return moved(cutter) || moved(shape) ? how === 'no' ? 'no' : 'may' : how;
  };
  const pairs = {}, grow = [...shapes, ...cutters].some(moved) ? 30 : 0;
  for (const shape of shapes) {
    if (!cutters.length) break;
    const scene = made(s), sdfs = scene.filter(sdf.isSDF), heldHere = sdfAssemblies(sdfs, scene), [target] = named(scene, [shape.name]);
    for (let at = target; at; at = parentOf(at, scene)) delete at.userData.hidden;
    const eyes = new Map(scene.map(object => [object, object.userData.hidden])), points = samplesAbout(target, grow);
    const sampled = keep => { for (const object of sdfs) object.userData.hidden = keep(object) ? eyes.get(object) : true; visibility.applyObjectVisibility(scene); return formAt(scene, points); };
    const withAll = sampled(() => true), own = sampled(object => object === target);
    const rest = sampled(object => object !== target && adds(object) && !heldHere.has(object));
    for (const cutter of cutters) {
      const without = sampled(object => object.name !== cutter.name);
      let counted = 0, touched = 0, lost = 0;
      for (let i = 0; i < withAll.length; i++) {
        if (!(own[i] < rest[i])) continue;
        counted++;
        if (Math.abs(withAll[i] - without[i]) > TOUCHED) touched++;
        if ((withAll[i] < 0) !== (without[i] < 0)) lost++;
      }
      pairs[`${cutter.name} on ${shape.name}`] = `${rule(cutter, shape)} · touched ${touched} · lost ${lost} · of ${counted}`;
    }
  }
  const outside = {};
  for (const { key, names } of chosen) {
    const scene = made(s), subject = bakery(scene).subject(named(scene, names), true), heldHere = sdfAssemblies(scene.filter(sdf.isSDF), scene);
    const gone = new Set([...withDescendants(subject.form, scene), ...subject.sources]);
    outside[key] = scene.filter(object => adds(object) && !heldHere.has(object) && !gone.has(object) && visibility.isObjectVisible(object, scene)).map(object => object.name);
  }
  return JSON.stringify({ pairs, outside });
}

const results = {};
const started = Date.now();
for (let s = first; s <= last; s++) {
  const seed = seedOf(s), answers = {};
  const check = async (what, run) => {
    try { answers[what] = await run(); } catch (error) { answers[what] = `threw ${String(error?.message ?? error).slice(0, 200)}`; }
  };
  const objects = made(s);
  // The first answers, as track P's copy gave them.
  await check('Shell, nothing selected', () => shelled(objects));
  await check('Matrix, nothing to check', () => JSON.stringify(sdf.sdfFormOutOfView(objects)));
  // (Every shape hidden by its eye, then as it was.)
  const eyes = objects.map(object => object.userData.hidden);
  for (const object of objects) object.userData.hidden = true;
  visibility.applyObjectVisibility(objects);
  await check('Shell, nothing selected, all hidden', () => shelled(objects));
  await check('Matrix, nothing to check, all hidden', () => JSON.stringify(sdf.sdfFormOutOfView(objects)));
  objects.forEach((object, i) => { if (eyes[i] === undefined) delete object.userData.hidden; else object.userData.hidden = eyes[i]; });
  visibility.applyObjectVisibility(objects);
  // (The Hollower opened on each shape set to Add that is shown, in turn: its note, and the form it was given. Kept, to
  // be said in words below.)
  const solids = objects.filter(object => sdf.isSDF(object) && object.userData.sdf.operation === 'union' && visibility.isObjectVisible(object, objects));
  const opened = [];
  for (const [i, solid] of solids.entries()) await check(`the Hollower on shape ${i}`, async () => {
    const done = await outcome(bakery(objects).collect([solid], true));
    opened[i] = done;
    if (done.stopped) throw done.stopped;
    // (Which note, in words, to see that the cutters' rule was reached: 'own', 'kept', both, another or none.)
    const note = done.opened.note ?? '', kind = [/ this form: a bake keeps/.test(note) ? 'own' : '', /this form and other shapes/.test(note) ? 'kept' : ''].filter(Boolean).join('+')
      || (note ? 'another note' : 'no note');
    return `${kind} ${sha(note, done.opened.label ?? '', done.opened.positions ?? new Float32Array())}`;
  });
  answers.solids = String(solids.length);
  // The answers in words: the scene; the Hollower on each shape set to Add that is shown, alone (as above) and with each
  // cutter at the scene's root that is shown; Bake SDF of the scene, and of each of those.
  await check('the scene', () => JSON.stringify({ hidden: objects.filter(object => eyeClosed(object, objects)).map(object => object.name),
    moved: objects.filter(object => sdf.isSDF(object) && scopedModifiers(object, objects).length > 0).map(object => object.name) }));
  const chosen = selections(objects, s > 2000);
  for (const { key, names, alone } of chosen) await check(`the Hollower on ${key}, in words`, async () =>
    hollowerSaid(objects, names, alone !== undefined && opened[alone] ? opened[alone] : await outcome(bakery(objects).collect(named(objects, names), true))));
  for (const { key, names } of [{ key: 'the scene', names: [] }, ...chosen]) await check(`Bake SDF of ${key}`, () => baked(s, names));
  await check('the cuts', () => evidenceOf(s, chosen));
  results[seed] = answers;
  if (s % 5 === 0 || s === last) console.log(`${s - first + 1} scenes, ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
writeFileSync(out, JSON.stringify(results));
console.log(`wrote ${Object.keys(results).length} scenes to ${out}`);
