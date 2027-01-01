import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { objectNumbers } from './object-numbers.mjs';

// The cut tools' Slice (src/main.ts, the screen cut's onCommit and the Slice
// switch), the actual code run without WebGL, as relief.test.mjs runs Emboss:
// with the helpers it calls (registerObject, cuttingSDFs, clipboardEntries,
// placeCopies, worldBounds, groupUnder) cut out of main.ts with it.
export const { isSDF, sdfSeed, normalizeSDF, sdfJobObjects } = await load('sdf');
const { isGridShape, isCage } = await load('grid-shape');
const { cageAwaited, cageBounds, cageGuessBounds } = await load('cage-volumes');
const { sdfAssemblies } = await load('sdf-scope');
const { isObjectHidden, applyObjectVisibility, cageFormless, cageUnmade, formsComingSaid, formsComingWhen } = await load('object-visibility');
export const { withDescendants, parentOf, reparent } = await load('hierarchy');
const { sourceGeometry } = await load('modifiers');
const { primitiveBounds } = await load('sdf-primitives');
const { isModifier } = await load('modifier-objects');
const { createWholeFields } = await load('whole-fields');
const { isLocator, createLocatorGeometry } = await load('locator');
const { relinkCopies, leaveIsolationBehind } = await load('object-copies');
const { cutBoxReaches, cutSolidReaches, screenCutBox, screenCutCylinder, screenCutPolygon } = await load('screen-cut');
const { configureAffineBounds } = await load('affine-bounds');
export const { deformers, bendTargets, isShaped, keepingBends, names, deformationDescriptor, staysAsDrawn } = await load('sdf-deformation');
export const { bentBox } = await load('sdf-warp');
const { inUpdatePass } = await load('update-pass');
const { defaultVolumeSettings } = await load('volume-types');
export const { volumeFieldAt } = await load('volume');
export const { instantiateVolumeKernel } = await load('volume-wasi');
export const { createVolumeKernel } = await load('volume-kernel');
export const sliceModule = await load('sdf-slice');
export const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;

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

/** A scene of `objects` and the page around the cut tools, Slice on or off: `cut(start, end)` draws a line (screen pixels; the front view,
 * or the view from `eye` toward the middle; without perspective unless it is asked for). */
export function page(objects, { slice = true, eye = [0, 0, 10], perspective = false } = {}) {
  const reports = [], buttons = new Map();
  const button = selector => { if (!buttons.has(selector)) buttons.set(selector, { selector, disabled: true, setAttribute() {} }); return buttons.get(selector); };
  let options = null;
  // (The cut tool as main.ts holds it: `active` while out; `relabelled`, how often it was asked to say again what becomes of what is red.)
  const tool = { active: false, momentary: false, drawing: false, shape: 'line', relabelled: 0, begin() {}, cancel() {}, relabel() { tool.relabelled++; } };
  const camera = perspective ? new THREE.PerspectiveCamera(40, 4 / 3, .1, 100) : new THREE.OrthographicCamera(-4, 4, 3, -3, .1, 100);
  camera.position.set(...eye); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const viewport = { width: 800, height: 600 };
  const dependencies = { THREE, wasm, ...sliceModule, objects, wholeFields: createWholeFields(objects), isSDF, isGridShape, isCage, cageAwaited, cageBounds, cageGuessBounds, cageFormless, cageUnmade, formsComingSaid, formsComingWhen, sdfSeed, normalizeSDF, sdfAssemblies, isObjectHidden, applyObjectVisibility, withDescendants, parentOf, reparent,
    sourceGeometry, primitiveBounds, isModifier, isLocator, relinkCopies, leaveIsolationBehind, cutBoxReaches, cutSolidReaches, configureAffineBounds, bendTargets, deformationDescriptor, deformers, isShaped, staysAsDrawn, bentBox, inUpdatePass, keepingBends, names, keysFor: id => id === 'undo' ? ['Ctrl+Z'] : [],
    objectNumbers: objectNumbers(),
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
    return { selection, selected: () => selected, clipboardEntries, placeCopies };`)(...Object.values(dependencies));
  if (slice) button('#screen-cut-slice').onclick();
  /** A line from `start` to `end` on the screen, as the tool hands it over (its left side is red). */
  const line = (start, end) => {
    const box = screenCutBox(camera, new THREE.Vector2(...start), new THREE.Vector2(...end), viewport, options.getBounds());
    assert.ok(box, 'the line makes a cut');
    return { shape: 'line', ...box };
  };
  return {
    reports, selection: scope.selection, selected: scope.selected, line, commit: cut => options.onCommit(cut), tool,
    /** What the page hands the cut tool (createScreenCut's options). */
    handed: () => options,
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
    /** Where a world point (x, y) is on the screen (the front view). */
    pixel: (x, y) => [(x + 4) / 8 * viewport.width, (3 - y) / 6 * viewport.height],
    /** Where a world point is on the screen, from any view. */
    screen(point) { const seen = point.clone().project(camera); return [(seen.x + 1) / 2 * viewport.width, (1 - seen.y) / 2 * viewport.height]; },
    /** Copies of `sources` with all they hold, placed as a paste places them (`inPlace`: as Shift+drag does, beside their originals). */
    copy(sources, inPlace = false) { const entries = scope.clipboardEntries(sources), copies = scope.placeCopies(entries, inPlace); for (const entry of entries) entry.material.dispose(); return copies; },
  };
}
export function sphere(x, name, radius = 1) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-sphere', shading: 'white', parentId: null, sdf: { blend: .25, operation: 'union', radius } };
  mesh.position.x = x; mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
export function field(targets, parent = null) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'field', shading: 'white', parentId: parent?.uuid ?? null, fieldTargets: targets ? targets.map(target => target.uuid) : null,
    field: { radius: 10, strength: 1, translation: [0, .3, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  mesh.name = 'Field 1'; return mesh;
}
/** A Lattice beside `targets` (null: bending what its parent holds), every point of its cage moved by `lift`. */
export function lattice(targets, parent, lift) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'lattice', shading: 'white', parentId: parent?.uuid ?? null,
    lattice: { offsets: Array.from({ length: 27 }, () => lift).flat(), targets: targets ? targets.map(target => target.uuid) : null } };
  mesh.name = 'Lattice 1'; return mesh;
}
/** A converted mesh (To SDF) of a ball of radius 1 at the middle, its box its source mesh's. */
export function converted(name) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, sdf: { blend: 0, operation: 'union' } };
  mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A converted mesh of a coarse ball (its source 36 triangles: six around, four high), Smooth on or off, at the detail To SDF
 * gives it, turned so that what Smooth rounds out past its source's box lies along x: its source's box reaches 0.866 either
 * way there, its triangles rounded 0.940. */
export function coarse(name, smooth) {
  // (Its seam welded, as an import's is: closed, as the converter takes it.)
  const ball = new THREE.SphereGeometry(1, 6, 4), source = new THREE.BufferGeometry().setAttribute('position', ball.getAttribute('position')).setIndex(ball.index);
  const mesh = new THREE.Mesh(mergeVertices(source, 1e-6), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, sdf: { blend: 0, operation: 'union' },
    volume: { ...defaultVolumeSettings(2), ...(smooth ? { smooth: true } : {}) } };
  mesh.rotation.y = Math.PI / 2; mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A group (a null) holding `members`. */
export function group(name, members) {
  const set = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  set.userData = { kind: 'null', shading: 'white', parentId: null }; set.name = name;
  for (const mesh of members) mesh.userData.parentId = set.uuid;
  return set;
}
