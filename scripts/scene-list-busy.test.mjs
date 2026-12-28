import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// The Scene list's eyes and fold arrows once the scene is no longer busy: the real list (src/outliner.ts) on a
// stand-in page, with main.ts's own busy flag, its tests of what is under way and its refresh of the panels, cut out
// of main.ts and run as they are (as tool-undo-steps.test.mjs runs main.ts's code). A refresh of the list made while
// the scene is busy, or while a handle of the gizmo is dragged, greys every eye and fold arrow, as ever. Nothing gave
// them back when that ended: after a project opened, a shape was imported or baked, a modifier was added or a copy
// was dragged off with Shift, no eye and no arrow answered a press until a row was pressed.
const { createOutliner } = await load('outliner');
const { withDescendants } = await load('hierarchy');
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
function mainPart(from, to) {
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main.ts still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return ts.transpileModule(mainSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

/** A stand-in page. `counts`: what was done to the list since they were last cleared (elements made, put in or taken
 * out, attributes written, and `disabled` written on a row's own buttons, which is what greys an eye or an arrow). */
function standIn() {
  const counts = { made: 0, moved: 0, attributes: 0, disabled: 0 };
  const take = node => { const siblings = node.parentElement?.children; if (siblings) siblings.splice(siblings.indexOf(node), 1); node.parentElement = null; };
  function element(tag = 'div', row = false) {
    let disabled = false;
    const node = {
      tag, id: '', children: [], parentElement: null, dataset: {}, hidden: false, textContent: '', title: '', className: '', innerHTML: '', attributes: new Map(),
      style: { setProperty(name, value) { this[name] = value; } }, classList: { add() {}, remove() {}, toggle() {} },
      get disabled() { return disabled; }, set disabled(value) { if (row) counts.disabled++; disabled = !!value; },
      get childElementCount() { return node.children.length; },
      setAttribute(name, value) { counts.attributes++; node.attributes.set(name, String(value)); }, getAttribute: name => node.attributes.get(name) ?? null,
      removeAttribute(name) { counts.attributes++; node.attributes.delete(name); },
      insertBefore(child, before) { counts.moved++; take(child); node.children.splice(before ? node.children.indexOf(before) : node.children.length, 0, child); child.parentElement = node; },
      append(...nodes) { for (const child of nodes) node.insertBefore(child, null); },
      replaceChildren(...nodes) { counts.moved++; for (const child of node.children) child.parentElement = null; node.children = [...nodes]; for (const child of nodes) child.parentElement = node; },
      remove() { counts.moved++; take(node); },
      querySelector: selector => node.children.find(child => child.tag === selector) ?? null, querySelectorAll: () => [],
      addEventListener() {}, scrollIntoView() {}, focus() {},
    };
    return node;
  }
  const known = new Map();
  const document = {
    body: element('body'),
    createElement(tag) { counts.made++; return element(tag, true); },
    createTextNode: text => ({ tag: '#text', textContent: text, parentElement: null }),
    // (Every element asked for by its id is there, but the button that brings a hidden list back: the page may have none.)
    querySelector(selector) {
      if (selector === '#show-outliner') return null;
      if (!known.has(selector)) known.set(selector, Object.assign(element(), { id: selector.slice(1) }));
      return known.get(selector);
    },
    querySelectorAll: () => [],
  };
  return { counts, document, clear() { for (const key of Object.keys(counts)) counts[key] = 0; } };
}

/** A scene of `groups` groups, each holding `inside` shapes, in the Scene list, with main.ts's own busy flag
 * (setSceneBusy), tests of what is under way (isInteracting, placementActive) and refresh of the panels (syncPalette,
 * syncPaletteSoon) over it. */
function page(groups = 1, inside = 2) {
  const { counts, document, clear } = standIn();
  const objects = [];
  for (let g = 0; g < groups; g++) {
    const group = new THREE.Mesh(); group.name = `Null ${g + 1}`; group.userData = { kind: 'null', parentId: null };
    objects.push(group);
    for (let i = 0; i < inside; i++) {
      const shape = new THREE.Mesh(); shape.name = `SDF Sphere ${g * inside + i + 1}`; shape.userData = { kind: 'sdf-sphere', parentId: group.uuid, sdf: { blend: 0, operation: 'union' } };
      objects.push(shape);
    }
  }
  // What is under way, as main.ts's own tests of it read it: a handle of the gizmo held (tools.interacting), a polygon being drawn.
  const tools = { interacting: false, setSuspended() {} }, polygonEditor = { drawing: false, interacting: false, targets: [] };
  const hidden = [];
  const outliner = { sync: (...values) => list.sync(...values), unlock: () => list.unlock() };
  const dependencies = {
    document, objects, selected: [], tools, polygonEditor, outliner, withDescendants,
    workplane: { placing: false }, curveEditor: null, screenCut: null, surfaceDraw: null, pivotEditor: null, latticeHandles: null, cageHandles: null, softSpot: null, cylinderHandles: null,
    selectionModes: null, channels: null, objectOptions: null, alignmentControls: null, inspector: null, toolContext: null, workspaceUI: null,
    ceramicControls: null, cylinderControls: null, light: null, projectSession: null, sliding: false,
    modifiers: { update() {} }, selection: { invalidateSurfaceHover() {} }, invalidate() {}, syncActions() {},
    isLocator: mesh => mesh.userData.kind === 'null', isModifier: () => false, isCurve: () => false, getLocatorDisplayScale: mesh => mesh.scale,
    scaleMagnitude: () => 1, spawnScale: 1, slider: {}, value: {}, shadingModels: () => [], wireModels: () => [], selectedWire: () => 'off',
    wireframe: { setAttribute() {}, dataset: {} }, WIRE_LABELS: { off: 'off' }, shadingButtons: [], ceramicButton: { setAttribute() {} },
    ceramicOf: () => null, ceramicKey: () => '', drawCeramicPins() {}, matcapsLit: false, MATCAP_STAND_INS: {}, editableCylinder: () => null,
    getCylinderParameters: () => null, latticeDivisions: () => [],
  };
  const js = [mainPart('  function gizmoSuspended()', '  function editableCylinder()'), mainPart('  function syncPaletteSoon() {', '  type SceneState ='),
    mainPart('  function setSceneBusy(', '  function beginTransform(')].join('\n');
  const main = new Function(...Object.keys(dependencies), `let sceneBusy = false, busyRevision = 0, paletteDue = false, syncingPalette = false, uniformScale = 1,
      activeShading = 'clay', activeCeramic = null, lightShowing = '';
    ${js}
    return { setSceneBusy, syncPalette, syncPaletteSoon, isInteracting, placementActive };`)(...Object.values(dependencies));
  Object.assign(globalThis, { document, window: { addEventListener() {}, innerWidth: 1200, innerHeight: 800 } });
  // (As main.ts makes it: what the list asks before it greys an eye or an arrow, and again at each press.)
  const list = createOutliner(objects, () => {}, () => {}, { focus() {} }, () => {}, () => main.isInteracting() || main.placementActive(), () => {},
    { onToggleVisibility: mesh => hidden.push(mesh.name), isVisible: () => true });
  const found = className => { const all = [], walk = node => { for (const child of node.children ?? []) { if (child.className === className) all.push(child); walk(child); } }; walk(document.querySelector('#object-list')); return all; };
  list.sync([]); clear();
  return {
    ...main, counts, clear, objects, tools, polygonEditor, hidden,
    /** The list refreshed, as a change of the scene or of the selection refreshes it. */
    refresh: () => list.sync([]),
    get eyes() { return found('object-visibility'); },
    /** The fold arrows of the rows that hold others. */
    get arrows() { return found('object-collapse').filter(arrow => !arrow.hidden); },
    /** How many of the eyes and fold arrows are greyed. */
    get greyed() { return [...this.eyes, ...this.arrows].filter(button => button.disabled).length; },
    /** A press on an eye or a fold arrow, as the page hears it (a greyed one hears none: the browser keeps it). */
    press(button) { if (!button.disabled) button.onclick({ preventDefault() {}, stopPropagation() {} }); },
    /** Whether the rows a group holds are folded away. */
    folded: arrow => arrow.parentElement.children.find(child => child.className === 'object-children').hidden,
  };
}

test('eyes and fold arrows greyed by a refresh made while the scene was busy answer again as soon as it is not', () => {
  const view = page();
  assert.equal(view.eyes.length, 3); assert.equal(view.arrows.length, 1); assert.equal(view.greyed, 0);
  // A project opens: the scene is busy, and its objects arrive in the list meanwhile.
  view.setSceneBusy(true); view.refresh();
  assert.equal(view.greyed, 4, 'greyed while busy, as ever');
  view.press(view.eyes[1]); view.press(view.arrows[0]);
  assert.deepEqual(view.hidden, []); assert.equal(view.folded(view.arrows[0]), false, 'and nothing answers');
  view.setSceneBusy(false);
  assert.equal(view.greyed, 0, 'every eye and fold arrow answers once the scene is no longer busy');
  view.press(view.eyes[1]); view.press(view.arrows[0]);
  assert.deepEqual(view.hidden, ['SDF Sphere 1'], 'a press on an eye hides its shape at once');
  assert.equal(view.folded(view.arrows[0]), true, 'and a press on a fold arrow folds its rows away');
});

test('a job that failed or was cancelled, or one that left the list alone, gives them back as well', () => {
  const view = page();
  // The list refreshed, then the job fails: the busy flag is put down all the same (each job's `finally`).
  view.setSceneBusy(true); view.refresh(); view.setSceneBusy(false);
  assert.equal(view.greyed, 0);
  // Busy twice over (a command that waits for the form, then its own job), free once.
  view.setSceneBusy(true); view.setSceneBusy(true); view.refresh(); view.setSceneBusy(false);
  assert.equal(view.greyed, 0);
  // A job that never refreshes the list (Export STL): nothing is greyed while it runs, as ever, and a press is still refused.
  view.setSceneBusy(true);
  assert.equal(view.greyed, 0, 'not greyed by the busy flag alone, as ever');
  view.press(view.arrows[0]);
  assert.equal(view.folded(view.arrows[0]), false, 'a press while busy is refused, as ever');
  view.setSceneBusy(false);
  assert.equal(view.greyed, 0);
});

test('a copy dragged off with Shift on the gizmo: greyed while the handle is held, as ever, and given back when it is let go', () => {
  const view = page();
  // The handle is taken, and the copy arrives in the list (main.ts duplicateForDrag).
  view.tools.interacting = true; view.refresh();
  assert.equal(view.greyed, 4, 'greyed while a handle is dragged, as ever');
  // While it is dragged the panels are refreshed, at once or in the next frame: nothing is given back yet.
  view.syncPaletteSoon(); view.syncPalette();
  assert.equal(view.greyed, 4, 'still greyed while the handle is held');
  // Let go: the gizmo asks for the panels once more (tools.ts finish; main.ts syncPaletteSoon).
  view.tools.interacting = false; view.syncPaletteSoon();
  assert.equal(view.greyed, 0, 'every eye and fold arrow answers once the handle is let go');
});

test('while a tool is out the eyes and fold arrows stay greyed, whatever refreshes the panels', () => {
  const view = page();
  view.polygonEditor.drawing = true; view.refresh();
  assert.equal(view.greyed, 4);
  view.syncPalette(); view.setSceneBusy(false);
  assert.equal(view.greyed, 4, 'a polygon is still being drawn');
  // Put away: the page refreshes the panels and the list (main.ts onDrawingChange).
  view.polygonEditor.drawing = false; view.syncPalette(); view.refresh();
  assert.equal(view.greyed, 0);
});

test('thousands of rows: giving them back writes only what greys them, once, and no other busy change touches a row', () => {
  const view = page(20, 99), rows = view.objects.length, buttons = view.eyes.length + view.arrows.length;
  assert.equal(rows, 2000); assert.equal(buttons, 2020);
  const untouched = { made: 0, moved: 0, attributes: 0, disabled: 0 };
  // Busy begins, begins again, and ends, with no refresh of the list meanwhile: no row is touched.
  view.setSceneBusy(true); view.setSceneBusy(true); view.setSceneBusy(false); view.setSceneBusy(false); view.syncPalette();
  assert.deepEqual(view.counts, untouched, 'nothing greyed, nothing to give back');
  // Greyed by a refresh while busy; more busy changes that are not its end touch nothing.
  view.setSceneBusy(true); view.refresh();
  assert.equal(view.greyed, buttons);
  view.clear(); view.setSceneBusy(true); view.syncPalette();
  assert.deepEqual(view.counts, untouched, 'busy still: no row is touched');
  // Its end gives every eye and arrow back, and builds, moves and rewrites nothing else.
  view.setSceneBusy(false);
  assert.equal(view.greyed, 0);
  assert.deepEqual(view.counts, { made: 0, moved: 0, attributes: 0, disabled: rows * 2 }, 'only what greys an eye or an arrow is written');
  // Free already: nothing more.
  view.clear(); view.setSceneBusy(false); view.syncPalette(); view.syncPaletteSoon();
  assert.deepEqual(view.counts, untouched);
});
