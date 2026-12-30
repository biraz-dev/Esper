import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { objectNumbers } from './object-numbers.mjs';

// The commands that move shapes into a group or out of one, as the page runs them, without WebGL: the Group command
// (G), Ungroup, Delete and Shell from main-arrange.ts as they are, Create's Lattice, Field, Symmetry, Radial and Scatter
// from main-create.ts, and Bake SDF's stowing of what it stands in for from main-bake.ts, with what they call cut out of
// main.ts with them (registerObject, worldBounds, groupUnder, removeObjects), and the Scene list's parenting (main.ts
// changeParent) and its drop on a row's edge (the function main.ts hands it); each one step of Undo, as the page keeps it
// (history.ts, scene-state.ts). And a form's field at points, bent shapes and all, as the helper workers work it out
// (src/volume.ts volumeFieldAt; the page's own field takes no bent shape).
export const { isSDF, sdfSeed, normalizeSDF, sdfJobObjects, sdfFormParts, sdfStandsApart } = await load('sdf');
const { isObjectHidden, applyObjectVisibility, setObjectsHidden, formlessSaid } = await load('object-visibility');
const { isGridShape, isCage } = await load('grid-shape');
const { cageBounds } = await load('cage-volumes');
export const { withDescendants, parentOf, topmost, reparent, reorderObject, dropFromList } = await load('hierarchy');
const { sourceGeometry } = await load('modifiers');
const { primitiveBounds } = await load('sdf-primitives');
const { isModifier } = await load('modifier-objects');
const { isLocator, createLocatorGeometry } = await load('locator');
const { configureAffineBounds } = await load('affine-bounds');
export const deformation = await load('sdf-deformation');
export const { bendTargets, deformers } = deformation;
const { createHistory } = await load('history');
const { shellForm, defaultShellWall } = await load('export-selection');
const { sdfAddingSolids, normalizeShellSDF, isSDFOperator, isCuttingNull } = await load('sdf-scope');
const { modifierFit } = await load('object-extent');
const { DEFAULT_FIELD, normalizeField } = await load('field');
const { DEFAULT_RADIAL } = await load('radial');
const { DEFAULT_SCATTER, scatterPieces } = await load('scatter');
const { resolveInstanceSources } = await load('instances');
export const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { volumeFieldAt } = await load('volume');
const { createVolumeKernel } = await load('volume-kernel');
const wasmBytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
export const wasm = (await WebAssembly.instantiate(wasmBytes)).instance.exports;
// (A volume kernel of its own for each form: asked twice for the same bent cutter, one kernel said its volume was no
// longer loaded.)
const kernel = new WebAssembly.Module(wasmBytes);
const freshKernel = () => createVolumeKernel(new WebAssembly.Instance(kernel).exports);

const sources = {};
const source = file => sources[file] ??= readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
/** The page's own code from `from` up to `to` in `file` (main.ts, or a piece cut out of it: docs/main-ts-split.md). */
export function passage(from, to, file = 'main.ts') {
  const text = source(file), start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still holds "${from.trim()}", then "${to.trim()}"`);
  return text.slice(start, end);
}
const transpiled = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
/** The Scene list's drop on a row's edge: the function main.ts hands the Scene list as it makes it. */
const rowMove = () => `  const moveRow = ${passage('(object, target, before) => {\n    if (isInteracting()) return;', '  }, { onToggleVisibility:')}  };\n`;
/** The commands' code as the tree holds it now. */
export const pageCode = ({ group } = {}) => transpiled([
  passage('  function registerObject(', '  // A new object out of view says so'),
  passage('  function changeParent(', '  function alignWorkplaneGrid() {'),
  passage('  function removeObjects(', '  // An object\'s extent in world space'),
  passage('  function worldBounds(', '  // Make Panels and Make blocks (main-make.ts).'),
  group ?? passage('  // G: the selection goes into a new Group null.', '  // An SDF shell:', 'main-arrange.ts'),
  passage('  // Alt+G: selected nulls go away', '  function deleteSelection() {', 'main-arrange.ts'),
  passage('  function deleteSelection() {', "  window.addEventListener('keydown', event => {", 'main-arrange.ts'),
  passage('  function shellSelection():', '  // Alt+G: selected nulls go away', 'main-arrange.ts'),
  rowMove(),
  passage('  function addModifier(', '  function addCurve(', 'main-create.ts'),
  passage('  const stowedOf = (form: readonly ModelMesh[]) => shellForm([], objects, form);', "  // The Hollower's form is stowed once per opening", 'main-bake.ts'),
].join('\n'));

/**
 * The page around `objects`: `select(list)`, then `group()` (G), `ungroup()` (Alt+G), `parent(children, parent)` (P, or a
 * drop on a row's middle; null: Shift+P, or a drop on the Scene root), `reorder(object, target, before)` (a drop on a
 * row's edge), `remove()` (Delete), `shell()` (Shell), `add(kind)` (Create's Lattice, Field, Symmetry, Radial or Scatter),
 * `stow(form, label)` (Bake SDF hiding what it stands in for) and `stowSaid()` (what that said of bends lost or gained);
 * `undo()` and `redo()`. `reports`: what the footer said. `code`: the commands' code to run instead of the
 * tree's (the tree before a change, say). After an Undo the scene's objects are new ones: find them again by id.
 */
export function scenePage(objects, { code = pageCode() } = {}) {
  const reports = [], status = { textContent: '' };
  const restore = rows => { objects.length = 0; objects.push(...rows.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()))); };
  const history = createHistory(() => captureSceneObjects(objects), restore, rows => JSON.stringify(rows.map(({ geometry, ...row }) => row)));
  let began = null;
  const dependencies = { THREE, objects, isSDF, sdfStandsApart, withDescendants, parentOf, topmost, reparent, dropFromList, sourceGeometry, primitiveBounds, isModifier, isLocator,
    configureAffineBounds, applyObjectVisibility, isObjectHidden, setObjectsHidden, formlessSaid, isGridShape, isCage, cageBounds, normalizeSDF, history, ...deformation,
    // (The page's own count of each kind, a Cage among them: object-numbers.mjs.)
    objectNumbers: objectNumbers(),
    setupLocator() {}, setupModifier() {}, setupSDFGuide() {}, scene: { add() {} }, frameDisplayed() {}, framedAll() {}, renderer: { domElement: {} },
    disposeModifierDisplay() {}, disposeSDFGuide() {}, letGo() {}, setPickingInstance() {}, updateObjectCount() {}, modifiers: { update() {} },
    shadingMaterial: () => new THREE.MeshMatcapMaterial(), activeShading: 'white', geometries: { null: createLocatorGeometry() }, spawnScale: 1, NULL_SIZE: 25,
    isInteracting: () => false, beginEdit: () => { began = scope.selected(); history.begin(); }, commitEdit: () => history.commit(), outliner: { sync() {} },
    reorderObject, createLocatorGeometry, shellForm, defaultShellWall, sdfAddingSolids, normalizeShellSDF, isSDFOperator, isCuttingNull, formatLength: value => `${value} mm`, modifierFit, DEFAULT_FIELD, normalizeField,
    DEFAULT_RADIAL, DEFAULT_SCATTER, finishDrawing() {}, getActiveShading: () => 'white', withCurrentGeometry: (label, action) => action(),
    workplane: { cancel() {}, orientation: new THREE.Quaternion(), position: new THREE.Vector3() },
    keysFor: id => ({ 'ungroup-selection': ['Alt+G'], undo: ['Ctrl+Z'] })[id] ?? [], report: message => reports.push(message),
    document: { querySelector: selector => { assert.equal(selector, '#status'); return status; } } };
  const scope = new Function(...Object.keys(dependencies), `
    let selected = [];
    const getSelected = () => selected;
    const selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; }, release() {} };
    const shellShapeBounds = mesh => worldBounds(mesh);
    ${code}
    return { selection, selected: () => selected, gatherSelection: typeof gatherSelection === 'function' ? gatherSelection : null, groupSelection, ungroupSelection, deleteSelection, changeParent, moveRow, shellCommand, addModifier, stowForm,
      stowSaid: () => typeof stowBends === 'string' ? stowBends : '' };`)(...Object.values(dependencies));
  const said = () => { if (status.textContent) { reports.push(status.textContent); status.textContent = ''; } };
  return {
    reports, selected: scope.selected,
    select(list) { scope.selection.select(list); },
    group() { scope.groupSelection(); },
    // The shapes chosen taken together for a soft pull, whose edit goes on until `done` (main-arrange.ts gatherSelection).
    // (`began`: what was selected as the last edit began, which Undo brings back.)
    gather: () => scope.gatherSelection(), get began() { return began; }, done() { history.commit(); }, get undoable() { return history.canUndo; }, get editing() { return history.editing; },
    ungroup() { scope.ungroupSelection(); },
    remove() { scope.deleteSelection(); },
    parent(children, parent) { scope.changeParent(children, parent); said(); },
    reorder(object, target, before) { scope.moveRow(object, target, before); said(); },
    shell() { scope.shellCommand(); },
    add(kind) { scope.addModifier(kind); said(); },
    // Bake SDF's stowing of `form` (one edit), and what it said of bends lost or gained.
    stow(form, label) { history.begin(); scope.stowForm(form, label); history.commit(); },
    stowSaid: () => scope.stowSaid(),
    undo() { history.undo(); },
    redo() { history.redo(); },
  };
}

/** A shape: `kind` an SDF primitive's name. */
export function shape(name, { kind = 'sphere', position = [0, 0, 0], parent = null, scale = 1, sdf = {} } = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: `sdf-${kind}`, shading: 'white', parentId: parent?.uuid ?? null, sdf: { blend: .2, operation: 'union', radius: .6, ...sdf } };
  mesh.position.set(...position); mesh.scale.setScalar(scale); mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A null: a plain group, or set as `sdf` says (a Shell, a cutting group). */
export function holder(name, { parent = null, sdf } = {}) {
  const set = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshMatcapMaterial());
  set.userData = { kind: 'null', shading: 'white', parentId: parent?.uuid ?? null, ...(sdf ? { sdf } : {}) }; set.name = name; return set;
}
/** A Field beside `targets`, bending them by name (null: bending its parent and all it holds), centred on `at`. */
export function field(name, targets, { parent = null, at = [0, 0, 0], radius = 1.5, translation = [0, .3, 0] } = {}) {
  const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: 'field', shading: 'white', parentId: parent?.uuid ?? null, fieldTargets: targets ? targets.map(target => target.uuid) : null,
    field: { radius, strength: 1, translation, rotation: [0, 0, 0], scale: [1, 1, 1] } };
  mesh.position.set(...at); mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** An instance of `source`, picked; with none picked it copies the shape that holds it, or else the first shape beside it. */
export function instance(name, { parent = null, source = null, position = [0, 1.2, 0] } = {}) {
  const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: 'instance', shading: 'white', parentId: parent?.uuid ?? null, ...(source ? { instanceSourceId: source.uuid } : {}) };
  mesh.position.set(...position); mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A Scatter that covers `surface`, picked: the shapes straight beneath it are its pieces. */
export function scatter(name, { parent = null, surface = null } = {}) {
  const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: 'scatter', shading: 'white', parentId: parent?.uuid ?? null, symmetrySize: 1, scatter: { ...DEFAULT_SCATTER, targetId: surface?.uuid ?? null } };
  mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** What stands where it does for another's sake, in words: what each instance copies (the page's own answer,
 * src/instances.ts) and what each Scatter's pieces are (src/scatter.ts). */
export const copiesAndPieces = objects => [
  ...[...resolveInstanceSources(objects)].map(([copy, source]) => `${copy.name} copies ${source?.name ?? 'nothing'}`),
  ...objects.filter(object => object.userData.kind === 'scatter').map(object => `${object.name} scatters ${scatterPieces(object, objects).map(piece => piece.name).join(', ') || 'nothing'}`),
].join('; ');
/** A Symmetry modifier: what it holds is mirrored. */
export function symmetry(name, { parent = null } = {}) {
  const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: 'symmetry', shading: 'white', parentId: parent?.uuid ?? null, symmetrySize: 1 }; mesh.name = name; return mesh;
}
/** A Lattice about `at`, `size` across, beside `targets` (null: bending its parent), its cage's middle point pulled by `pull`
 * (the cage is quadratic: the middle of it moves an eighth as far). */
export function lattice(name, targets, { parent = null, at = [0, 0, 0], size = 3, pull = [0, 2.4, 0] } = {}) {
  const mesh = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshMatcapMaterial());
  const offsets = Array(81).fill(0); offsets.splice(13 * 3, 3, ...pull);
  mesh.userData = { kind: 'lattice', shading: 'white', parentId: parent?.uuid ?? null, lattice: { offsets, targets: targets ? targets.map(target => target.uuid) : null } };
  mesh.position.set(...at); mesh.scale.setScalar(size); mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}

/** The form of `objects` at `points` (xyz each): the field of the shapes shown but `leftOut`, bent ones too, as the helper workers work
 * it out. (Where Lattices alone bend a whole form, the page bends its finished surface instead, sdf.ts bentWhole, and
 * the field at points would leave the bend out: here such shapes are bent one by one, the workers' other way. The
 * surface is nearly the page's, and the same wherever what bends what is the same, which is what these tests compare.
 * A bent shape is worked out on a grid, so a sample farther than a few grid steps from its surface reads the same
 * clipped value, bent or not: the samples that tell are those near a surface. A converted mesh or a Cage is left as
 * its own descriptor has it: its grid, and the Fields that bend it.) */
export function formAt(objects, points, { resolution = 2, leftOut = [] } = {}) {
  for (const mesh of objects) mesh.updateMatrixWorld(true);
  const models = sdfFormParts(objects).filter(mesh => isSDF(mesh) && !leftOut.includes(mesh));
  if (!models.length) return new Float32Array(points.length / 3).fill(Infinity);
  const job = sdfJobObjects(models, objects).map((entry, i) => entry.deformation || entry.volume ? entry
    : { ...entry, deformation: deformation.deformationDescriptor(models[i], objects) });
  return volumeFieldAt(wasm, freshKernel(), { objects: job, settings: { resolution, decimation: 0 }, indexed: false, quality: 'export' }, points, 0);
}
/** `n` points spread evenly through the box from `min` to `max` (about the tests' shapes), the same every time: the R3
 * sequence, each axis stepping by a power of 1/g where g^4 = g + 1, so that the points fill the box without lining up. */
export function spread(n, min = [-1.8, -1.2, -1.2], max = [1.8, 1.6, 1.2]) {
  const g = 1.2207440845519782, steps = [1 / g, 1 / g ** 2, 1 / g ** 3], points = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) for (let axis = 0; axis < 3; axis++)
    points[k * 3 + axis] = Math.fround(min[axis] + ((.5 + steps[axis] * (k + 1)) % 1) * (max[axis] - min[axis]));
  return points;
}
/** How many samples of two fields differ, bit for bit. */
export function differing(a, b) {
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length), y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  let count = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) count++;
  return count;
}
/** The Scene list as it shows: each row's name, indented under its parent, in the list's order. */
export function sceneList(objects) {
  const lines = [], seen = new Set();
  const rows = (parent, depth) => {
    for (const object of objects) if ((parentOf(object, objects) ?? null) === parent && !seen.has(object)) {
      seen.add(object); lines.push(`${'  '.repeat(depth)}${object.name}`); rows(object, depth + 1);
    }
  };
  rows(null, 0);
  return lines.join('\n');
}
/** The name of what holds `object` now, or "the scene". */
export const holderOf = (object, objects) => parentOf(object, objects)?.name ?? 'the scene';
/** The object named `name`. */
export const named = (objects, name) => objects.find(object => object.name === name);
/** The project's rows for `objects` (every object's settings, its place in the list and what holds it), each id written
 * as the name of what it is: to compare two scenes made alike, whose ids differ. */
export function sceneRows(objects) {
  const byId = new Map(objects.map(object => [object.uuid, object.name]));
  return JSON.stringify(captureSceneObjects(objects).map(({ geometry, ...row }) => row)).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => byId.get(id) ?? id);
}
