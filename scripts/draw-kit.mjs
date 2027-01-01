// Draw on surface's own placing (src/main-tools.ts), run with stand-ins for what main.ts hands it: for the tests of what
// it puts down (scripts/cage-add.test.mjs, cut-bent.test.mjs).
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

const { CAGE_FORMS, cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { cageBottom } = await load('cage-volumes');
const { primitiveBounds, NEW_PRIMITIVE_SIZES, scaledPrimitiveSizes } = await load('sdf-primitives');
const { surfacePosition } = await load('surface-draw');
const { NEW_SDF, normalizeSDF } = await load('sdf');
const { staysAsDrawn } = await load('sdf-deformation');
function drawJS() {
  const text = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8'), start = text.indexOf('  let drawShape: '), end = text.indexOf('  drawButton.disabled = false;', start);
  assert.ok(start >= 0 && end > start, 'main-tools.ts holds On surface where it was');
  return ts.transpileModule(text.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
/** On surface with Centre or Base (`rest`), drawing into the scene `objects`. `place` is its own: where the press was, the size, and
 * the surface pressed on, here the shape it belongs to. */
export function drawTool(rest, objects = []) {
  const said = [], registered = [], material = new THREE.MeshMatcapMaterial();
  let controller;
  const tiles = { '[data-add-sdf]': [], '[data-add-cage]': CAGE_FORMS.map(form => ({ dataset: { addCage: form.name }, setAttribute(name, value) { this[name] = value; } })) };
  const scope = { THREE, CAGE_FORMS, cageBottom, primitiveBounds, NEW_PRIMITIVE_SIZES, scaledPrimitiveSizes, surfacePosition, staysAsDrawn,
    document: { querySelector: () => ({}), querySelectorAll: selector => tiles[selector] ?? [] },
    createSurfaceRestChoice: () => ({ rest, setShown() {} }), report: text => said.push(text),
    setSurfaceDraw: value => { controller = value; }, createSurfaceDraw: options => options, getSurfaceDraw: () => ({ active: true }),
    renderer: { domElement: null }, view: { camera: null, setNavigationEnabled() {} }, selection: { surfaceAt() {}, select() {} },
    isInteracting: () => false, placementActive: () => false, tools: { setSuspended() {} }, gizmoSuspended: () => false,
    syncPalette() {}, syncPaletteSoon() {}, invalidate() {}, getSelected: () => [], display: { model: on => on ?? undefined },
    beginEdit() {}, commitEdit() {}, modifiers: { update() {} }, getSpawnScale: () => 1, objects, removeObjects() {},
    newSDF: shape => Object.assign(new THREE.Mesh(new THREE.BufferGeometry(), material),
      { userData: { kind: `sdf-${shape}`, shading: 'white', parentId: null, sdf: normalizeSDF({ ...NEW_SDF, ...NEW_PRIMITIVE_SIZES[shape] }) } }),
    newCage: form => newCageMesh(cageForm(form), material, 'white'),
    registerObject: (mesh, frame, name) => { mesh.name = name ?? `${mesh.userData.kind} ${registered.length + 1}`; registered.push(mesh); objects.push(mesh); } };
  const { chooseDrawShape } = new Function(...Object.keys(scope), `${drawJS()}\nreturn { chooseDrawShape };`)(...Object.values(scope));
  return { chooseDrawShape, place: (...args) => controller.place(...args), said, registered, tiles };
}
