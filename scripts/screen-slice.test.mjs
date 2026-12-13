import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// The cut tools' Slice (src/main.ts, the screen cut's onCommit and the Slice
// switch), the actual code run without WebGL, as relief.test.mjs runs Emboss:
// with the helpers it calls (registerObject, cuttingSDFs, clipboardEntries,
// placeCopies, worldBounds, groupUnder) cut out of main.ts with it.
const { isSDF, sdfSeed, normalizeSDF, sdfJobObjects } = await load('sdf');
const { sdfAssemblies } = await load('sdf-scope');
const { isObjectHidden, applyObjectVisibility } = await load('object-visibility');
const { withDescendants, parentOf, reparent } = await load('hierarchy');
const { sourceGeometry } = await load('modifiers');
const { primitiveBounds } = await load('sdf-primitives');
const { isModifier } = await load('modifier-objects');
const { isLocator, createLocatorGeometry } = await load('locator');
const { relinkCopies, leaveIsolationBehind } = await load('object-copies');
const { cutSolidReaches, screenCutBox, screenCutCylinder, screenCutPolygon } = await load('screen-cut');
const { configureAffineBounds } = await load('affine-bounds');
const { deformers } = await load('sdf-deformation');
const { defaultVolumeSettings } = await load('volume-types');
const { volumeFieldAt } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const sliceModule = await load('sdf-slice');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;

const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (`file`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
const between = (from, to, file = 'main.ts') => {
  const source = file === 'main.ts' ? mainSource : readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} holds "${from.trim()}"`);
  return source.slice(start, end);
};
const sliceJS = ts.transpileModule([
  between('  function registerObject(', '  // A new object out of view says so'),
  between('  function cuttingSDFs() {', '  // Escape ends a waiting Pick'),
  between('  function clipboardEntries(', '  // Registers copies of clipboard-style entries'),
  between('  function placeCopies(', '  function removeObjects('),
  between('  function worldBounds(', '  // Make Panels and Make blocks (main-make.ts).'),
  // (main.ts's own, as it hands them to main-tools.ts.)
  `const getSelected = () => selected, beginEdit = () => history?.begin(), getActiveShading = () => activeShading, getProjectSession = () => projectSession,
    getScreenCut = () => screenCut, setScreenCut = value => { screenCut = value; }, getSelectionModes = () => selectionModes, getSurfaceDraw = () => surfaceDraw,
    isSceneBusy = () => sceneBusy;`,
  between('  const cutButtons: Record<CutShape', '  // Ctrl+Shift held a moment', 'main-tools.ts'),
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const OBJECT_KINDS = ['sphere', 'cube', 'cylinder', 'suzanne', 'null', 'stl', 'lattice', 'symmetry', 'curve', 'circle', 'radial', 'field', 'scatter', 'instance',
  'sdf-sphere', 'sdf-cube', 'sdf-cone', 'sdf-cylinder', 'sdf-torus', 'sdf-polygon', 'sdf-volume'];

/** A scene of `objects` and the page around the cut tools, Slice on or off: `cut(start, end)` draws a line (screen pixels, front view). */
function page(objects, { slice = true } = {}) {
  const reports = [], buttons = new Map();
  const button = selector => { if (!buttons.has(selector)) buttons.set(selector, { selector, disabled: true, setAttribute() {} }); return buttons.get(selector); };
  let options = null;
  // (The cut tool as main.ts holds it: `active` while out; `relabelled`, how often it was asked to say again what becomes of what is red.)
  const tool = { active: false, momentary: false, drawing: false, shape: 'line', relabelled: 0, begin() {}, cancel() {}, relabel() { tool.relabelled++; } };
  const camera = new THREE.OrthographicCamera(-4, 4, 3, -3, .1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const viewport = { width: 800, height: 600 };
  const dependencies = { THREE, wasm, ...sliceModule, objects, isSDF, sdfSeed, normalizeSDF, sdfAssemblies, isObjectHidden, applyObjectVisibility, withDescendants, parentOf, reparent,
    sourceGeometry, primitiveBounds, isModifier, isLocator, relinkCopies, leaveIsolationBehind, cutSolidReaches, configureAffineBounds,
    objectNumbers: Object.fromEntries(OBJECT_KINDS.map(kind => [kind, 0])),
    setupLocator() {}, setupModifier() {}, setupSDFGuide() {}, scene: { add() {} }, frameDisplayed() {}, framedAll() {}, renderer: { domElement: {} },
    updateObjectCount() {}, modifiers: { update() {} }, history: null, commitEdit() {}, report: message => reports.push(message),
    shadingMaterial: () => new THREE.MeshBasicMaterial(), activeShading: 'white', geometries: { null: createLocatorGeometry() }, spawnScale: 1, NULL_SIZE: 25,
    document: { querySelector: button },
    createScreenCut: given => { options = given; return tool; },
    view: { camera, setNavigationEnabled() {} }, sceneBusy: false, hasActiveGesture: () => false, placementActive: () => false, isInteracting: () => false,
    tools: { interacting: false, tool: 'select', setSuspended() {} }, gizmoSuspended: () => false, selectionModes: null, projectSession: null,
    syncPalette() {}, outliner: { sync() {} }, invalidate() {}, workplane: { cancel() {} }, finishDrawing() {}, surfaceDraw: null };
  const scope = new Function(...Object.keys(dependencies), `
    let selected = [], screenCut = null;
    const selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; }, release() {} };
    ${sliceJS}
    return { selection, selected: () => selected };`)(...Object.values(dependencies));
  if (slice) button('#screen-cut-slice').onclick();
  /** A line from `start` to `end` on the screen, as the tool hands it over (its left side is red). */
  const line = (start, end) => {
    const box = screenCutBox(camera, new THREE.Vector2(...start), new THREE.Vector2(...end), viewport, options.getBounds());
    assert.ok(box, 'the line makes a cut');
    return { shape: 'line', ...box };
  };
  return {
    reports, selection: scope.selection, selected: scope.selected, line, commit: cut => options.onCommit(cut), tool,
    /** A click on the Slice button. */
    toggle: () => button('#screen-cut-slice').onclick(),
    cut(start, end) { options.onCommit(line(start, end)); },
    /** A circle about `centre` (screen pixels), `radius` pixels across. */
    circle(centre, radius) {
      const solid = screenCutCylinder(camera, new THREE.Vector2(...centre), radius, viewport, options.getBounds());
      assert.ok(solid, 'the circle makes a cut');
      options.onCommit({ shape: 'circle', ...solid });
    },
    /** An outline through `points` (screen pixels). */
    polygon(points) {
      const solid = screenCutPolygon(camera, points.map(point => new THREE.Vector2(...point)), viewport, options.getBounds());
      assert.ok(solid, 'the outline makes a cut');
      options.onCommit({ shape: 'polygon', ...solid });
    },
    /** Where a world point (x, y) is on the screen. */
    pixel: (x, y) => [(x + 4) / 8 * viewport.width, (3 - y) / 6 * viewport.height],
  };
}
function sphere(x, name, radius = 1) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-sphere', shading: 'white', parentId: null, sdf: { blend: .25, operation: 'union', radius } };
  mesh.position.x = x; mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
function field(targets, parent = null) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'field', shading: 'white', parentId: parent?.uuid ?? null, fieldTargets: targets ? targets.map(target => target.uuid) : null,
    field: { radius: 10, strength: 1, translation: [0, .3, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  mesh.name = 'Field 1'; return mesh;
}
/** A Lattice beside `targets` (null: bending what its parent holds), every point of its cage moved by `lift`. */
function lattice(targets, parent, lift) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'lattice', shading: 'white', parentId: parent?.uuid ?? null,
    lattice: { offsets: Array.from({ length: 27 }, () => lift).flat(), targets: targets ? targets.map(target => target.uuid) : null } };
  mesh.name = 'Lattice 1'; return mesh;
}
/** A converted mesh (To SDF) of a ball of radius 1 at the middle, its box its source mesh's. */
function converted(name) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, sdf: { blend: 0, operation: 'union' } };
  mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A converted mesh of a coarse ball (its source 36 triangles: six around, four high), Smooth on or off, at the detail To SDF
 * gives it, turned so that what Smooth rounds out past its source's box lies along x: its source's box reaches 0.866 either
 * way there, its triangles rounded 0.940. */
function coarse(name, smooth) {
  // (Its seam welded, as an import's is: closed, as the converter takes it.)
  const ball = new THREE.SphereGeometry(1, 6, 4), source = new THREE.BufferGeometry().setAttribute('position', ball.getAttribute('position')).setIndex(ball.index);
  const mesh = new THREE.Mesh(mergeVertices(source, 1e-6), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, sdf: { blend: 0, operation: 'union' },
    volume: { ...defaultVolumeSettings(2), ...(smooth ? { smooth: true } : {}) } };
  mesh.rotation.y = Math.PI / 2; mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A group (a null) holding `members`. */
function group(name, members) {
  const set = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  set.userData = { kind: 'null', shading: 'white', parentId: null }; set.name = name;
  for (const mesh of members) mesh.userData.parentId = set.uuid;
  return set;
}
const named = (objects, name) => objects.find(object => object.name === name);
/** `mesh` stood at height `y`. */
const raised = (mesh, y) => { mesh.position.y = y; mesh.updateMatrixWorld(); return mesh; };
/** A Slice that `make` draws in a page of `objects`, refused: nothing is added, and the line says why. */
function refused(objects, make, message) {
  const before = [...objects], { reports, ...tools } = page(objects);
  make(tools);
  assert.match(reports.at(-1), /does not cross the solids: nothing to part/, `${message}: ${reports.at(-1)}`);
  assert.deepEqual(objects, before, `${message}: nothing is added`);
}
/** The shapes that add in `root`'s branch, by where they stand. */
const solidsIn = (root, objects) => withDescendants([root], objects).filter(object => isSDF(object) && object.userData.sdf.operation === 'union')
  .map(object => object.position.toArray().map(value => Math.round(value * 100) / 100)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);

test('a Slice of a shape a Field bends by name bends its other side too: the two pieces still meet', () => {
  const a = sphere(-1.5, 'SDF Sphere 1'), b = sphere(1.5, 'SDF Sphere 2'), bend = field([a, b]);
  const objects = [a, b, bend], { cut, selection, selected, reports, pixel } = page(objects);
  selection.select([a]);
  // Straight down through A's middle.
  cut(pixel(-1.5, 2), pixel(-1.5, -2));
  assert.match(reports.at(-1), /is two pieces now/);
  const piece = named(objects, 'SDF Sphere 1 · other side'), twin = named(objects, 'Line cut 1 · other side');
  assert.ok(piece && twin, 'the other side and its cutter are made');
  assert.equal(selected()[0], piece);
  assert.deepEqual(deformers(a, objects), [bend], 'the first side is bent as it was');
  assert.deepEqual(deformers(piece, objects), [bend], 'the other side is bent by the same Field');
  assert.deepEqual(deformers(twin, objects), [bend], 'and so is its cutter, as the first side\'s is');
  assert.deepEqual(deformers(b, objects), [bend], 'what the Field bent besides goes on being bent');
});

test('a Slice of a shape a Lattice bends by name bends its other side too: the two pieces still meet', () => {
  const a = sphere(-1.5, 'SDF Sphere 1'), b = sphere(1.5, 'SDF Sphere 2'), bend = lattice([a, b], null, [0, .3, 0]);
  const objects = [a, b, bend], { cut, selection, reports, pixel } = page(objects);
  selection.select([a]);
  // Straight down through A's middle.
  cut(pixel(-1.5, 2), pixel(-1.5, -2));
  assert.match(reports.at(-1), /is two pieces now/);
  const piece = named(objects, 'SDF Sphere 1 · other side'), twin = named(objects, 'Line cut 1 · other side');
  assert.ok(piece && twin, 'the other side and its cutter are made');
  assert.deepEqual(deformers(a, objects), [bend], 'the first side is bent as it was');
  assert.deepEqual(deformers(piece, objects), [bend], 'the other side is bent by the same Lattice');
  assert.deepEqual(deformers(twin, objects), deformers(named(objects, 'Line cut 1'), objects), 'and its cutter as the first side\'s is');
  assert.deepEqual(deformers(b, objects), [bend], 'what the Lattice bent besides goes on being bent');
  assert.deepEqual(bend.userData.lattice.targets, [a.uuid, b.uuid, piece.uuid], 'its list gains the other side and nothing else');
});

test('a Slice of a shape under its own Field copies the Field with it, the original Field left as it was', () => {
  const a = sphere(0, 'SDF Sphere 1'), own = field([a], a), objects = [a, own], before = structuredClone(own.userData);
  const { cut, selection, pixel } = page(objects);
  selection.select([a]);
  cut(pixel(0, 2), pixel(0, -2));
  const piece = named(objects, 'SDF Sphere 1 · other side');
  assert.ok(piece);
  const copy = objects.find(object => object.userData.kind === 'field' && object !== own);
  assert.deepEqual(own.userData, before, 'the original Field is untouched');
  assert.deepEqual(deformers(piece, objects), [copy], 'the other side is bent by its own copy of the Field');
});

test('a Slice of a form whose field cannot be had here goes ahead as it did, without an error', () => {
  // More shapes meeting than the mesher takes (256): their field throws when asked, and the mesher says why.
  const many = Array.from({ length: 257 }, (_, i) => sphere(i * .001, `Sphere ${i}`, .5));
  const beside = { shape: 'line', plane: new THREE.Plane(new THREE.Vector3(1, 0, 0), -10), position: new THREE.Vector3(), orientation: new THREE.Quaternion(), size: 1 };
  assert.equal(sliceModule.cutParts(wasm, many, many, beside), true);
});

test('a Slice that does not cross the form makes no piece and says so; one that parts it makes two as before', () => {
  const a = sphere(0, 'SDF Sphere 1'), objects = [a], { line, commit, cut, circle, polygon, selection, reports, pixel } = page(objects);
  selection.select([a]);
  const nothing = message => {
    assert.match(reports.at(-1), /does not cross the solids/, message);
    assert.deepEqual(objects, [a], `${message}: nothing is added`);
  };
  // Beside the sphere, across a corner of its box: the plane x + y = 1.8, 1.27 from its centre (its radius is 1).
  const beside = line(pixel(0, 1.8), pixel(1.8, 0));
  assert.ok(beside.plane.distanceToPoint(new THREE.Vector3()) < 0, 'the sphere on the side that is kept');
  commit(beside); nothing('a line beside the sphere');
  // Beyond its box, the sphere on the red side: the first piece would be left with none of it.
  const beyond = line(pixel(3, 0), pixel(0, 3));
  assert.ok(beyond.plane.distanceToPoint(new THREE.Vector3()) > 0, 'the sphere on the red side');
  commit(beyond); nothing('a line with the whole sphere on its red side');
  // A circle whose cylinder passes the corner of the sphere's box (1.6, 1.6), 100 pixels (1) across, and one round all of it.
  circle(pixel(1.6, 1.6), 100); nothing('a circle beside the sphere');
  circle(pixel(0, 0), 150); nothing('a circle round the whole sphere');
  // An outline over the corner of its box, 1.24 from its centre at the nearest.
  polygon([pixel(.8, .95), pixel(1.6, .95), pixel(.95, 1.6)]); nothing('an outline beside the sphere');
  // Through it: two pieces.
  cut(pixel(.3, 2), pixel(.3, -2));
  assert.match(reports.at(-1), /SDF Sphere 1 is two pieces now/);
  assert.equal(objects.length, 4, 'the cutter, the other side and its cutter');
});

test('a Slice through one shape, another wholly on its red side, parts them: the other goes with the new piece', () => {
  const a = sphere(-1, 'SDF Sphere 1'), b = sphere(2, 'SDF Sphere 2');
  const objects = [a, b], { cut, selection, reports, pixel } = page(objects);
  selection.select([a, b]);
  // Straight down through A, B on the red side (to the left of the drag).
  cut(pixel(-1, 2), pixel(-1, -2));
  assert.match(reports.at(-1), /is two pieces now/);
  const piece = named(objects, 'Group · other side');
  assert.ok(piece, reports.at(-1));
  assert.equal(objects.filter(object => object.userData.kind === 'sdf-sphere' && withDescendants([piece], objects).includes(object)).length, 2, 'both spheres\' copies go with it');
});

test('a Slice between the shapes of a group, some on each side of a line that crosses none of them, parts the group as before', () => {
  const a = sphere(1.6, 'A', .5), b = sphere(-1.6, 'B', .5), c = sphere(1.6, 'C', .5);
  c.position.y = 1.5; c.updateMatrixWorld();
  const set = group('Set', [a, b, c]), objects = [set, a, b, c], { cut, reports, pixel } = page(objects);
  // Straight down at x = 0, between them: A and C on the red side (to the left of the drag), B on the side kept.
  cut(pixel(0, 2.8), pixel(0, -2.8));
  assert.match(reports.at(-1), /^Slice · Set is two pieces now/);
  const piece = named(objects, 'Set · other side');
  assert.ok(piece, 'the other side is made');
  assert.deepEqual(solidsIn(piece, objects), [[-1.6, 0, 0], [1.6, 0, 0], [1.6, 1.5, 0]], 'it holds the whole group, as before, its cutter keeping A and C');
  assert.deepEqual(solidsIn(set, objects), [[-1.6, 0, 0], [1.6, 0, 0], [1.6, 1.5, 0]], 'the Set keeps all three, its cutter taking A and C away');
});

test('a Slice of shapes in a group they share copies the hole cut in the group and the Field that bends all of it, as before: the copy is cut and bent as the first is', () => {
  // A cup of two shapes the line crosses, a hole cut in it, and a Field bending the set.
  const body = sphere(0, 'Body', .5), handle = sphere(.7, 'Handle', .3), hole = sphere(0, 'Hole', .2);
  body.position.y = handle.position.y = .5; hole.position.y = .9; hole.userData.sdf.operation = 'subtract';
  for (const mesh of [body, handle, hole]) mesh.updateMatrixWorld();
  const set = group('Tea set', [body, handle, hole]), bend = field(null, set);
  const objects = [set, body, handle, hole, bend], { cut, selection, reports, pixel } = page(objects);
  selection.select([body, handle]);
  // Left to right across the cup: the red side above.
  cut(pixel(-2, .6), pixel(2, .6));
  assert.match(reports.at(-1), /Tea set is two pieces now/);
  const piece = named(objects, 'Tea set · other side'), copied = withDescendants([piece], objects).filter(object => object !== piece);
  assert.deepEqual(solidsIn(piece, objects), [[0, .5, 0], [.7, .5, 0]], 'the cup\'s two shapes are copied');
  const holes = copied.filter(object => isSDF(object) && object.userData.sdf.operation === 'subtract' && !object.userData.sdf.hardCut);
  assert.equal(holes.length, 1, 'the hole is cut in the copy too');
  const copiedField = copied.find(object => object.userData.kind === 'field');
  assert.ok(copiedField, 'the Field comes too');
  assert.equal(copiedField.userData.parentId, piece.uuid, 'in the copy, as the first is in the set');
  for (const shape of [...copied.filter(object => isSDF(object) && object.userData.sdf.operation === 'union'), ...holes])
    assert.deepEqual(deformers(shape, objects), [copiedField], `and bends the copy's ${shape.name} as the first bends the cup's`);
  for (const mesh of [body, handle, hole]) assert.deepEqual(deformers(mesh, objects), [bend], `${mesh.name} is bent as it was`);
  for (const mesh of [body, handle, hole, bend]) assert.equal(mesh.userData.parentId, set.uuid, `${mesh.name} stays in the set`);
});

// Apart; and joined by a neck the line goes through (radius 1, 1.2 either side, blend 1), though it crosses neither one's box.
for (const [x, radius, blend, how] of [[1.6, .5, .25, 'apart'], [1.2, 1, 1, 'a blend joining them across the line']]) {
  test(`a Slice of a shape on the red side whose child lies on the side kept parts them as before (${how})`, () => {
    const body = sphere(x, 'Body', radius), handle = sphere(-x, 'Handle', radius);
    body.userData.sdf.blend = handle.userData.sdf.blend = blend;
    handle.userData.parentId = body.uuid;
    const objects = [body, handle], { cut, reports, pixel } = page(objects);
    cut(pixel(0, 2.8), pixel(0, -2.8));
    assert.match(reports.at(-1), /^Slice · Body is two pieces now/);
    assert.deepEqual(solidsIn(named(objects, 'Body · other side'), objects), [[-x, 0, 0], [x, 0, 0]], 'the other side holds the shape and its child, as before');
    assert.deepEqual(solidsIn(body, objects), [[-x, 0, 0], [x, 0, 0]], 'and so does the first');
  });
}

test('a Circle Slice round two beads of a group, the bowl beside them, parts the group as before', () => {
  const bowl = sphere(-2, 'Bowl', .8), first = sphere(1.5, 'Bead 1', .2), second = sphere(2, 'Bead 2', .2);
  const set = group('Set', [bowl, first, second]), objects = [set, bowl, first, second], { circle, reports, pixel } = page(objects);
  circle(pixel(1.75, 0), 70);
  assert.match(reports.at(-1), /^Slice · Set is two pieces now/);
  assert.equal(solidsIn(named(objects, 'Set · inside'), objects).length, 3, 'the copy holds the set, to be kept inside the circle, as before');
});

test('a Slice is still refused where all its cutter would cut lies on one side, as a shape and what it holds, or a whole group', () => {
  const refused = (objects, make, message) => {
    const before = [...objects], { reports, ...tools } = page(objects);
    make(tools);
    assert.match(reports.at(-1), /does not cross the solids: nothing to part/, message);
    assert.deepEqual(objects, before, `${message}: nothing is added`);
  };
  const pair = () => { const a = sphere(1.6, 'A', .5), c = sphere(1.6, 'C', .5); c.position.y = 1.5; c.updateMatrixWorld(); return [a, c]; };
  const down = ({ cut, pixel }) => cut(pixel(0, 2.8), pixel(0, -2.8));
  // A group's two shapes, both on the red side of a line beside them.
  { const [a, c] = pair(); refused([group('Set', [a, c]), a, c], down, 'a group wholly on the red side'); }
  // A shape and its child, both on the red side; and one whose only child on the side kept is hidden (it takes no part).
  { const [a, c] = pair(); c.userData.parentId = a.uuid; refused([a, c], down, 'a shape with its child, both on the red side'); }
  {
    const a = sphere(1.6, 'A', .5), hidden = sphere(-1.6, 'Spare', .5);
    hidden.userData.parentId = a.uuid; hidden.userData.hidden = true; hidden.visible = false;
    refused([a, hidden], down, 'a shape on the red side, its hidden child on the side kept');
  }
  // A circle round the whole of a group.
  { const [a, c] = pair(); refused([group('Set', [a, c]), a, c], ({ circle, pixel }) => circle(pixel(1.6, .75), 200), 'a circle round a whole group'); }
  // A line across a corner of a shape's box, beside it, another shape of its group farther off on the side kept: the cutter would go beneath the first alone.
  {
    const a = sphere(0, 'A'), b = sphere(-2.5, 'B', .5);
    refused([group('Set', [a, b]), a, b], ({ cut, pixel }) => cut(pixel(0, 1.8), pixel(1.8, 0)), 'a line beside one shape of a group');
  }
});

for (const variant of ['a Field naming it', 'a Field beneath it', 'a Lattice naming it']) {
  test(`a Slice of shapes in a group they share copies a shape bent across the line by ${variant}, as before`, () => {
    const body = sphere(0, 'Body', .5), handle = sphere(.7, 'Handle', .3), pushed = sphere(-1.5, 'Pushed', .3);
    body.position.y = handle.position.y = .5; pushed.position.y = -.5;
    for (const mesh of [body, handle, pushed]) mesh.updateMatrixWorld();
    const set = group('Tea set', [body, handle, pushed]);
    // Lifted by 1, to .8, past the line at .6, though unbent it lies below the line farther than the blend reaches; the cutter is not bent with it.
    const bend = variant === 'a Lattice naming it' ? lattice([pushed], set, [0, 1, 0]) : variant === 'a Field naming it' ? field([pushed], set) : field(null, pushed);
    if (bend.userData.kind === 'field') bend.userData.field.translation = [0, 1, 0];
    const objects = [set, body, handle, pushed, bend], { cut, selection, reports, pixel } = page(objects);
    assert.deepEqual(deformers(pushed, objects), [bend], variant);
    selection.select([body, handle, pushed]);
    // Left to right across the cup at y = .6: the red side above.
    cut(pixel(-2.5, .6), pixel(2.5, .6));
    assert.match(reports.at(-1), /Tea set is two pieces now/, variant);
    const piece = named(objects, 'Tea set · other side'), copied = withDescendants([piece], objects);
    assert.deepEqual(solidsIn(piece, objects), [[-1.5, -.5, 0], [0, .5, 0], [.7, .5, 0]], `${variant}: the copy holds the shape it lifts, and with it the cap above the line`);
    const pushedCopy = copied.find(object => isSDF(object) && object.position.x === -1.5), bendCopy = copied.find(object => object.userData.kind === bend.userData.kind);
    assert.ok(bendCopy, `${variant}: what bends it is copied too`);
    assert.deepEqual(deformers(pushedCopy, objects), [bendCopy], `${variant}: and bends the copy as the first bends it`);
    assert.deepEqual(deformers(pushed, objects), [bend], `${variant}: the first is bent as it was`);
  });
}

// A Slice beside the shapes it reaches, across the corners of their boxes: the line x + y = 1.8 passes two spheres of radius 1, at (0, 0) and
// (.2, -.2), 0.27 from both, so the cutter would go into the group they share, and the rest of that group lies on the side kept. The red side holds
// nothing, however far off the rest of the group lies and whatever bends it there, so the Slice is refused, as it is with the rest plain and near.
const besides = () => [sphere(0, 'S1'), raised(sphere(.2, 'S2'), -.2)];
const corner = ({ cut, pixel }) => cut(pixel(0, 1.8), pixel(1.8, 0));
test('a Slice beside two shapes of a group is refused though the group holds a third, plain, far off', () => {
  const [s1, s2] = besides(), far = raised(sphere(-10, 'Far', .3), -1.5);
  refused([group('Set', [s1, s2, far]), s1, s2, far], corner, 'a plain shape 10 away');
});
test('a Slice beside two shapes of a group is refused though a Field of its own bends a third, near them', () => {
  const [s1, s2] = besides(), near = raised(sphere(-2.5, 'Near', .3), -1.5), set = group('Set', [s1, s2, near]), bend = field([near], set);
  bend.userData.field.translation = [0, .2, 0];
  refused([set, s1, s2, near, bend], corner, 'a shape bent by its own Field in the group');
});
test('a Slice beside a shape is refused though its child, on the side kept, is bent by a Field beneath it', () => {
  const body = sphere(0, 'Body'), handle = raised(sphere(-2.5, 'Handle', .3), -1.5), bend = field(null, handle);
  handle.userData.parentId = body.uuid; bend.userData.field.translation = [0, .2, 0];
  refused([body, handle, bend], corner, 'a child bent by a Field beneath it');
});
test('a Slice beside two shapes of a group is refused with a third plain and near, as before', () => {
  const [s1, s2] = besides(), near = raised(sphere(-2.5, 'Near', .3), -1.5);
  refused([group('Set', [s1, s2, near]), s1, s2, near], corner, 'a plain shape near them');
});
// A circle 1 across about (1.6, 1.6), 0.26 from both spheres; an outline over both boxes' corner, 0.17 from them at the nearest.
for (const [how, make] of [['Circle', ({ circle, pixel }) => circle(pixel(1.6, 1.6), 100)],
  ['Polygon', ({ polygon, pixel }) => polygon([pixel(.9, .75), pixel(1.2, .75), pixel(.9, 1.05)])]]) {
  test(`a ${how} Slice beside two shapes of a group is refused though the group holds a third far off`, () => {
    const [s1, s2] = besides(), far = raised(sphere(-10, 'Far', .3), -1.5);
    refused([group('Set', [s1, s2, far]), s1, s2, far], make, `${how} cut beside them, a plain shape 10 away`);
  });
}

// A converted mesh's field cannot be had here, so a side it comes near is left open, as before; a side that nothing comes near holds nothing.
test('a Slice across a corner of a converted mesh\'s box, beside the mesh, goes ahead as before: its field cannot be had here', () => {
  const pot = converted('Pot'), objects = [pot], { cut, reports, pixel } = page(objects);
  cut(pixel(0, 1.8), pixel(1.8, 0));
  assert.match(reports.at(-1), /^Slice · Pot is two pieces now/);
});
test('a Slice with a converted mesh wholly on its red side is refused: nothing comes near the side kept', () => {
  const pot = converted('Pot'), shade = raised(sphere(-2.5, 'Shade', .3), -1.5), bend = field([shade]);
  // A shape beside it, apart, that a Field bends: on the red side too, it is no nearer the side kept than its bend can carry it.
  bend.userData.field.translation = [0, .2, 0];
  // The line x + y = 3, all of them on its red side (to the left of the drag).
  const beyond = ({ cut, pixel }) => cut(pixel(3, 0), pixel(0, 3));
  refused([pot], beyond, 'a converted mesh wholly on the red side');
  refused([pot, shade, bend], beyond, 'a converted mesh and a bent shape wholly on the red side');
});

// What is drawn of a coarse converted mesh with Smooth on reaches past its source's box (0.866 here) to its rounded triangles' (0.940).
const upAt = x => ({ cut, pixel }) => cut(pixel(x, -2.8), pixel(x, 2.8));
test('a Slice across the rounding Smooth gives a coarse converted mesh past its source\'s box parts it, as the form drawn crosses the line', () => {
  // Straight up at x = .9, the red side to the left: all of the source's box on the red side, the rounded ball .04 past the line.
  const pot = coarse('Pot', true), objects = [pot], { reports, ...tools } = page(objects);
  upAt(.9)(tools);
  assert.match(reports.at(-1), /^Slice · Pot is two pieces now/);
  assert.ok(named(objects, 'Pot · other side'), 'the other side is made');
  // Without Smooth, nothing drawn reaches past the source's box; with it, nothing past the rounded triangles': refused as before.
  refused([coarse('Pot', false)], upAt(.9), 'the same line on the ball without Smooth');
  refused([coarse('Pot', true)], upAt(1), 'a line past the rounded ball');
});
test('what is drawn of that coarse ball crosses the line, and nothing of it lies past the box of the triangles it is converted from, so that box needs no more room', async () => {
  // Converted as To SDF converts it; its field as its grid holds it (no reach asked: the stored values, blended between nodes
  // as the display and the mesher blend them). Its values are exact distances, so none past that box can be inside.
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  for (const smooth of [true, false]) {
    const pot = coarse('Pot', smooth), voxel = pot.userData.volume.voxelSize;
    const job = { objects: sdfJobObjects([pot], [pot]), settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export' };
    const field = points => volumeFieldAt(wasm, nano, job, Float32Array.from(points.flat()), 0);
    if (smooth) assert.ok(field([[.9, 0, 0]])[0] < -.02, 'with Smooth, inside at x = .9, past its source\'s box: the form drawn crosses the line there');
    // Over every side of the box (its rounded triangles', or without Smooth its source's), from a hundredth of a voxel out to a voxel.
    pot.geometry.computeBoundingBox();
    const box = (smooth ? sliceModule.roundedBounds(pot) : pot.geometry.boundingBox.clone()).applyMatrix4(pot.matrixWorld);
    const size = box.getSize(new THREE.Vector3()), points = [];
    for (const axis of [0, 1, 2]) for (const end of [0, 1]) for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) for (const out of [.01, .1, .5, 1]) {
      const point = [0, 0, 0], [u, v] = [0, 1, 2].filter(other => other !== axis);
      point[axis] = end ? box.max.getComponent(axis) + out * voxel : box.min.getComponent(axis) - out * voxel;
      point[u] = box.min.getComponent(u) + size.getComponent(u) * i / 24; point[v] = box.min.getComponent(v) + size.getComponent(v) * j / 24;
      points.push(point);
    }
    const least = Math.min(...field(points));
    assert.ok(least > 0, `Smooth ${smooth ? 'on' : 'off'}: nothing inside past the box; the least value there ${least}`);
  }
});
test('a Slice of two shapes of a group copies a converted mesh beside them that Smooth rounds across the line: none of it is lost', () => {
  // Two balls the line crosses, both selected; beside them, on the side kept, the coarse ball, its source's box .02 short of the
  // line, its rounded form .054 past it; no blend. The copy holds all of the group, as the live site's does, so the copy's cutter
  // keeps the sliver the first piece's takes.
  const top = raised(sphere(0, 'Top', .5), 1), bottom = raised(sphere(0, 'Bottom', .5), -1), pot = coarse('Pot', true);
  top.userData.sdf.blend = bottom.userData.sdf.blend = 0;
  pot.position.x = .886; pot.updateMatrixWorld();
  const set = group('Set', [top, bottom, pot]), objects = [set, top, bottom, pot], { reports, selection, ...tools } = page(objects);
  selection.select([top, bottom]);
  upAt(0)(tools);
  assert.match(reports.at(-1), /^Slice · Set is two pieces now/);
  assert.equal(pot.userData.parentId, set.uuid, 'the first piece keeps it');
  assert.equal(withDescendants([named(objects, 'Set · other side')], objects).filter(object => object.userData.kind === 'sdf-volume').length, 1,
    'the copy holds the converted mesh, for its sliver past the line');
});
test('a Slice of two small shapes beside a large coarse converted mesh that Smooth rounds across the line copies it, though the cutters reach only some of it: none of its sliver is lost', () => {
  // Two beads (radius .1 at y = ±.2) the line x = 0 crosses, both selected; beside them, on the side kept, the coarse ball made
  // twice as large, its source's box .04 short of the line, its rounded form about .1 past it; no blend. The cutters are sized by
  // the beads: they reach about 1.3 either way along the line, the ball 2. Left out of the copy, the first piece's cutter took
  // the sliver within their reach and the copy had none of it. Copied, the copy's cutter keeps that sliver, and what lies
  // beyond the cutters' reach is in both pieces, as the live site, which copies the whole group, has it.
  const top = raised(sphere(0, 'Top', .1), .2), bottom = raised(sphere(0, 'Bottom', .1), -.2), pot = coarse('Pot', true);
  top.userData.sdf.blend = bottom.userData.sdf.blend = 0;
  pot.scale.setScalar(2); pot.position.x = 1.772; pot.updateMatrixWorld();
  const set = group('Set', [top, bottom, pot]), objects = [set, top, bottom, pot], { reports, selection, ...tools } = page(objects);
  selection.select([top, bottom]);
  upAt(0)(tools);
  assert.match(reports.at(-1), /^Slice · Set is two pieces now/);
  assert.equal(pot.userData.parentId, set.uuid, 'the first piece keeps it');
  const reach = named(objects, 'Line cut 1').scale.x;
  assert.ok(reach > 1 && reach < 2, `the cutters reach only some of the ball along the line (${reach})`);
  assert.equal(withDescendants([named(objects, 'Set · other side')], objects).filter(object => object.userData.kind === 'sdf-volume').length, 1,
    'the copy holds the converted mesh, for its sliver past the line within the cutters\' reach');
});

// Many shapes, each bent by a Field of its own: a Slice asks what bends each of them (cutParts, whether it parts
// them), and the stack of Fields is built from every Field's binding. Worked out afresh for each shape, every
// Field's binding was read again for each one.
test('a Slice through many shapes, each bent by a Field of its own, works out what each Field bends a few times, not once for every shape', () => {
  const count = 40, beads = [];
  for (let i = 0; i < count; i++) {
    const bead = raised(sphere(-3 + (i % 20) * .3, `Bead ${i}`, .2), -2.5 + Math.floor(i / 20) * .3);
    bead.userData.sdf.blend = .1; beads.push(bead);
  }
  const set = group('Set', beads), fields = beads.map(bead => field(null, bead));
  // (Each Field's binding counted as it is read: what it bends is worked out from it.)
  let reads = 0;
  for (const bend of fields) {
    bend.userData.field = { ...bend.userData.field, radius: .3, translation: [0, .02, 0] };
    let targets = bend.userData.fieldTargets;
    Object.defineProperty(bend.userData, 'fieldTargets', { enumerable: true, configurable: true, get: () => { reads++; return targets; }, set: value => { targets = value; } });
  }
  const objects = [set, ...beads, ...fields], { cut, reports, pixel } = page(objects);
  // Straight down at x = 0, nothing selected: the beads from x = 0 rightwards on the red side.
  cut(pixel(0, 3), pixel(0, -3));
  assert.match(reports.at(-1), /^Slice · Set is two pieces now/);
  // (The copy as before: all of the group.)
  assert.equal(solidsIn(named(objects, 'Set · other side'), objects).length, count, 'the copy holds every bead, as before');
  assert.ok(reads <= 4 * count, `each Field's binding read a few times, not once for every bead: ${reads} reads for ${count} Fields`);
});

test('Slice switched with a cut tool out has the tool say at once what becomes of what is red', () => {
  const { tool, toggle, reports } = page([sphere(0, 'SDF Sphere 1')], { slice: false });
  tool.active = true;
  toggle();
  assert.match(reports.at(-1), /^Slice is on/);
  assert.equal(tool.relabelled, 1, 'switched on: its label says so before any press');
  toggle();
  assert.match(reports.at(-1), /^Slice is off/);
  assert.equal(tool.relabelled, 2, 'and switched off again');
});
