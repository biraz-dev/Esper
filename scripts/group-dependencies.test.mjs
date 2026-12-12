import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// What a group stands for when an instance shows it or Export STL writes it
// (src/instances.ts instanceModels, src/export-selection.ts), and what exact
// commands wait for (src/progressive-sdf.ts withCurrent): every model in it,
// hidden ones included, through instance chains, each once.
const { instanceModels, resolveInstanceSources } = await load('instances');
const { exportObjects, exportSDFSources, shellForm } = await load('export-selection');
const { createProgressiveSDF } = await load('progressive-sdf');
const { createModifiers } = await load('modifiers');
const { sdfSeed, isSDF } = await load('sdf');

function mesh(kind, parent = null, extra = {}) {
  const object = new THREE.Mesh(kind.startsWith('sdf-') ? sdfSeed() : new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind, parentId: parent?.uuid ?? null, ...(kind.startsWith('sdf-') ? { sdf: { blend: .25, operation: 'union' } } : {}), ...extra };
  return object;
}
const group = (parent = null) => mesh('null', parent);
// Hidden as the app hides it: the document flag, and the display flag it sets.
const hide = (...objects) => objects.forEach(object => { object.userData.hidden = true; object.visible = false; });
const instanceOf = (source, parent = null) => mesh('instance', parent, { instanceSourceId: source.uuid });

test('an instance of a picked group stands for every model in it, hidden ones too; chains and repeats once each', () => {
  const g = group(), a = mesh('sdf-sphere', g), inner = group(g), b = mesh('cube', inner), lattice = mesh('lattice', g);
  hide(b);
  const copy = instanceOf(g), again = instanceOf(copy), plain = mesh('instance', a);
  // A group holding an instance of its own member: the member counts once.
  const echo = instanceOf(a, g);
  const objects = [g, a, inner, b, lattice, echo, copy, again, plain];
  const links = resolveInstanceSources(objects);
  assert.deepEqual(instanceModels(copy, objects, links), [a, b]);
  assert.deepEqual(instanceModels(again, objects, links), [a, b], 'through an instance of the instance');
  assert.deepEqual(instanceModels(plain, objects, links), [a], 'an outliner link stands for its one source');
  assert.deepEqual(instanceModels(b, objects, links), [b], 'a model stands for itself');
  // Missing or cyclic sources stand for nothing.
  const lost = mesh('instance', null, { instanceSourceId: 'gone' });
  const loopA = mesh('instance'), loopB = instanceOf(loopA); loopA.userData.instanceSourceId = loopB.uuid;
  const broken = [...objects, lost, loopA, loopB];
  assert.deepEqual(instanceModels(lost, broken), []);
  assert.deepEqual(instanceModels(loopA, broken), []);
});

test('Export STL of a selected group writes what is shown in it, each object once; hidden objects are left out', () => {
  const g = group(), a = mesh('sdf-sphere', g), b = mesh('cube', g), nested = group(g), c = mesh('sdf-cube', nested), loose = mesh('cube');
  const objects = [g, a, b, nested, c, loose];
  // The Group command selects the new null alone.
  assert.deepEqual(exportObjects([g], objects), [g, a, b, nested, c]);
  assert.deepEqual(exportObjects([g, a], objects), [g, a, b, nested, c], 'an explicitly selected child once');
  assert.deepEqual(exportObjects([], objects), objects, 'nothing selected: the whole scene');
  // Hidden objects are out of the scene: not exported, alone, in a selected group or beneath a hidden group.
  hide(b);
  assert.deepEqual(exportObjects([g], objects), [g, a, nested, c]);
  assert.deepEqual(exportObjects([], objects), [g, a, nested, c, loose]);
  assert.deepEqual(exportObjects([b], objects), []);
  hide(nested);
  assert.deepEqual(exportObjects([g], objects), [g, a]);
  assert.deepEqual(exportObjects([c], objects), [], 'hidden by its group');
  // One only isolated out of view still is: isolation is a way of looking.
  for (const object of [b, nested]) { delete object.userData.hidden; object.visible = true; }
  nested.userData.isolatedOut = true;
  assert.deepEqual(exportObjects([g], objects), [g, a, b, nested, c]);
  delete nested.userData.isolatedOut;
  // A model with children is itself; a modifier its deformed objects (unchanged).
  const parent = mesh('cube'), child = mesh('cube', parent), radial = mesh('radial'), arrayed = mesh('sdf-sphere', radial);
  const more = [parent, child, radial, arrayed];
  assert.deepEqual(exportObjects([parent], more), [parent]);
  assert.deepEqual(exportObjects([radial], more), [radial, arrayed]);
});

test('the Hollower\'s SDF shell is made of the form it was opened on, whatever is selected by then', () => {
  const g = group(), vase = mesh('sdf-sphere', g), lid = mesh('sdf-box'), baked = mesh('stl'), objects = [vase, g, lid];
  Object.entries({ g, vase, lid, baked }).forEach(([name, object]) => { object.name = name; });
  const form = (...given) => shellForm(...given).map(object => object.name);
  // The Shell command: the selection, or with nothing selected the scene's top-level objects.
  assert.deepEqual(form([vase], objects), ['vase']);
  assert.deepEqual(form([], objects), ['g', 'lid']);
  // Opened on the vase. Its Bake mesh adds a mesh and selects it: the shell is still the vase's.
  const opened = shellForm([vase], objects);
  objects.push(baked);
  assert.deepEqual(form([baked], objects, opened), ['vase']);
  // A click on another form in the Scene list while the panel is open.
  assert.deepEqual(form([lid], objects, opened), ['vase']);
  assert.deepEqual(form([], objects, opened), ['vase']);
  // Opened with nothing selected: the scene as it was then, not the mesh baked since.
  objects.pop();
  const scene = shellForm([], objects);
  objects.push(baked);
  assert.deepEqual(form([baked], objects, scene), ['g', 'lid']);
  // Something of the form no longer in the scene is left out.
  objects.splice(objects.indexOf(lid), 1);
  assert.deepEqual(form([baked], objects, scene), ['g']);
});

test('Export STL remeshes the SDFs an instance of a picked group shows, at export detail, hidden ones included', () => {
  const g = group(), a = mesh('sdf-sphere', g), b = mesh('sdf-cube', g), plain = mesh('cube', g);
  hide(g, a);
  const copy = instanceOf(g), copyOfCopy = instanceOf(copy), single = mesh('sdf-sphere'), direct = instanceOf(single);
  const objects = [g, a, b, plain, copy, copyOfCopy, single, direct];
  assert.deepEqual(exportSDFSources([copy], objects, isSDF), [a, b]);
  assert.deepEqual(exportSDFSources([copyOfCopy, copy, b], objects, isSDF), [a, b], 'nested instances, each source once');
  assert.deepEqual(exportSDFSources([direct, plain], objects, isSDF), [single], 'a single source as before; ordinary meshes need none');
  assert.equal(a.visible, false, 'visibility is left as it is');
});

// The progressive evaluator with a worker whose jobs finish when told.
const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
const buffers = job => job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
  vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) }));
function deferred() { const requests = []; return { requests, run(job, key) { return new Promise((resolve, reject) => requests.push({ job, key, resolve, reject })); }, cancel() {} }; }
function setup(objects, runner) {
  const scene = new THREE.Scene(); scene.add(...objects);
  const sdf = createProgressiveSDF({}, objects, () => {}, runner, () => {}), mods = createModifiers(objects, () => {}, sdf.geometry, sdf.sharedEvaluation);
  return { sdf, mods, dispose() { sdf.dispose(); mods.dispose(); } };
}
const meshed = (runner, model) => runner.requests.some(request => request.job.objects.some(object => object.id === model.uuid));

test('a command on an instance of a picked group waits for its SDF members, meshing hidden ones without showing them', async () => {
  const g = group(), a = mesh('sdf-sphere', g), b = mesh('sdf-sphere', g);
  hide(a); b.position.x = 3;
  const copy = instanceOf(g), nested = instanceOf(copy);
  copy.position.x = 10; nested.position.x = 20;
  for (const target of [copy, nested]) {
    const runner = deferred(), system = setup([g, a, b, copy, nested], runner);
    let ran = false;
    const command = system.sdf.withCurrent(() => { ran = true; }, undefined, [target]);
    await tick();
    assert.equal(ran, false, 'it waits while the members are meshed');
    assert(meshed(runner, a), 'the hidden member is meshed for it');
    for (const request of runner.requests) request.resolve(buffers(request.job));
    await command;
    assert(ran); assert.equal(a.visible, false);
    system.dispose();
  }
});

test('a group of ordinary meshes keeps the fast path: an instance of it needs no SDF evaluation', async () => {
  const g = group(), a = mesh('cube', g), b = mesh('suzanne', g), copy = instanceOf(g), runner = deferred(), system = setup([g, a, b, copy], runner);
  let ran = false;
  await system.sdf.withCurrent(() => { ran = true; }, undefined, [copy]);
  assert(ran); assert.equal(runner.requests.length, 0);
  system.dispose();
});

test('a visible instance of a hidden picked group has its SDF members meshed', async () => {
  const g = group(), a = mesh('sdf-sphere', g), copy = instanceOf(g);
  hide(g, a); copy.position.x = 4;
  const runner = deferred(), system = setup([g, a, copy], runner);
  system.sdf.update(false); await tick();
  assert(meshed(runner, a), 'the instance shows it, so it is meshed');
  assert.equal(a.visible, false);
  for (const request of runner.requests) request.resolve(buffers(request.job));
  system.dispose();
});
