import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// "Hidden shapes take no part", checked on paths outside the live mesher
// (sdf-visibility.test.mjs covers that): Slice, what Matrix checks, what
// Shell takes with nothing selected, and what sizes a new Lattice or Field,
// a new Panel cut's keys and a new Shell's wall.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const { sdfFormParts, sdfPreviewShapes, sdfSeed, normalizeSDFMeshing } = await load('sdf');
const { sliceSDF, sliceTargets, sliceRefusal, sliceLeftOut } = await load('sdf-slice');
const { shellForm, defaultShellWall } = await load('export-selection');
const { primitiveBounds } = await load('sdf-primitives');
const { modifierFit } = await load('object-extent');
const { panelDefaults } = await load('panel-cuts');
const { isObjectVisible, isolateSelection, exitIsolation } = await load('object-visibility');

function model(kind, x = 0, parameters = {}) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  object.position.x = x; object.updateMatrixWorld();
  return object;
}
function group(parameters) {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'null', ...(parameters ? { sdf: parameters } : {}) };
  return object;
}
function volume(geometry) {
  const p = geometry.getAttribute('position'), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let sum = 0;
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    sum += a.dot(b.clone().cross(c)) / 6;
  }
  return sum;
}

test('Slice with only its cutter selected leaves hidden shapes and hidden cutters out, as it leaves them in the scene', () => {
  const sphere = model('sphere'), cutter = model('cube', 0, { operation: 'subtract' });
  cutter.scale.set(.2, 3, 3); cutter.updateMatrixWorld();
  // A hidden sphere to the side, a hidden cutter through the sphere, and a
  // shape under a hidden group: none of them is part of what is shown.
  const hiddenSphere = model('sphere', 3); hiddenSphere.userData.hidden = true;
  const hiddenCutter = model('cube', .7, { operation: 'subtract' }); hiddenCutter.userData.hidden = true;
  const folder = group(); folder.userData.hidden = true;
  const under = model('sphere', -3); under.userData.parentId = folder.uuid;
  const objects = [sphere, hiddenSphere, hiddenCutter, folder, under, cutter];
  const targets = sliceTargets([cutter], objects);
  assert.deepEqual(targets, [sphere], 'only what is shown is sliced (and so taken out of the scene)');
  // Selected with the cutter, a hidden shape takes no part either (as Export STL leaves it out).
  assert.deepEqual(sliceTargets([sphere, hiddenSphere, cutter], objects), [sphere]);
  // Shown, they are sliced as before.
  hiddenSphere.userData.hidden = false; hiddenCutter.userData.hidden = false; folder.userData.hidden = false;
  assert.deepEqual(sliceTargets([cutter], objects), [sphere, hiddenSphere, hiddenCutter, under]);
  assert.deepEqual(sliceTargets([sphere, hiddenSphere, cutter], objects), [sphere, hiddenSphere]);
  // The pieces hold the sphere alone: the hidden cutter cuts nothing.
  hiddenSphere.userData.hidden = true; hiddenCutter.userData.hidden = true; folder.userData.hidden = true;
  const meshing = normalizeSDFMeshing({});
  const [outside, inside] = sliceSDF(wasm, sliceTargets([cutter], objects), cutter, objects, meshing);
  const [alone, aloneInside] = sliceSDF(wasm, [sphere], cutter, [sphere, cutter], meshing);
  assert(Math.abs(volume(outside) - volume(alone)) < 1e-6, `${volume(outside)} against ${volume(alone)}`);
  assert(Math.abs(volume(inside) - volume(aloneInside)) < 1e-6);
  [outside, inside, alone, aloneInside].forEach(geometry => geometry.dispose());
});

test('Slice refuses a hidden cutter selected last, and names it: a hidden cutter cuts nothing', () => {
  const sphere = model('sphere'), cutter = model('cube', 0, { operation: 'subtract' });
  sphere.name = 'Pot'; cutter.name = 'Saw';
  const objects = [sphere, cutter];
  // Shown, the cutter slices as before: nothing refuses it.
  assert.equal(sliceRefusal([sphere, cutter], objects), null);
  assert.equal(sliceRefusal([cutter], objects), null);
  // Hidden by its own eye: refused, with the cutter named, whether targets are selected or not.
  cutter.userData.hidden = true;
  assert.equal(sliceRefusal([sphere, cutter], objects), 'Saw is hidden, and a hidden cutter cuts nothing · Show it, or select a shown cutter last');
  assert.equal(sliceRefusal([cutter], objects), 'Saw is hidden, and a hidden cutter cuts nothing · Show it, or select a shown cutter last');
  // The cutter alone selected slices every other shape: all of them hidden, that is said.
  cutter.userData.hidden = false; sphere.userData.hidden = true;
  assert.equal(sliceRefusal([cutter], objects), 'every other shape is hidden, and hidden shapes take no part · Show one to slice it');
  sphere.userData.hidden = false; cutter.userData.hidden = true;
  // Hidden by a closed group: the group is named, as its eye is the one to open.
  cutter.userData.hidden = false;
  const folder = group(); folder.name = 'Tools'; folder.userData.hidden = true; cutter.userData.parentId = folder.uuid;
  objects.push(folder);
  assert.equal(sliceRefusal([sphere, cutter], objects), 'Saw (in hidden Tools) is hidden, and a hidden cutter cuts nothing · Show it, or select a shown cutter last');
  // The cutter comes first even when its targets are hidden too.
  sphere.userData.hidden = true;
  assert.match(sliceRefusal([sphere, cutter], objects), /^Saw \(in hidden Tools\) is hidden, and a hidden cutter/);
  [sphere, cutter, folder].forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

test('Slice with only hidden targets beside its cutter names them, instead of the general words', () => {
  const pot = model('sphere'), lid = model('sphere', 1.5), cutter = model('cube', 0, { operation: 'subtract' });
  pot.name = 'Pot'; lid.name = 'Lid'; cutter.name = 'Saw';
  const objects = [pot, lid, cutter];
  pot.userData.hidden = true;
  assert.equal(sliceRefusal([pot, cutter], objects), 'Pot is hidden, and hidden shapes take no part · Show it to slice it');
  lid.userData.hidden = true;
  assert.equal(sliceRefusal([pot, lid, cutter], objects), 'Pot and Lid are hidden, and hidden shapes take no part · Show them to slice them');
  const third = model('sphere', -1.5); third.name = 'Foot'; third.userData.hidden = true; objects.push(third);
  assert.equal(sliceRefusal([pot, lid, third, cutter], objects), 'Pot, Lid and Foot are hidden, and hidden shapes take no part · Show them to slice them');
  // Hidden by a closed group, the group is named.
  const folder = group(); folder.name = 'Old'; folder.userData.hidden = true; objects.push(folder);
  pot.userData.hidden = false; pot.userData.parentId = folder.uuid;
  assert.equal(sliceRefusal([pot, cutter], objects), 'Pot (in hidden Old) is hidden, and hidden shapes take no part · Show it to slice it');
  // A shown target beside a hidden one: no refusal; the shown one slices as before, and the hidden one takes no part.
  lid.userData.hidden = false;
  assert.equal(sliceRefusal([pot, lid, cutter], objects), null);
  assert.deepEqual(sliceTargets([pot, lid, cutter], objects), [lid]);
  // Nothing hidden that was selected: the general words stay the mesher's (sliceSDF's own check), not this.
  assert.equal(sliceRefusal([lid, cutter], objects), null);
  // ...and the Slice's line says which selected ones were left out (the owner's word, 12 December).
  assert.equal(sliceLeftOut([pot, lid, cutter], objects), 'Pot (in hidden Old) is hidden and was left out');
  assert.equal(sliceLeftOut([pot, lid, third, cutter], objects), 'Pot (in hidden Old) and Foot are hidden and were left out');
  assert.equal(sliceLeftOut([lid, cutter], objects), null, 'nothing hidden was selected: nothing to say');
  assert.equal(sliceLeftOut([cutter], objects), null, 'with only the cutter selected the whole scene is sliced: hidden shapes are not listed');
  assert.equal(sliceLeftOut([], objects), null);
  [pot, lid, cutter, third, folder].forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

test('Slice (main-create.ts cutSDF) asks sliceRefusal before it prepares anything, and says its words', () => {
  const main = readFileSync(new URL('../src/main-create.ts', import.meta.url), 'utf8');
  const start = main.indexOf('  async function cutSDF() {'), end = main.indexOf('sliceSDFAsync(', start);
  assert.ok(start >= 0 && end > start, 'main-create.ts still holds cutSDF, which calls sliceSDFAsync');
  const before = main.slice(start, end);
  assert.match(before, /const refusal = sliceRefusal\(getSelected\(\), objects\);\s*if \(refusal\) \{ report\(`Slice: \$\{refusal\}`\); return; \}/);
  assert.ok(before.indexOf('sliceRefusal(') < before.indexOf('workplane.cancel()'), 'refused before the workplane or a drawing is touched');
  // The selected hidden targets left out are named in the line that says the Slice is done, read before the selection moves to the pieces
  // (with the Cages it waited for, sliced as drawn: `left`).
  const body = main.slice(start, main.indexOf('\n  }\n', start));
  assert.match(body, /const leftOut = sliceLeftOut\(getSelected\(\), objects, left\);/);
  assert.ok(body.indexOf('sliceLeftOut(') < body.indexOf('selection.select('), 'read before the selection changes');
  assert.match(body, /report\(`Slice · Two independent mesh objects created\$\{leftOut \? ` · \$\{leftOut\}` : ''\} · Undo restores the editable SDF sources`\)/);
});

test('Matrix checks the form the display draws: a cutting group isolated out of view still cuts it; hidden, it does not', () => {
  const sphere = model('sphere');
  const cutting = group({ blend: 0, operation: 'subtract' });
  const bite = model('sphere', .9, { radius: .5 }); bite.userData.parentId = cutting.uuid;
  const cutter = model('cube', -.9, { operation: 'subtract' });
  const objects = [sphere, cutting, bite, cutter];
  const drawn = () => sdfPreviewShapes(objects, new Set([sphere])).flatMap(source => source ? source.shapes.map(shape => shape.mesh) : []);
  const same = () => assert.deepEqual(new Set(sdfFormParts(objects)), new Set(drawn()));
  assert.deepEqual(new Set(drawn()), new Set([sphere, bite, cutter])); same();
  // The sphere isolated: the cutters, and the cutting group's shape, go on cutting.
  cutting.userData.isolatedOut = true; bite.userData.isolatedOut = true; cutter.userData.isolatedOut = true;
  assert.deepEqual(new Set(drawn()), new Set([sphere, bite, cutter])); same();
  // The cutting group's eye closed: it takes no part, there or here.
  cutting.userData.isolatedOut = false; bite.userData.isolatedOut = false; cutter.userData.isolatedOut = false;
  cutting.userData.hidden = true;
  assert.deepEqual(new Set(drawn()), new Set([sphere, cutter])); same();
  // A shape isolated out of view is not drawn, nor checked.
  cutting.userData.hidden = false; sphere.userData.isolatedOut = true;
  const extra = model('sphere', 4); objects.push(extra);
  assert(!sdfFormParts(objects).includes(sphere));
  objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

test('Shell with nothing selected takes what is shown: a hidden object at the top stays out of it', () => {
  // The Shell command (shellSelection in main.ts) groups shellForm's objects in a new Shell, and refuses the
  // whole Shell when one of them holds a mesh: a hidden reference mesh refused it, and with only hidden shapes it
  // made a Shell of what is not shown. Bake SDF's form, with nothing selected, was already the shown ones.
  const vase = model('sphere'), lid = model('cube', 3);
  const reference = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial());
  reference.userData = { kind: 'stl', hidden: true };
  // What a bake hid in a group ("· originals"): the group hidden, its shapes hidden by it.
  const originals = group(); originals.userData.hidden = true;
  const old = model('sphere', -3); old.userData.parentId = originals.uuid;
  const objects = [vase, reference, originals, old, lid];
  assert.deepEqual(shellForm([], objects), [vase, lid]);
  // Shown again, they are the scene's, as before.
  reference.userData.hidden = false; originals.userData.hidden = false;
  assert.deepEqual(shellForm([], objects), [vase, reference, originals, lid]);
  // An isolated-out one is still the scene's (isolation is only a way of looking), and a selection is the
  // Shell's whatever is hidden in it, as before.
  lid.userData.isolatedOut = true; reference.userData.hidden = true;
  assert.deepEqual(shellForm([], objects), [vase, originals, lid]);
  assert.deepEqual(shellForm([reference, vase], objects), [reference, vase]);
  // Nothing shown at the top: nothing for a Shell ("Nothing shown to hollow: the SDF shapes are hidden").
  vase.userData.hidden = true; originals.userData.hidden = true; lid.userData.hidden = true;
  assert.deepEqual(shellForm([], objects), []);
  [vase, reference, originals, old, lid].forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

test('a new Lattice or Field fits what is shown: a hidden shape, mesh or cutter does not stretch its cage', () => {
  // addModifier (main.ts) sizes the cage, or the Field's sphere, by modifierFit's box and blend.
  const fit = (roots, objects) => { const { bounds, blend } = modifierFit(roots, objects, new THREE.Matrix4()); return [bounds.min.toArray(), bounds.max.toArray(), blend]; };
  const folder = group(), sphere = model('sphere', 0, { blend: .2 }); sphere.userData.parentId = folder.uuid;
  // Beside it in the group: a shape, a mesh, and a cutter, far off to either side.
  const far = model('cube', 6, { blend: .5 }); far.userData.parentId = folder.uuid;
  const reference = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial());
  reference.userData = { kind: 'stl', parentId: folder.uuid }; reference.position.y = 6; reference.updateMatrixWorld();
  const cutter = model('cube', -6, { operation: 'subtract' }); cutter.userData.parentId = folder.uuid;
  const alone = fit([folder], [folder, sphere]), all = fit([folder], [folder, sphere, far, reference]);
  assert.notDeepEqual(alone, all);
  const objects = [folder, sphere, far, reference, cutter];
  // Shown, the cutter is left out as a cutter, as before; the shape and the mesh count.
  assert.deepEqual(fit([folder], objects), all);
  // Hidden, none of them counts: the cage is the shown sphere's.
  for (const object of [far, reference, cutter]) object.userData.hidden = true;
  assert.deepEqual(fit([folder], objects), alone, 'the cage is the shown sphere\'s');
  assert.deepEqual(fit([folder, cutter], objects), alone, 'a hidden cutter selected too');
  // The cutter alone hidden: left out, as when it is shown (it was taken for a solid).
  far.userData.hidden = false; reference.userData.hidden = false;
  assert.deepEqual(fit([folder], objects), all);
  // Isolated out of view, they are still the scene's.
  far.userData.isolatedOut = true; reference.userData.isolatedOut = true;
  assert.deepEqual(fit([folder], objects), all);
  // Nothing shown (the group hidden): fitted to what it holds, the cutter still left out.
  delete far.userData.isolatedOut; delete reference.userData.isolatedOut;
  folder.userData.hidden = true;
  assert.deepEqual(fit([folder], objects), all);
  objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

test('a null set to Panel sizes its keys leaving hidden shapes out; one isolated out of view still counts, as on main', () => {
  // main.ts: Create's Panel cut is sized by the SDFs in view (addPanelCut's pool); a null set to Panel in the
  // Inspector by panelDefaults(objects), every SDF in the scene. The originals a bake hid, in a Shell with a
  // thinner wall, made its keys a tenth of the size.
  const shell = group({ operation: 'shell', wall: .2 }), vase = model('sphere'); vase.userData.parentId = shell.uuid;
  const originals = group(); originals.userData.hidden = true;
  const thin = group({ operation: 'shell', wall: .02 }); thin.userData.parentId = originals.uuid;
  const old = model('sphere', 3); old.userData.parentId = thin.uuid;
  const objects = [shell, vase, originals, thin, old];
  const created = () => panelDefaults(objects.filter(object => isObjectVisible(object, objects)), objects);
  assert.deepEqual(created(), { key: .12, spacing: 1, clearance: .008 });
  assert.deepEqual(panelDefaults(objects, objects), created(), 'set to Panel, the same sizes');
  // Isolated out of view, nothing hidden: isolation is only a way of looking, so the thinner wall still sizes a
  // null set to Panel, as on main; Create's Panel cut takes what is in view, as on main.
  originals.userData.hidden = false; thin.userData.isolatedOut = true; old.userData.isolatedOut = true;
  assert.deepEqual(panelDefaults(objects, objects), { key: .012, spacing: .1, clearance: .0008 }, 'set to Panel under Isolate, as on main');
  assert.deepEqual(created(), { key: .12, spacing: 1, clearance: .008 }, 'Create\'s Panel cut under Isolate, as on main');
  // Shown, the thinner wall sizes both, as before.
  delete thin.userData.isolatedOut; delete old.userData.isolatedOut;
  assert.deepEqual(created(), { key: .012, spacing: .1, clearance: .0008 });
  assert.deepEqual(panelDefaults(objects, objects), created());
  // Nothing shown: sized by what there is, as before.
  shell.userData.hidden = true; originals.userData.hidden = true;
  assert.deepEqual(panelDefaults(objects, objects), { key: .012, spacing: .1, clearance: .0008 });
  objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

test('isolating a shape does not change the keys a null set to Panel is given', () => {
  // A vase in a Shell with a 2 wall, a lid in one with a 0.5 wall: the thinner wall sizes the keys. With the vase
  // isolated, they came from the vase's wall alone, four times the size.
  const vaseShell = group({ operation: 'shell', wall: 2 }), vase = model('sphere'); vase.userData.parentId = vaseShell.uuid;
  const lidShell = group({ operation: 'shell', wall: .5 }), lid = model('cube', 3); lid.userData.parentId = lidShell.uuid;
  const objects = [vaseShell, vase, lidShell, lid], keys = { key: .3, spacing: 3, clearance: .02 };
  assert.deepEqual(panelDefaults(objects, objects), keys);
  isolateSelection([vase], objects);
  assert.equal(isObjectVisible(lid, objects), false, 'the lid is out of view');
  assert.deepEqual(panelDefaults(objects, objects), keys, 'the vase isolated, the same keys');
  exitIsolation(objects);
  assert.deepEqual(panelDefaults(objects, objects), keys);
  // Hidden, the lid takes no part (the batch's own fix): the vase's wall sizes them.
  lidShell.userData.hidden = true;
  assert.deepEqual(panelDefaults(objects, objects), { key: 1.2, spacing: 10, clearance: .08 });
  objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

test('a new Shell\'s wall is sized by the shapes it holds that are shown', () => {
  // Shell and a null set to Shell start the wall by the smallest side of what it holds (hollower.ts defaultWall: a
  // twentieth of it, to the nearest half millimetre from 10 mm up, to one significant figure under that).
  const bounds = mesh => { mesh.updateWorldMatrix(true, false); return primitiveBounds(mesh.userData.kind, mesh.userData.sdf).applyMatrix4(mesh.matrixWorld); };
  const shell = group({ operation: 'shell' }), vase = model('sphere'); vase.userData.parentId = shell.uuid;
  const alone = defaultShellWall(shell, [shell, vase], bounds);
  // A large shape hidden in it, beside the vase: it sized the vase's wall many times as thick.
  const block = model('cube'); block.scale.setScalar(10); block.updateMatrixWorld(); block.userData.parentId = shell.uuid; block.userData.hidden = true;
  const objects = [shell, vase, block];
  assert.equal(alone, .1);
  assert.equal(defaultShellWall(shell, objects, bounds), alone);
  // Shown, or isolated out of view, it is held as before: the block's wall (11.5 across, so 0.5; it was 0.6 while
  // a twentieth was rounded to one figure whatever the size).
  block.userData.hidden = false;
  assert.equal(defaultShellWall(shell, objects, bounds), .5);
  block.userData.isolatedOut = true;
  assert.equal(defaultShellWall(shell, objects, bounds), .5);
  delete block.userData.isolatedOut;
  // Nothing shown in it (the group hidden): sized by all it holds, as before.
  shell.userData.hidden = true;
  assert.equal(defaultShellWall(shell, objects, bounds), .5);
  objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});
