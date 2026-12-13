import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// A copy folds as its original does. Shapes that blend into one form are folded in the order of their ids (src/sdf.ts
// shapesOf and connected, and the worker's volume.ts), and a copy's ids are fresh: several shapes copied together sorted
// among themselves in an order of their own, so where shapes of different blends met, or a stretched shape with a
// large blend, the copy's surface was not its original's. Now the fresh ids of one placing are dealt out among its
// shapes in their originals' order (src/main.ts placeCopies), and among its groups that cut in theirs. Paste and the
// Shift+drag duplicate, the actual ones, run without WebGL, as relief.test.mjs runs Emboss, with what they call
// (registerObject, clipboardEntries, placeCopies).
const { isSDF, sdfSeed, sdfFieldAt, sdfGroups } = await load('sdf');
const { isObjectHidden, applyObjectVisibility } = await load('object-visibility');
const { withDescendants } = await load('hierarchy');
const { sourceGeometry } = await load('modifiers');
const { relinkCopies, leaveIsolationBehind } = await load('object-copies');
const { configureAffineBounds } = await load('affine-bounds');
const { setupLocator } = await load('locator');
const { setupModifier } = await load('modifier-objects');
const { setupSDFGuide } = await load('sdf-guide');
const { createHistory } = await load('history');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;

const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (`file`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
const between = (from, to, file = 'main.ts') => {
  const source = file === 'main.ts' ? mainSource : readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} holds "${from.trim()}"`);
  return source.slice(start, end);
};
const transpiled = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const registerJS = transpiled(between('  function registerObject(', '  // A new object out of view says so'));
// (main.ts's clipboardEntries and placeCopies, main-arrange.ts's Copy, Paste and Shift+drag duplicate.)
const entriesJS = transpiled(between('  function clipboardEntries(', '  // Registers copies of clipboard-style entries')
  + between('  function copySelection() {', '  function pasteSelection() {', 'main-arrange.ts'));
const placeJS = transpiled(between('  function placeCopies(', '  function removeObjects('));
const pasteJS = transpiled(between('  function pasteSelection() {', '  // Alt+Shift+drag: an instance of each selected root', 'main-arrange.ts'));
// placeCopies as it stood (the live site, babbec3): each copy registered as it was cloned, keeping the id it drew.
const placeBeforeJS = `
  function placeCopies(entries, inPlace = false) {
    const copies = entries.map(mesh => {
      const copy = mesh.clone(false);
      copy.material = mesh.material.clone();
      registerObject(copy, false, undefined, false);
      return copy;
    });
    relinkCopies(copies, inPlace ? objects : undefined);
    leaveIsolationBehind(copies, objects);
    modifiers.update();
    selection.select(copies.filter(mesh => mesh.userData.clipboardSelected));
    updateObjectCount();
    return copies;
  }`;

const OBJECT_KINDS = ['sphere', 'cube', 'cylinder', 'suzanne', 'null', 'stl', 'lattice', 'symmetry', 'curve', 'circle', 'radial', 'field', 'scatter', 'instance',
  'sdf-sphere', 'sdf-cube', 'sdf-cone', 'sdf-cylinder', 'sdf-torus', 'sdf-polygon', 'sdf-volume'];
/** The page around Copy, Paste and the Shift+drag duplicate, over a scene of `objects`. `before`: with placeCopies as it
 * stood. `registered` is told each object as registerObject takes it; `history`: the page's, if it keeps one. `own`: an
 * object is registered with the page's own helpers and scene (a group's cross, a Field's ring, a Lattice's cage and a
 * shape's frame are made then, each drawing ids of its own), where the other tests make none. */
function page(objects, { before = false, registered = () => {}, history = null, own = false } = {}) {
  const made = own ? { setupLocator, setupModifier, setupSDFGuide: (mesh, canvas) => { registered(mesh); setupSDFGuide(mesh, canvas); }, scene: new THREE.Scene() }
    : { setupLocator() {}, setupModifier() {}, setupSDFGuide: registered, scene: { add() {} } };
  const dependencies = { objects, isSDF, withDescendants, sourceGeometry, relinkCopies, leaveIsolationBehind, applyObjectVisibility, configureAffineBounds,
    objectNumbers: Object.fromEntries(OBJECT_KINDS.map(kind => [kind, 0])), ...made, frameDisplayed() {}, framedAll() {}, renderer: { domElement: {} },
    updateObjectCount() {}, modifiers: { update() {} }, history, commitEdit: () => history?.commit(), ceramicOf: () => null, ceramics: { texture: () => null },
    componentTargets: () => [], instancesForDrag: () => null };
  return new Function(...Object.keys(dependencies), `
    let selected = [], clipboard = [];
    // (As main.ts hands them to main-arrange.ts.)
    const getSelected = () => selected, beginEdit = () => history?.begin();
    const selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; }, release() {} };
    ${registerJS}
    ${entriesJS}
    ${before ? placeBeforeJS : placeJS}
    ${pasteJS}
    return { select: chosen => selection.select(chosen), selected: () => selected, copy: copySelection, paste: pasteSelection,
      duplicate: () => duplicateForDrag(false), clipboardEntries, placeCopies };`)(...Object.values(dependencies));
}
/** `run` with the ids three.js deals (generateUUID, which draws them from Math.random) following from `n`: the same each time. */
function seeded(n, run) {
  const random = Math.random;
  let s = n;
  Math.random = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  try { return run(); } finally { Math.random = random; }
}
const SEEDINGS = [11, 12, 13, 14, 15, 16, 17, 18];
function shape(kind, name, sdf, { position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1], parent = null } = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind, shading: 'white', parentId: parent?.uuid ?? null, sdf: { blend: .25, operation: 'union', ...sdf } };
  mesh.position.set(...position); mesh.rotation.set(...rotation); mesh.scale.set(...scale); mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
function helper(kind, name, parent = null, data = {}) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind, shading: 'white', parentId: parent?.uuid ?? null, ...data }; mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A group named `name` holding `members`. */
function group(name, members, data = {}) {
  const set = helper('null', name, null, data);
  for (const member of members) member.userData.parentId = set.uuid;
  return set;
}
// The order src/sdf.ts sorts ids in (its collator is a default one).
const collator = new Intl.Collator();
/** `meshes` as their ids sort, each named by its place in `meshes`. */
const sorting = meshes => [...meshes].sort((a, b) => collator.compare(a.uuid, b.uuid)).map(mesh => meshes.indexOf(mesh)).join(' ');
/** The copy of `original` among `copies`. */
const copyOf = (copies, original) => copies.find(copy => copy.userData.sourceId === original.uuid);
/** Points filling the box from `min` to `max`, `n` to a side. */
function samples(min, max, n = 36) {
  const points = new Float32Array(n * n * n * 3);
  let at = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++)
    for (const [axis, step] of [i, j, k].entries()) points[at++] = min[axis] + (step + .5) / n * (max[axis] - min[axis]);
  return points;
}
/** The field of the shapes among `models` (in a scene of `objects`) at `points`, as the mesher folds it (sdf.ts sdfFieldAt). */
const fieldOf = (models, objects, points) => sdfFieldAt(wasm, models.filter(object => isSDF(object) && !isObjectHidden(object, objects)), objects)(points);
/** How two fields differ, sample for sample: how many samples differ by more than `tolerance`, the most any does, and how
 * deep the deepest sample lies that is inside one form and outside the other. */
function strays(a, b, tolerance = 0) {
  let differing = 0, most = 0, deepest = 0;
  for (let i = 0; i < a.length; i++) {
    const apart = Math.abs(a[i] - b[i]);
    if (!(apart <= tolerance)) differing++;
    if (apart > most) most = apart;
    if (a[i] < 0 !== b[i] < 0 && apart > tolerance) deepest = Math.max(deepest, Math.min(Math.abs(a[i]), Math.abs(b[i])));
  }
  return { differing, most, deepest };
}
const said = ({ differing, most, deepest }) => `${differing} samples differ, by up to ${most.toFixed(4)}; the surface moves up to ${deepest.toFixed(4)} deep`;

// A pot's shapes: blends of three sizes, and a handle stretched three times along x (a torus keeps its stretch in its own
// space, so its blend reaches three times as far along it: sdf.ts expandedBounds).
const pot = () => [
  shape('sdf-sphere', 'Body', { radius: .6, blend: .05 }),
  shape('sdf-sphere', 'Shoulder', { radius: .5, blend: .5 }, { position: [.7, 0, 0] }),
  shape('sdf-cube', 'Lug', { width: .6, height: .6, depth: .6, blend: .25 }, { position: [.35, .6, 0], rotation: [.3, .5, .2] }),
  shape('sdf-torus', 'Handle', { majorRadius: .3, tubeRadius: .1, blend: .5 }, { position: [.3, -.55, 0], scale: [3, 1, 1] })];
const aroundPot = samples([-1.6, -1.4, -1.2], [2.2, 1.6, 1.2]);

test('shapes of different blends pasted together fold as their originals do: the copy is the form, sample for sample', () => {
  const faults = [];
  for (const seeding of SEEDINGS) seeded(seeding, () => {
    const shapes = pot(), objects = [...shapes], tools = page(objects);
    tools.select(shapes); tools.copy(); tools.paste();
    const copies = objects.slice(shapes.length);
    assert.deepEqual(copies.map(copy => copy.userData.sourceId), shapes.map(mesh => mesh.uuid), 'each shape has its copy');
    // In the copy's own place, which is its original's (Paste puts a copy where its original stands): each on its own.
    const stray = strays(fieldOf(shapes, objects, aroundPot), fieldOf(copies, objects, aroundPot));
    if (sorting(copies) !== sorting(shapes) || stray.differing) faults.push(`ids ${seeding}: the originals sort ${sorting(shapes)}, their copies ${sorting(copies)}; ${said(stray)}`);
  });
  assert.deepEqual(faults, [], 'the copies sort among themselves as their originals do, and their form is the same to the last sample');
});

test('shapes duplicated together (Shift+drag) and moved away fold as their originals do', () => {
  const faults = [];
  for (const seeding of SEEDINGS) seeded(seeding, () => {
    const shapes = pot(), set = group('Pot', shapes), objects = [set, ...shapes], tools = page(objects);
    tools.select(shapes);
    const { copies, originals } = tools.duplicate();
    assert.deepEqual(originals, shapes);
    assert.ok(copies.every(copy => copy.userData.parentId === set.uuid), 'a duplicate stays beside its original, in its group');
    // The drag: the copies moved 3 along x. Each sample of the copy there against its original's here (the move itself
    // rounds a sample differently in the sixth decimal place; the order moved them by hundredths).
    for (const copy of copies) { copy.position.x += 3; copy.updateMatrixWorld(); }
    const moved = aroundPot.map((value, i) => i % 3 ? value : value + 3);
    const stray = strays(fieldOf(shapes, objects, aroundPot), fieldOf(copies, objects, moved), 1e-5);
    if (sorting(copies) !== sorting(shapes) || stray.differing) faults.push(`ids ${seeding}: the originals sort ${sorting(shapes)}, their copies ${sorting(copies)}; ${said(stray)}`);
  });
  assert.deepEqual(faults, []);
});

test('the mesher is handed a copy\'s shapes in the order of their originals, cutters too', () => {
  for (const seeding of SEEDINGS) seeded(seeding, () => {
    const shapes = pot(), holes = [shape('sdf-sphere', 'Mouth', { radius: .3, operation: 'subtract' }, { position: [0, .5, 0] }),
      shape('sdf-sphere', 'Spout hole', { radius: .2, blend: .1, operation: 'subtract' }, { position: [.2, .6, 0] })];
    // (Two more apart from the pot, each a form of its own: the forms come in an order that follows the ids too.)
    const apart = [shape('sdf-sphere', 'Saucer', { radius: .5 }, { position: [0, -6, 0] }), shape('sdf-sphere', 'Lid', { radius: .3 }, { position: [0, 6, 0] })];
    const all = [...shapes, ...holes, ...apart], objects = [...all], tools = page(objects);
    tools.select(all); tools.copy(); tools.paste();
    const copies = objects.slice(all.length);
    // (sdfGroups: each connected form's shapes as they are folded, its solids first.)
    const folded = (models, named) => sdfGroups(models, objects, objects).map(form => form.map(entry => named(entry.mesh)).join(' '));
    assert.deepEqual(folded(copies, copy => all.find(mesh => mesh.uuid === copy.userData.sourceId).name), folded(all, mesh => mesh.name), `ids ${seeding}`);
  });
});

test('a group copied whole with a cutter in it, as a Slice copies what it cuts, folds as the form does', () => {
  const faults = [];
  for (const seeding of SEEDINGS) seeded(seeding, () => {
    const shapes = pot(), hole = shape('sdf-sphere', 'Mouth', { radius: .3, blend: .1, operation: 'subtract' }, { position: [0, .5, 0] });
    // (A Slice's own cutter: a hard box, its face through the form.)
    const cutter = shape('sdf-cube', 'Line cut 1', { width: 2, height: 2, depth: 2, blend: 0, operation: 'subtract', hardCut: true }, { position: [-3.8, 0, 0], scale: [4, 4, 4] });
    const set = group('Pot', [...shapes, hole, cutter]), objects = [set, ...shapes, hole, cutter], tools = page(objects);
    const copies = tools.placeCopies(tools.clipboardEntries([set]));
    const piece = copyOf(copies, set);
    const stray = strays(fieldOf(withDescendants([set], objects), objects, aroundPot), fieldOf(withDescendants([piece], objects), objects, aroundPot));
    if (stray.differing) faults.push(`ids ${seeding}: ${said(stray)}`);
  });
  assert.deepEqual(faults, []);
});

// Groups that cut (a null set to Subtract or Intersect: all beneath it is one cutting shape, sdf-scope.ts) cut in the
// order of their ids too, where they meet: sdfScopeEncode gives the groups their bits in that order, and Rust cuts
// by the bits (rust/src/scope.rs). Two bites that meet inside a body, each a group of its own with its own blend:
const bitten = () => {
  const body = shape('sdf-sphere', 'Body', { radius: 1, blend: .3 });
  const upper = shape('sdf-sphere', 'Upper bite', { radius: .45, blend: .3 }, { position: [.8, .25, 0] }), lower = shape('sdf-sphere', 'Lower bite', { radius: .45, blend: .1 }, { position: [.8, -.25, 0] });
  const bites = [group('Upper', [upper], { sdf: { operation: 'subtract', blend: .3 } }), group('Lower', [lower], { sdf: { operation: 'subtract', blend: .1 } })];
  const set = group('Pot', [body, ...bites]);
  return { set, bites, objects: [set, body, ...bites, upper, lower] };
};
const aroundBites = samples([-.2, -1.1, -.9], [1.5, 1.1, .9]);

test('groups that cut, copied together, cut in the order their originals do', () => {
  const faults = [];
  for (const seeding of SEEDINGS) seeded(seeding, () => {
    const { set, bites, objects } = bitten(), tools = page(objects);
    tools.select(set); tools.copy(); tools.paste();
    const piece = copyOf(objects, set), copies = bites.map(bite => copyOf(objects, bite));
    const stray = strays(fieldOf(withDescendants([set], objects), objects, aroundBites), fieldOf(withDescendants([piece], objects), objects, aroundBites));
    if (sorting(copies) !== sorting(bites) || stray.differing) faults.push(`ids ${seeding}: the groups sort ${sorting(bites)}, their copies ${sorting(copies)}; ${said(stray)}`);
  });
  assert.deepEqual(faults, [], 'the copied groups sort as their originals do, and what they cut is the same to the last sample');
});

test('groups that cut share out the ids drawn for them; a plain group, a Shell and a Panel cut keep the ids they drew', () => {
  const cuts = object => object.userData.kind === 'null' && ['subtract', 'intersect'].includes(object.userData.sdf?.operation);
  /** The bitten pot with a plain group, a Shell and a Panel cut in it too, pasted by the page `before` or now. */
  const pasted = (seeding, before) => seeded(seeding, () => {
    const { set, bites, objects } = bitten();
    const lid = shape('sdf-sphere', 'Lid', { radius: .3 }, { position: [0, 1.2, 0] }), knob = shape('sdf-sphere', 'Knob', { radius: .1 }, { position: [0, 1.5, 0] });
    const others = [group('Plain', [lid]), group('Hollow', [knob], { sdf: { operation: 'shell', wall: .05, blend: 0 } }), helper('null', 'Panel Cut 1', null, { sdf: { operation: 'panel' } })];
    for (const other of others) other.userData.parentId = set.uuid;
    objects.push(...others, lid, knob);
    const count = objects.length, tools = page(objects, { before });
    tools.select(set); tools.copy(); tools.paste();
    return { objects, bites, copies: objects.slice(count), next: THREE.MathUtils.generateUUID() };
  });
  let dealt = 0;
  for (const seeding of SEEDINGS) {
    const was = pasted(seeding, true), now = pasted(seeding, false), ids = copies => copies.map(copy => copy.uuid);
    assert.equal(now.next, was.next, `ids ${seeding}: the next id drawn is the same`);
    assert.deepEqual(ids(now.copies).sort(), ids(was.copies).sort(), `ids ${seeding}: the copies hold the ids drawn for them`);
    for (const [i, copy] of now.copies.entries()) if (!isSDF(copy) && !cuts(copy)) assert.equal(copy.uuid, was.copies[i].uuid, `ids ${seeding}: ${copy.name} keeps the id it drew`);
    assert.deepEqual(ids(now.copies.filter(cuts)).sort(), ids(was.copies.filter(cuts)).sort(), `ids ${seeding}: the cutting groups share out their own ids`);
    assert.deepEqual(ids(now.copies.filter(isSDF)).sort(), ids(was.copies.filter(isSDF)).sort(), `ids ${seeding}: the shapes share out theirs`);
    assert.equal(sorting(now.bites.map(bite => copyOf(now.copies, bite))), sorting(now.bites), `ids ${seeding}: the copied cutting groups sort as their originals`);
    if (now.copies.some((copy, i) => cuts(copy) && copy.uuid !== was.copies[i].uuid)) dealt++;
  }
  assert.ok(dealt > 0, 'some of the cutting groups drew their ids out of their originals\' order, and were dealt them anew');
});

// What the placing changes and what it does not, against placeCopies as it stood, the ids seeded alike for both.
/** A scene of every kind of link a copy carries, `chosen` (names) selected, pasted or duplicated by the page `before` or now. */
function linked(seeding, { before, duplicate = false, chosen = ['Set', 'Loose', 'Apart'], own = false }) {
  return seeded(seeding, () => {
    const body = shape('sdf-sphere', 'Body', { radius: .6, blend: .05 }), neck = shape('sdf-cube', 'Neck', { width: .4, height: .8, depth: .4, blend: .5 }, { position: [0, .6, 0] });
    const foot = shape('sdf-torus', 'Foot', { majorRadius: .4, tubeRadius: .1 }, { position: [0, -.5, 0], scale: [2, 1, 1] });
    const inner = group('Inner', [foot]), field = helper('field', 'Field', null, { fieldTargets: [body.uuid, neck.uuid] });
    const lattice = helper('lattice', 'Lattice', null, { lattice: { offsets: Array(81).fill(0), targets: [body.uuid] } });
    const instance = helper('instance', 'Instance', null, { instanceSourceId: neck.uuid }), scatter = helper('scatter', 'Scatter', null, { scatter: { targetId: body.uuid, count: 3 } });
    const set = group('Set', [body, neck, inner, field, lattice, instance, scatter]);
    // Beside the set: a shape a Field of its own names with one of the set's, a plain mesh, and a shape left where it is.
    const loose = shape('sdf-sphere', 'Loose', { radius: .3 }, { position: [2, 0, 0] }), stays = shape('sdf-sphere', 'Stays', { radius: .3 }, { position: [4, 0, 0] });
    const outer = helper('field', 'Outer field', null, { fieldTargets: [loose.uuid, stays.uuid] }), apart = helper('stl', 'Apart');
    const objects = [set, body, neck, inner, foot, field, lattice, instance, scatter, loose, stays, outer, apart], count = objects.length;
    const seen = new Map(), tools = page(objects, { before, own, registered: mesh => seen.set(mesh, mesh.uuid) });
    tools.select(chosen.map(name => objects.find(object => object.name === name)));
    if (duplicate) tools.duplicate(); else { tools.copy(); tools.paste(); }
    const copies = objects.slice(count), next = THREE.MathUtils.generateUUID();
    // A link as the place in the scene of what it names (an id of nothing there: as it is).
    const place = id => typeof id === 'string' ? objects.findIndex(object => object.uuid === id) : id;
    const picture = objects.map(object => ({ name: object.name, kind: object.userData.kind, visible: object.visible, parent: place(object.userData.parentId),
      field: object.userData.fieldTargets?.map(place), lattice: object.userData.lattice?.targets?.map(place),
      instance: place(object.userData.instanceSourceId), scatter: place(object.userData.scatter?.targetId), source: place(object.userData.sourceId) }));
    return { objects, copies, seen, next, picture, selected: tools.selected().map(mesh => objects.indexOf(mesh)), ids: copies.map(copy => copy.uuid) };
  });
}

for (const duplicate of [false, true]) {
  const how = duplicate ? 'duplicated' : 'pasted';
  test(`copies ${how} together keep the fresh ids drawn for them, dealt so that the shapes sort as their originals; everything else is as before`, () => {
    let dealt = 0;
    for (const seeding of SEEDINGS) {
      const was = linked(seeding, { before: true, duplicate }), now = linked(seeding, { before: false, duplicate });
      // Names, the Scene list's order, what shows, what is selected, and every link (parents, Field and Lattice targets,
      // an instance's source, a Scatter's surface): the same picture.
      assert.deepEqual(now.picture, was.picture, `ids ${seeding}: the scene is linked as before`);
      assert.deepEqual(now.selected, was.selected, `ids ${seeding}: the same copies are selected`);
      // The same ids drawn, as many and in the same order: what is drawn next is the same, and so is the set of them.
      assert.equal(now.next, was.next, `ids ${seeding}: the next id drawn is the same`);
      assert.deepEqual([...now.ids].sort(), [...was.ids].sort(), `ids ${seeding}: the copies hold the ids drawn for them`);
      assert.equal(new Set(now.objects.map(object => object.uuid)).size, now.objects.length, 'no two objects share an id');
      // Only the shapes' ids are dealt among the shapes; a group, a Field, a Lattice, an instance, a Scatter and a plain
      // mesh keep the id each drew.
      const shapes = now.copies.filter(isSDF), originals = shapes.map(copy => now.objects.find(object => object.uuid === copy.userData.sourceId));
      for (const [i, copy] of now.copies.entries()) if (!isSDF(copy)) assert.equal(copy.uuid, was.ids[i], `ids ${seeding}: ${copy.name} keeps the id it drew`);
      assert.deepEqual(shapes.map(copy => copy.uuid).sort(), was.copies.filter(isSDF).map(copy => copy.uuid).sort(), `ids ${seeding}: the shapes share out the shapes' ids`);
      assert.equal(sorting(shapes), sorting(originals), `ids ${seeding}: the copied shapes sort as their originals`);
      if (now.ids.some((id, i) => id !== was.ids[i])) dealt++;
      // Each copy's id is its own before anything reads it: registerObject is handed it with the id it keeps.
      for (const copy of now.copies) assert.equal(now.seen.get(copy), copy.uuid, `ids ${seeding}: ${copy.name} was registered with its id`);
    }
    assert.ok(dealt > 0, 'some of these copies drew their ids out of their originals\' order, and were dealt them anew');
  });
}

test('a shape copied alone, and copies that are not two shapes together, keep the very ids they drew', () => {
  for (const chosen of [['Loose'], ['Apart'], ['Inner'], ['Loose', 'Apart', 'Outer field'], ['Inner', 'Apart', 'Field', 'Lattice', 'Instance', 'Scatter']]) {
    for (const duplicate of [false, true]) for (const seeding of SEEDINGS) {
      const was = linked(seeding, { before: true, duplicate, chosen }), now = linked(seeding, { before: false, duplicate, chosen });
      assert.ok(now.copies.filter(isSDF).length < 2, 'no two shapes among them');
      assert.deepEqual(now.ids, was.ids, `${chosen.join(', ')}, ids ${seeding}: each copy has the id it had before`);
      assert.deepEqual(now.picture, was.picture); assert.equal(now.next, was.next);
    }
  }
});

// In the page, registering a copy makes its cross, ring, cage or frame, which draws ids too: between one copy's clone
// and the next, as it stood. Where shapes are dealt their ids, every copy is cloned before any is registered, so those
// ids are drawn after the copies' own: as many in all, and nothing of the scene differs but which ids the copies hold.
test('registered by the page\'s own helpers, which draw ids too: as many ids are drawn, the scene is linked as before, and a placing with nothing to deal is untouched', () => {
  for (const duplicate of [false, true]) for (const seeding of SEEDINGS) {
    const was = linked(seeding, { before: true, duplicate, own: true }), now = linked(seeding, { before: false, duplicate, own: true });
    assert.ok(now.copies.every(copy => copy.children.length === (copy.userData.kind === 'instance' || copy.userData.kind === 'stl' ? 0 : 1)), 'each copy has its cross, ring, cage or frame');
    assert.deepEqual(now.picture, was.picture, `ids ${seeding}: the scene is linked as before`);
    assert.deepEqual(now.selected, was.selected);
    assert.equal(now.next, was.next, `ids ${seeding}: as many ids were drawn`);
    assert.equal(new Set(now.objects.map(object => object.uuid)).size, now.objects.length, 'no two objects share an id');
    const shapes = now.copies.filter(isSDF), originals = shapes.map(copy => now.objects.find(object => object.uuid === copy.userData.sourceId));
    assert.equal(sorting(shapes), sorting(originals), `ids ${seeding}: the copied shapes sort as their originals`);
    for (const copy of now.copies) assert.equal(now.seen.get(copy), copy.uuid, `ids ${seeding}: ${copy.name} was registered with its id`);
  }
  for (const chosen of [['Loose'], ['Inner'], ['Inner', 'Apart', 'Field', 'Lattice', 'Instance', 'Scatter']]) for (const duplicate of [false, true]) for (const seeding of SEEDINGS.slice(0, 3)) {
    const was = linked(seeding, { before: true, duplicate, chosen, own: true }), now = linked(seeding, { before: false, duplicate, chosen, own: true });
    assert.deepEqual(now.ids, was.ids, `${chosen.join(', ')}, ids ${seeding}: each copy has the id it had before`);
    assert.deepEqual(now.picture, was.picture); assert.equal(now.next, was.next);
  }
});

test('shapes pasted after their originals were deleted still sort as those did', () => {
  for (const seeding of SEEDINGS) seeded(seeding, () => {
    const shapes = pot(), objects = [...shapes], tools = page(objects);
    tools.select(shapes); tools.copy();
    const before = fieldOf(shapes, objects, aroundPot), sorted = sorting(shapes);
    objects.length = 0;
    tools.paste();
    assert.equal(sorting(objects), sorted, `ids ${seeding}`);
    assert.equal(strays(before, fieldOf(objects, objects, aroundPot)).differing, 0, `ids ${seeding}: the form that was copied`);
    // Pasted again, beside the first: each paste draws ids of its own and sorts the same.
    tools.paste();
    assert.equal(sorting(objects.slice(shapes.length)), sorted, `ids ${seeding}, pasted twice`);
    assert.equal(new Set(objects.map(object => object.uuid)).size, 2 * shapes.length);
  });
});

test('a copy whose original cannot be told keeps the id it drew, and the other shapes are dealt theirs', () => {
  for (const seeding of SEEDINGS) {
    const place = before => seeded(seeding, () => {
      const shapes = pot(), objects = [...shapes], tools = page(objects, { before }), entries = tools.clipboardEntries(shapes);
      delete entries[1].userData.sourceId;
      return { shapes, copies: tools.placeCopies(entries), next: THREE.MathUtils.generateUUID() };
    });
    const was = place(true), now = place(false), told = [0, 2, 3];
    assert.equal(now.copies[1].uuid, was.copies[1].uuid, `ids ${seeding}: the one that names no original`);
    assert.deepEqual(told.map(i => now.copies[i].uuid).sort(), told.map(i => was.copies[i].uuid).sort());
    assert.equal(sorting(told.map(i => now.copies[i])), sorting(told.map(i => now.shapes[i])), `ids ${seeding}: the others sort as their originals`);
    assert.equal(now.next, was.next);
  }
});

test('undo and redo of a paste bring back the copies with the ids they were dealt', () => {
  seeded(12, () => {
    const shapes = pot(), objects = [...shapes];
    // The page's history over the scene as scene-state.ts keeps it: each object's id is its row's.
    const restore = rows => { objects.length = 0; objects.push(...rows.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()))); };
    const history = createHistory(() => captureSceneObjects(objects), restore, rows => JSON.stringify(rows.map(row => [row.id, row.parentId, row.name])));
    const tools = page(objects, { history });
    tools.select(shapes); tools.copy(); tools.paste();
    const pasted = objects.map(mesh => mesh.uuid), copies = objects.slice(shapes.length);
    assert.equal(copies.length, shapes.length);
    assert.equal(sorting(copies), sorting(shapes), 'the copies sort as their originals');
    history.undo();
    assert.deepEqual(objects.map(mesh => mesh.uuid), shapes.map(mesh => mesh.uuid), 'undone: the originals alone');
    history.redo();
    assert.deepEqual(objects.map(mesh => mesh.uuid), pasted, 'redone: the same copies with the same ids');
    assert.equal(sorting(objects.slice(shapes.length)), sorting(objects.slice(0, shapes.length)), 'and in the same order');
  });
});
