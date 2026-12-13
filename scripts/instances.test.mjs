import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { instanceSource, resolveInstanceSources, isInstanceSource } = await load('instances');
const { reparent, reorderObject, withDescendants } = await load('hierarchy');
function model(kind = 'suzanne') {
  const object = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial());
  object.userData.kind = kind;
  return object;
}
function instance() {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData.kind = 'instance';
  return object;
}

test('five child instances resolve to their model parent without changing any object state', () => {
  const source = model(), copies = Array.from({ length: 5 }, instance);
  const objects = [source, ...copies];
  reparent(copies, source, objects);
  copies.forEach((copy, index) => { copy.position.set(index + 1, index * .5, -index); copy.updateMatrix(); });
  const matrices = objects.map(object => object.matrix.clone());
  const geometries = objects.map(object => object.geometry);
  const materials = objects.map(object => object.material);
  const links = resolveInstanceSources(objects);
  copies.forEach(copy => assert.equal(links.get(copy), source));
  objects.forEach((object, i) => {
    assert(object.matrix.equals(matrices[i]));
    assert.equal(object.geometry, geometries[i]); assert.equal(object.material, materials[i]);
  });
});

test('a model parent takes priority over siblings even when a different model is first', () => {
  const parent = model(), first = model('cube'), copy = instance();
  const objects = [first, parent, copy]; reparent([copy], parent, objects);
  assert.equal(instanceSource(copy, objects), parent);
  parent.geometry = new THREE.BufferGeometry();
  assert.equal(instanceSource(copy, objects), parent, 'an empty evaluated source retains its link');
});

test('root and grouped sibling links use current outliner order and ignore helper objects', () => {
  const group = model('null'), field = model('field'), lattice = model('lattice');
  const first = model('sphere'), second = model('cube'), copy = instance();
  const objects = [group, field, lattice, first, second, copy];
  assert.equal(instanceSource(copy, objects), first);
  reparent([field, lattice, first, second, copy], group, objects);
  assert.equal(instanceSource(copy, objects), first);
  assert(reorderObject(second, first, true, objects));
  assert.equal(instanceSource(copy, objects), second);
  reparent([copy], first, objects);
  assert.equal(instanceSource(copy, objects), first);
});

test('instance chains retain immediate dependencies and resolve regardless of array order', () => {
  const source = model(), a = instance(), b = instance(), c = instance();
  const objects = [c, b, a, source];
  reparent([a], source, objects); reparent([b], a, objects); reparent([c], b, objects);
  const links = resolveInstanceSources(objects);
  assert.equal(links.get(a), source); assert.equal(links.get(b), a); assert.equal(links.get(c), b);
  assert.equal(links.size, 3);
});

test('sibling and malformed self/parent cycles resolve to nothing, including dependent chains', () => {
  const a = instance(), b = instance(), child = instance(), unrelated = model();
  const objects = [a, b, child, unrelated];
  reparent([child], a, objects);
  let links = resolveInstanceSources(objects);
  assert.equal(links.get(a), null); assert.equal(links.get(b), null); assert.equal(links.get(child), null);
  a.userData.parentId = a.uuid;
  links = resolveInstanceSources(objects); assert.equal(links.get(a), null);
  a.userData.parentId = b.uuid; b.userData.parentId = a.uuid;
  links = resolveInstanceSources(objects);
  assert.equal(links.get(a), null); assert.equal(links.get(b), null); assert.equal(links.get(child), null);
});

test('source removal and reparenting recompute links without stale references', () => {
  const source = model(), alternate = model('cube'), copy = instance();
  const objects = [source, alternate, copy]; reparent([copy], source, objects);
  assert.equal(resolveInstanceSources(objects).get(copy), source);
  objects.splice(objects.indexOf(source), 1);
  assert.equal(resolveInstanceSources(objects).get(copy), null, 'missing parent never adopts an unrelated root');
  copy.userData.parentId = null;
  assert.equal(resolveInstanceSources(objects).get(copy), alternate);
  objects.splice(objects.indexOf(alternate), 1);
  assert.equal(resolveInstanceSources(objects).get(copy), null);
});

test('all non-surface helper kinds are excluded even if they accidentally have mesh triangles', () => {
  for (const kind of ['null', 'lattice', 'symmetry', 'radial', 'curve', 'circle', 'field']) assert.equal(isInstanceSource(model(kind)), false);
  assert.equal(isInstanceSource(instance()), true);
  assert.equal(isInstanceSource(model('stl')), true);
  assert.equal(isInstanceSource(new THREE.Mesh(new THREE.BufferGeometry())), false);
  const emptySource = model(); emptySource.geometry = new THREE.BufferGeometry();
  assert.equal(isInstanceSource(emptySource), true);
  const emptyVolume = model('sdf-volume'); emptyVolume.geometry = new THREE.BufferGeometry();
  assert.equal(isInstanceSource(emptyVolume), true, 'pending or fully cut NanoVDB sources retain their links');
});

// Add Instance and Alt+Shift+drag (src/main-create.ts addInstance and src/main-arrange.ts instancesForDrag, the actual ones run without
// WebGL, as relief.test.mjs runs Emboss): a new instance sits on its source, drawn where the source is drawn.
const { readFileSync } = await import('node:fs');
const { default: ts } = await import('typescript');
const { createModifiers } = await load('modifiers');
const { applyTransform, captureTransform } = await load('group-transform');
const { createLocatorGeometry } = await load('locator');
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (`source`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
const createSource = readFileSync(new URL('../src/main-create.ts', import.meta.url), 'utf8');
const cut = (from, to, source = mainSource) => ts.transpileModule(source.slice(source.indexOf(from), source.indexOf(to)),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const instancingJS = cut('  function addInstance() {', "  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add]'))) {", createSource)
  + cut('  function instancesForDrag() {', '  // A Shift+click on a handle that never moved', readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8'));
/** The two commands on a scene of `objects` with `selected` selected, each giving the instances it made once the
 * page has drawn them (the mesh modifiers lend each its source's surface, and the renderer updates the matrices). */
function instancing(selected, objects) {
  const scene = new THREE.Scene(), modifiers = createModifiers(objects);
  for (const mesh of objects) scene.add(mesh);
  const dependencies = { THREE, selected, getSelected: () => selected, objects, withDescendants, isInstanceSource, createLocatorGeometry,
    shadingMaterial: () => new THREE.MeshMatcapMaterial(), activeShading: 'white', getActiveShading: () => 'white', isInteracting: () => false, finishDrawing() {},
    workplane: { cancel() {}, position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, history: null, beginEdit() {},
    registerObject: mesh => { objects.push(mesh); scene.add(mesh); }, modifiers, syncPalette() {}, commitEdit() {},
    selection: { select() {} }, document: { querySelector: () => ({}) } };
  const commands = new Function(...Object.keys(dependencies), `${instancingJS}; return { addInstance, instancesForDrag };`)(...Object.values(dependencies));
  const made = name => () => { const before = objects.length; commands[name](); scene.updateMatrixWorld(); return objects.slice(before); };
  return { addInstance: made('addInstance'), instancesForDrag: made('instancesForDrag') };
}
// Where a corner of the unit box (the source's surface, and so the instance's) is drawn.
const corner = mesh => new THREE.Vector3(.5, .5, .5).applyMatrix4(mesh.matrixWorld);
const at = point => `(${point.x.toFixed(3)}, ${point.y.toFixed(3)}, ${point.z.toFixed(3)})`;

for (const command of ['addInstance', 'instancesForDrag']) {
  test(`an instance of a squashed, turned shape sits on it (${command})`, () => {
    // Turned, then squashed along the world's X (as the scale handle does in Workplane axes): sheared, so it keeps its exact matrix.
    const shape = model('cube'); shape.rotation.z = .5; shape.updateMatrix();
    applyTransform(captureTransform(shape), new THREE.Matrix4().makeScale(2, 1, 1));
    assert.equal(shape.matrixAutoUpdate, false, 'kept as its exact matrix');
    const objects = [shape], made = instancing([shape], objects)[command]();
    assert.equal(made.length, 1);
    const [copy] = made;
    assert.equal(copy.geometry, shape.geometry, 'the instance shows its source\'s surface');
    const want = corner(shape), got = corner(copy);
    assert.ok(want.distanceTo(new THREE.Vector3(Math.cos(.5) - Math.sin(.5), (Math.sin(.5) + Math.cos(.5)) / 2, .5)) < 1e-12, at(want));
    assert.ok(got.distanceTo(want) < 1e-12, `the instance's corner is at ${at(got)}, the shape's at ${at(want)}`);
    // The drag that follows moves the instance from there.
    applyTransform(captureTransform(copy), new THREE.Matrix4().makeTranslation(1, 0, 0)); copy.updateMatrixWorld();
    assert.ok(corner(copy).distanceTo(want.clone().add(new THREE.Vector3(1, 0, 0))) < 1e-12, `moved by the drag to ${at(corner(copy))}`);
  });

  test(`an instance of an ordinary shape is made as it always was, from its position, turn and size (${command})`, () => {
    const shape = model('cube'); shape.position.set(1, -2, 3); shape.rotation.set(.3, -.4, .5); shape.scale.set(2, .5, 1.5);
    const objects = [shape], [copy] = instancing([shape], objects)[command]();
    assert.equal(copy.matrixAutoUpdate, true, 'drawn from its fields');
    assert.ok(copy.position.equals(shape.position) && copy.quaternion.equals(shape.quaternion) && copy.scale.equals(shape.scale));
    assert.deepEqual(copy.matrix.toArray(), shape.matrix.toArray());
    assert.deepEqual(copy.matrixWorld.toArray(), shape.matrixWorld.toArray());
  });
}
