import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The dots of a Bézier curve (src/curve-editor.ts) and of an SDF polygon
// (src/polygon-editor.ts) as a finger, the pen and the mouse use them, on a
// stand-in page: what a press, a hold and a second finger do, what the
// footer says when the polygon pen and the Bézier pen are put away, and where
// the move arrows sit after Drop to Floor (main.ts): a polygon's, a curve's and
// a lattice's points, and the pivot while Edit Pivot is on.

/** Stand-in page elements, enough for the dots to be built, placed and pressed. */
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null; this.dataset = {}; this.attributes = {}; this.listeners = {};
    this.hidden = false; this.disabled = false; this.namespaceURI = 'http://www.w3.org/2000/svg'; this.textContent = '';
    this.style = { cssText: '', setProperty(name, value) { this[name] = value; } };
    const captured = new Set();
    this.setPointerCapture = id => captured.add(id); this.hasPointerCapture = id => captured.has(id); this.releasePointerCapture = id => captured.delete(id);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  closest() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  focus() {}
}
const windowListeners = {};
// (The box that holds the page while one is open, opened with showModal: the page's `dialog:modal`.)
let holding = null;
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever `holding` says so.)
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!holding });
globalThis.Element = Element;
globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
  querySelector: () => new Element() };
globalThis.window = { addEventListener(type, listener) { (windowListeners[type] ??= []).push(listener); } };
/** Sends an event to the window's listeners (the editors listen there for moves, lifts and keys). */
const fire = (type, event) => { for (const listener of windowListeners[type] ?? []) listener({ preventDefault() {}, stopImmediatePropagation() {}, target: { closest: () => null }, ...event }); };

const { createCurveEditor } = await load('curve-editor');
const { createPolygonEditor } = await load('polygon-editor');
const { createLatticeHandles } = await load('lattice-handles');
const { latticePoint } = await load('modifier-objects');
const { createPivotEditor } = await load('pivot-editor');
const { worldPivotPosition } = await load('pivot');
const { dropToFloor, notDropped } = await load('floor');
const { parentOf, withDescendants } = await load('hierarchy');
const { isObjectVisible } = await load('object-visibility');
const { createHistory } = await load('history');
const { isCurve } = await load('modifier-objects');
const { newCageMesh, cageDetailOf, setCageDetail } = await load('cage-record');
const { cageForm } = await load('cage-forms');
const { isCage } = await load('grid-shape');
const { cagesChanged } = await load('cage-volumes');
const { cageDetailPutBackSaid } = await load('volume-quality');

// Looking straight down at the floor: world +X to the right, +Z down the screen.
const camera = new THREE.PerspectiveCamera(50, 800 / 600, .1, 100);
camera.position.set(0, 10, 0); camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
const corner = (x, z) => ({ position: [x, z], in: [0, 0], out: [0, 0] });
const square = () => [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
const buttons = parent => parent.children.flatMap(child => [...(child.tagName === 'BUTTON' ? [child] : []), ...buttons(child)]);
/** A press as the browser sends it, at a dot's place on the screen. */
const press = (dot, extra = {}) => ({ button: 0, pointerId: 1, pointerType: 'touch', isPrimary: true, shiftKey: false, altKey: false,
  clientX: parseFloat(dot.style.left), clientY: parseFloat(dot.style.top), preventDefault() {}, stopPropagation() {}, ...extra });

/** A page with a canvas and a log of what an editor asks of it. */
function page() {
  const viewport = new Element('div'), canvas = new Element('canvas'); viewport.append(canvas);
  const log = { starts: 0, changes: 0, ends: 0, navigation: [] };
  const common = { canvas, getCamera: () => camera, getWorkplane: () => ({ position: new THREE.Vector3(), orientation: new THREE.Quaternion() }),
    onStart: () => log.starts++, onChange: () => log.changes++, onEnd: () => log.ends++, onSelectionChange() {}, onDrawingChange() {},
    setNavigation: enabled => log.navigation.push(enabled), canEdit: () => true };
  const dot = key => buttons(viewport).find(button => button.dataset.polygonPoint === key || button.dataset.curvePoint === key);
  return { viewport, canvas, log, common, dot };
}
function polygonPage(contour = square()) {
  const { log, common, dot, viewport, canvas } = page();
  const polygon = new THREE.Mesh(); polygon.userData = { kind: 'sdf-polygon', sdf: { contour } }; polygon.updateMatrixWorld();
  const editor = createPolygonEditor({ ...common, getSelected: () => polygon, onCreate: () => polygon });
  editor.update();
  return { polygon, editor, log, dot, viewport, canvas };
}
function curvePage() {
  const { log, common, dot } = page();
  const curve = new THREE.Mesh();
  curve.userData = { kind: 'curve', curve: { points: [[-1, 0, 0], [1, 0, 0]].map(at => ({ position: at, in: [at[0] - .3, 0, 0], out: [at[0] + .3, 0, 0] })), closed: false, copies: 8 } };
  curve.updateMatrixWorld();
  const editor = createCurveEditor({ ...common, getSelected: () => curve, onCreate: () => curve, onDiscard() {} });
  editor.update();
  return { curve, editor, log, dot };
}

// Press and hold is the touchscreen's and the pen tip's right-click. ChromeOS
// and Android send it (contextmenu) while the press is still down, after the
// press has begun a drag that has not moved yet; Windows sends it after the
// lift. A corner held so switches when the press lifts without having moved;
// a press that moves first drags the corner, as before.
/** A right-click (contextmenu) as the browser sends it; `prevented` says whether its own menu was kept away. */
const menu = () => { const event = { prevented: false, preventDefault() { event.prevented = true; }, stopPropagation() {} }; return event; };
const others = (contour, index) => contour.filter((_, i) => i !== index);

test('press and hold on a polygon corner (a finger or the pen tip), lifted without moving, switches it to Bézier, as a right-click does, in one undo step', () => {
  const { polygon, editor, log, dot } = polygonPage();
  const before = structuredClone(polygon.userData.sdf.contour), anchor = dot('1:position'), from = press(anchor);
  anchor.onpointerdown(from);
  assert.equal(editor.interacting, true, 'the press has begun a drag, not yet moved');
  const hold = menu(); anchor.oncontextmenu(hold);
  assert.equal(hold.prevented, true, 'no browser menu');
  assert.deepEqual(polygon.userData.sdf.contour, before, 'held: nothing switched yet, the press may still drag');
  assert.equal(editor.interacting, true, 'the press still holds the corner');
  assert.deepEqual([log.starts, log.ends], [0, 0]);
  // A finger trembles a little: within the slack, it is still a hold.
  fire('pointermove', { pointerId: 1, clientX: from.clientX + 3, clientY: from.clientY - 2 });
  fire('pointerup', { pointerId: 1, clientX: from.clientX + 3, clientY: from.clientY - 2 });
  const after = polygon.userData.sdf.contour[1];
  assert.ok(Math.hypot(...after.out) > 0 && Math.hypot(...after.in) > 0, `corner 1 has its handles: ${JSON.stringify(after)}`);
  assert.deepEqual(after.position, before[1].position, 'the corner stays where it was');
  assert.deepEqual(others(polygon.userData.sdf.contour, 1), others(before, 1), 'the other corners stay');
  assert.deepEqual([log.starts, log.ends], [1, 1], 'switched once, one undo step');
  assert.equal(editor.interacting, false, 'the press is over');
  assert.equal(log.navigation.at(-1), true, 'the view can be turned again');
  // Held again and lifted, it goes back to a corner.
  anchor.onpointerdown(press(anchor)); anchor.oncontextmenu(menu());
  assert.deepEqual(polygon.userData.sdf.contour[1], after, 'held: not yet');
  fire('pointerup', { pointerId: 1 });
  assert.deepEqual(polygon.userData.sdf.contour, before);
  assert.deepEqual([log.starts, log.ends], [2, 2]);
  // A hold that the browser cancels, or that Escape ends, is not lifted: it switches nothing.
  anchor.onpointerdown(press(anchor)); anchor.oncontextmenu(menu()); fire('pointercancel', { pointerId: 1 }); fire('pointerup', { pointerId: 1 });
  anchor.onpointerdown(press(anchor)); anchor.oncontextmenu(menu()); fire('keydown', { key: 'Escape' }); fire('pointerup', { pointerId: 1 });
  assert.deepEqual(polygon.userData.sdf.contour, before);
  assert.deepEqual([log.starts, log.ends], [2, 2]);
});

test('a press held on a polygon corner and then dragged, however slowly, drags the corner as before: the hold switches nothing', () => {
  const { polygon, editor, log, dot } = polygonPage();
  const before = structuredClone(polygon.userData.sdf.contour), anchor = dot('1:position'), from = press(anchor);
  anchor.onpointerdown(from);
  const hold = menu(); anchor.oncontextmenu(hold);
  assert.equal(hold.prevented, true, 'no browser menu');
  // A careful start: a pause, a little within the slack, then on.
  for (const dx of [2, 4, 6, 12, 20, 30]) fire('pointermove', { pointerId: 1, clientX: from.clientX + dx, clientY: from.clientY });
  assert.equal(editor.interacting, true, 'still dragging');
  fire('pointerup', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY });
  const dragged = polygon.userData.sdf.contour[1];
  assert.ok(dragged.position[0] > before[1].position[0] + .1, `the corner was dragged to the right: ${dragged.position}`);
  assert.deepEqual([dragged.in, dragged.out], [before[1].in, before[1].out], 'still a corner: not switched');
  assert.deepEqual(others(polygon.userData.sdf.contour, 1), others(before, 1), 'the other corners stay');
  assert.deepEqual([log.starts, log.ends], [1, 1], 'the drag, one undo step');
  assert.equal(editor.interacting, false);
  assert.equal(log.navigation.at(-1), true, 'the view can be turned again');
});

test('a right-click on a polygon corner still switches it at once, as does a hold sent after the lift (Windows); a press that has begun to drag still drags', () => {
  const { polygon, editor, log, dot } = polygonPage();
  const anchor = dot('1:position');
  // The mouse's right button (and the pen's side button) sends no left press first.
  anchor.onpointerdown(press(anchor, { button: 2, pointerType: 'mouse' }));
  assert.equal(editor.interacting, false);
  const click = menu(); anchor.oncontextmenu(click);
  assert.equal(click.prevented, true, 'no browser menu');
  assert.ok(Math.hypot(...polygon.userData.sdf.contour[1].out) > 0, 'switched to Bézier');
  assert.deepEqual([log.starts, log.ends], [1, 1]);
  // A drag under way is the drag's: a menu arriving then switches nothing.
  const moved = structuredClone(polygon.userData.sdf.contour), from = press(anchor, { pointerType: 'mouse' });
  anchor.onpointerdown(from);
  fire('pointermove', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY });
  assert.equal(editor.interacting, true);
  anchor.oncontextmenu(menu());
  fire('pointerup', { pointerId: 1, clientX: from.clientX + 30, clientY: from.clientY });
  const dragged = polygon.userData.sdf.contour[1];
  assert.ok(dragged.position[0] > moved[1].position[0] + .1, `the corner was dragged to the right: ${dragged.position}`);
  assert.deepEqual([dragged.in, dragged.out], [moved[1].in, moved[1].out], 'its handles kept, not switched off');
  assert.deepEqual([log.starts, log.ends], [2, 2], 'the drag its own undo step');
  // Windows sends a finger's or the pen tip's hold once the press has lifted: it switches at once.
  const third = dot('2:position'), at = press(third);
  third.onpointerdown(at); fire('pointerup', { pointerId: 1, clientX: at.clientX, clientY: at.clientY });
  assert.deepEqual(polygon.userData.sdf.contour[2], corner(1, 1), 'a press and lift alone switches nothing');
  third.oncontextmenu(menu());
  assert.ok(Math.hypot(...polygon.userData.sdf.contour[2].out) > 0, 'corner 2 switched to Bézier');
  assert.deepEqual([log.starts, log.ends], [3, 3], 'its own undo step');
  // A right-click with no press at all.
  dot('3:position').oncontextmenu(menu());
  assert.ok(Math.hypot(...polygon.userData.sdf.contour[3].out) > 0, 'corner 3 switched to Bézier');
  assert.deepEqual([log.starts, log.ends], [4, 4]);
  // A handle held and lifted switches nothing, as a right-click on a handle does nothing.
  const kept = structuredClone(polygon.userData.sdf.contour), handle = dot('3:out');
  handle.onpointerdown(press(handle)); handle.oncontextmenu(menu()); fire('pointerup', { pointerId: 1 });
  handle.oncontextmenu(menu());
  assert.deepEqual(polygon.userData.sdf.contour, kept);
  assert.deepEqual([log.starts, log.ends], [4, 4]);
});

// While one finger turns or pinches the view, a second may land on a dot. The
// pens' own presses leave such a finger to the view (isPrimary), as On
// surface, Matrix's arrows and the paint brush do.
test('a second finger landing on a curve\'s or a polygon\'s dot takes no point and leaves the view alone', () => {
  const second = { pointerId: 2, isPrimary: false };
  const shape = polygonPage();
  shape.dot('1:position').onpointerdown(press(shape.dot('1:position'), second));
  assert.equal(shape.editor.interacting, false, 'polygon: no drag');
  assert.equal(shape.editor.selection, null, 'polygon: no point chosen');
  assert.deepEqual(shape.log.navigation, [], 'polygon: the view keeps turning');
  fire('pointermove', { ...second, clientX: 0, clientY: 0 }); fire('pointerup', second);
  assert.deepEqual(shape.polygon.userData.sdf.contour, square(), 'polygon: nothing moved');
  const path = curvePage(), knots = structuredClone(path.curve.userData.curve);
  path.dot('0:position').onpointerdown(press(path.dot('0:position'), second));
  assert.equal(path.editor.interacting, false, 'curve: no drag');
  assert.equal(path.editor.selection, null, 'curve: no knot chosen');
  assert.deepEqual(path.log.navigation, [], 'curve: the view keeps turning');
  fire('pointermove', { ...second, clientX: 0, clientY: 0 }); fire('pointerup', second);
  assert.deepEqual(path.curve.userData.curve, knots, 'curve: nothing moved');
  // The first finger (or the mouse, or the pen) still takes the dot.
  path.dot('0:position').onpointerdown(press(path.dot('0:position')));
  assert.equal(path.editor.interacting, true);
  assert.deepEqual(path.editor.selection?.keys, ['0:position']);
  fire('pointerup', { pointerId: 1 });
  shape.dot('1:position').onpointerdown(press(shape.dot('1:position')));
  assert.equal(shape.editor.interacting, true);
  assert.deepEqual(shape.editor.selection?.keys, ['1:position']);
  fire('pointerup', { pointerId: 1 });
});

// The polygon pen as main.ts sets it up (its options and its footer lines, cut out of main.ts).
const MAIN = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (`source`: main.ts, or main-arrange.ts or main-tools.ts, cut out of it, docs/main-ts-split.md.)
const ARRANGE = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8'), TOOLS = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
function passage(from, to, source = MAIN) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${source === MAIN ? 'main.ts' : source === ARRANGE ? 'main-arrange.ts' : 'main-tools.ts'} holds "${from.trim()}"`);
  return ts.transpileModule(source.slice(start, end + to.length), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const nothing = () => {};
/** Where a world point on the floor is on the screen. */
const screen = (x, z) => { const p = new THREE.Vector3(x, 0, z).project(camera); return { clientX: (p.x + 1) / 2 * 800, clientY: (1 - p.y) / 2 * 600 }; };
function polygonPen() {
  const { viewport, canvas } = page();
  // (The footer as it reads, and each line said in turn.)
  const status = { textContent: '', said: [] }, selected = [], made = [];
  const scope = {
    createPolygonEditor, renderer: { domElement: canvas }, view: { camera, setNavigationEnabled: nothing }, selected,
    workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion(), placing: false },
    addPolygon: (contour, frame) => {
      const mesh = new THREE.Mesh(); mesh.visible = true; mesh.userData = { kind: 'sdf-polygon', sdf: { contour } };
      mesh.position.copy(frame.position); mesh.quaternion.copy(frame.orientation); mesh.updateMatrixWorld();
      made.push(mesh); selected.splice(0, selected.length, mesh); return mesh;
    },
    beginTransform: nothing, modifiers: { update: nothing }, tools: { sync: nothing, setSuspended: nothing, interacting: false, tool: 'select' },
    syncPaletteSoon: nothing, endTransform: nothing, syncComponentTools: nothing, report: message => { status.textContent = message; status.said.push(message); },
    gizmoSuspended: () => false, selectionModes: null, sceneBusy: false, placementActive: () => false, projectSession: null,
    syncPalette: nothing, outliner: { sync: nothing }, invalidate: nothing, curveEditor: null, screenCut: null,
  };
  // (main-tools.ts's, with main.ts's setter for the pen and the getters, as main.ts hands them over.)
  const js = passage('  setPolygonEditor(createPolygonEditor({', '\n  }));\n', TOOLS);
  const handed = `const setPolygonEditor = value => { polygonEditor = value; }, getSelected = () => selected, getCurveEditor = () => curveEditor,
    getScreenCut = () => screenCut, getSelectionModes = () => selectionModes, getProjectSession = () => projectSession, isSceneBusy = () => sceneBusy;`;
  const editor = new Function(...Object.keys(scope), `let polygonEditor = null;\n${handed}\n${js}\nreturn polygonEditor;`)(...Object.values(scope));
  const [down] = viewport.listeners.pointerdown;
  const click = (x, z) => down({ button: 0, altKey: false, isPrimary: true, pointerId: 1, target: canvas, ...screen(x, z), preventDefault() {}, stopImmediatePropagation() {} });
  return { editor, status, made, selected, click };
}

test('the polygon pen put away with an outline it cannot make says why; Escape says nothing of a polygon to edit', () => {
  const SELECT = /Select points or handles/, PEN = /^Polygon · Click points/;
  const pen = polygonPen();
  pen.editor.beginDrawing(); assert.match(pen.status.textContent, PEN);
  pen.click(-1, -1); pen.click(1, -1);
  // As W, E or R puts it away, or another Create, the Bézier pen or the Polygon button again.
  pen.editor.finishDrawing();
  assert.deepEqual([pen.editor.drawing, pen.made.length], [false, 0], 'put away, nothing made');
  assert.doesNotMatch(pen.status.textContent, SELECT, 'no polygon to select points of');
  assert.equal(pen.status.textContent, 'Use 3–64 finite contour points within ±1000 local units.', 'why it was not made, as Enter says it');
  pen.editor.beginDrawing();
  for (const [x, z] of [[-1, -1], [1, 1], [1, -1], [-1, 1]]) pen.click(x, z);
  pen.editor.finishDrawing();
  assert.equal(pen.made.length, 0);
  assert.equal(pen.status.textContent, 'The contour crosses itself. Move the crossing points apart.');
  // Escape, and the Inspector's Cancel: nothing made.
  pen.editor.beginDrawing(); pen.click(-1, -1);
  fire('keydown', { key: 'Escape' });
  assert.equal(pen.editor.drawing, false);
  assert.doesNotMatch(pen.status.textContent, SELECT);
  assert.doesNotMatch(pen.status.textContent, PEN, 'nor the pen\'s own line: it is put away');
  assert.equal(pen.status.textContent, 'Polygon cancelled.', 'as a Polygon cut says "Polygon cut cancelled."');
  pen.editor.beginDrawing(); pen.click(-1, -1); pen.editor.cancelDrawing();
  assert.equal(pen.made.length, 0);
  assert.equal(pen.status.textContent, 'Polygon cancelled.');
  // Taken out and put away again with nothing drawn: no reason to give.
  pen.editor.beginDrawing(); pen.editor.finishDrawing();
  assert.equal(pen.status.textContent, 'Polygon cancelled.');
});

test('the polygon pen\'s lines where a polygon is there to edit are as they were', () => {
  const SELECT_LINE = 'Polygon · Select points or handles · Right-click a point to toggle Bézier handles · Extrusion height and bevel in Options';
  const pen = polygonPen();
  // Closed with Enter, and by putting the pen away: made, and said as before.
  pen.editor.beginDrawing();
  for (const [x, z] of [[-1, -1], [1, -1], [0, 1]]) pen.click(x, z);
  fire('keydown', { key: 'Enter' });
  assert.equal(pen.made.length, 1); assert.equal(pen.status.textContent, SELECT_LINE);
  pen.editor.beginDrawing();
  for (const [x, z] of [[2, 2], [4, 2], [3, 4]]) pen.click(x, z);
  pen.editor.finishDrawing();
  assert.equal(pen.made.length, 2); assert.equal(pen.status.textContent, SELECT_LINE);
  // Enter with too few points keeps the pen out and says why, as before.
  pen.editor.beginDrawing(); pen.click(-1, -1);
  fire('keydown', { key: 'Enter' });
  assert.equal(pen.editor.drawing, true); assert.match(pen.status.textContent, /3–64 finite contour points/);
  // Escape with a polygon still selected from before: that polygon's line, as before.
  fire('keydown', { key: 'Escape' });
  assert.equal(pen.editor.drawing, false); assert.equal(pen.made.length, 2); assert.equal(pen.status.textContent, SELECT_LINE);
  // Put away with an outline it cannot make, a polygon still selected from before: why, then that
  // polygon's line, as before. By W, E or R, another Create or the Bézier pen (two points)...
  pen.editor.beginDrawing(); pen.click(-1, -1); pen.click(1, -1); pen.status.said.length = 0;
  pen.editor.finishDrawing();
  assert.deepEqual([pen.editor.drawing, pen.made.length, pen.selected.length], [false, 2, 1], 'put away, nothing made, the polygon still selected');
  assert.deepEqual(pen.status.said, ['Use 3–64 finite contour points within ±1000 local units.', SELECT_LINE]);
  // ...and by the Polygon button again (an outline that crosses itself).
  pen.editor.beginDrawing();
  for (const [x, z] of [[-1, -1], [1, 1], [1, -1], [-1, 1]]) pen.click(x, z);
  pen.status.said.length = 0;
  pen.editor.beginDrawing();
  assert.deepEqual([pen.editor.drawing, pen.made.length], [false, 2]);
  assert.deepEqual(pen.status.said, ['The contour crosses itself. Move the crossing points apart.', SELECT_LINE]);
  assert.equal(pen.status.textContent, SELECT_LINE);
});

// The Bézier pen as main.ts sets it up (its options, its footer lines and its Cancel, cut out of main.ts), over a
// small scene kept by the real history (src/history.ts): Cancel's rollback brings back what was selected before.
// (`cage`: in the scene and selected to begin with, its Detail kept in each step as the page keeps it; and `putBack`,
// main.ts's putting back of a Detail that cannot be made, beside the pen as on the page, where both hold a mark.)
function curvePen(cage) {
  const { viewport, canvas } = page();
  const status = { textContent: '' }, objects = cage ? [cage] : [], selected = [...objects], made = [];
  const history = createHistory(() => ({ objects: objects.map(mesh => ({ id: mesh.uuid, mesh, cageDetail: mesh.userData.cageDetail })), selected: [...selected] }),
    state => {
      objects.splice(0, objects.length, ...state.objects.map(row => { if (isCage(row.mesh)) setCageDetail(row.mesh, row.cageDetail ?? 'balanced'); return row.mesh; }));
      selected.splice(0, selected.length, ...state.selected);
    },
    state => JSON.stringify([state.objects.map(row => [row.id, row.mesh.userData.curve, row.cageDetail]), state.selected.map(mesh => mesh.uuid)]));
  const scope = {
    createCurveEditor, renderer: { domElement: canvas }, view: { camera, setNavigationEnabled: nothing }, selected, isCurve,
    workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion(), placing: false },
    addCurve: data => {
      const mesh = new THREE.Mesh(); mesh.userData = { kind: 'curve', curve: data }; mesh.updateMatrixWorld();
      objects.push(mesh); made.push(mesh); selected.splice(0, selected.length, mesh); return mesh;
    },
    beginTransform: () => history.begin(), endTransform: () => history.commit(), commitEdit: () => history.commit(), history,
    modifiers: { update: nothing }, tools: { sync: nothing, setSuspended: nothing, interacting: false, tool: 'select' },
    syncPaletteSoon: nothing, syncComponentTools: nothing, gizmoSuspended: () => false, selectionModes: null, sceneBusy: false,
    placementActive: () => false, projectSession: null, syncPalette: nothing, outliner: { sync: nothing },
    document: { querySelector: selector => selector === '#status' ? status : new Element() }, report: message => { status.textContent = message; },
    selection: { select: chosen => selected.splice(0, selected.length, ...chosen ? [chosen].flat() : []) },
    removeObjects: meshes => { for (const mesh of meshes) objects.splice(objects.indexOf(mesh), 1); },
    polygonEditor: null, screenCut: null,
    objects, isCage, cageDetailOf, setCageDetail, cageDetailPutBackSaid, cagesChanged, syncActions: nothing, invalidate: nothing, objectOptions: null,
  };
  // (main-tools.ts's, with main.ts's setters for the pen and its mark and the getters, as main.ts hands them over.)
  const js = passage('  setCurveEditor(createCurveEditor({', '\n  }));\n', TOOLS);
  const putting = passage('  const putCageDetailBack: CageDetailPutBack = (', '\n  };\n');
  const handed = `const setCurveEditor = value => { curveEditor = value; }, getCurvePenMark = () => curvePenMark, setCurvePenMark = value => { curvePenMark = value; },
    getSelected = () => selected, beginEdit = () => history?.begin(), getHistory = () => history, getPolygonEditor = () => polygonEditor,
    getScreenCut = () => screenCut, getSelectionModes = () => selectionModes, getProjectSession = () => projectSession, isSceneBusy = () => sceneBusy;`;
  const [editor, putBack] = new Function(...Object.keys(scope), `let curveEditor = null, curvePenMark = null;\n${handed}\n${putting}\n${js}\nreturn [curveEditor, putCageDetailBack];`)(...Object.values(scope));
  const [down] = viewport.listeners.pointerdown;
  /** A click on the floor: a knot, its handles not pulled (`held`, run while the press is down). */
  const click = (x, z, held = nothing) => {
    down({ button: 0, altKey: false, isPrimary: true, pointerId: 1, target: canvas, ...screen(x, z), preventDefault() {}, stopImmediatePropagation() {} });
    held(); fire('pointerup', { pointerId: 1 });
  };
  return { editor, status, objects, selected, made, history, click, putBack };
}

test('the Bézier pen put away with no curve to edit says it was cancelled, not how to edit one', () => {
  const SELECT = /Select knots or handles/, PEN = /^Bézier · Click to add a knot/;
  const pen = curvePen();
  // Taken out and put away with no knot: as W, E or R puts it away, or another Create, or the Polygon button.
  pen.editor.beginDrawing(); assert.match(pen.status.textContent, PEN);
  pen.editor.finishDrawing();
  assert.deepEqual([pen.editor.drawing, pen.objects.length], [false, 0], 'put away, nothing made');
  assert.doesNotMatch(pen.status.textContent, SELECT, 'no curve to select knots of');
  assert.equal(pen.status.textContent, 'Curve cancelled.', 'as the polygon pen says "Polygon cancelled."');
  // The Bézier button pressed again, and Escape.
  pen.editor.beginDrawing(); pen.editor.beginDrawing();
  assert.deepEqual([pen.editor.drawing, pen.status.textContent], [false, 'Curve cancelled.']);
  pen.editor.beginDrawing(); fire('keydown', { key: 'Escape' });
  assert.deepEqual([pen.editor.drawing, pen.status.textContent], [false, 'Curve cancelled.']);
  // The Inspector's Cancel, with no knot and with a draft: the draft goes, as before, and nothing is said of it.
  pen.editor.beginDrawing(); pen.editor.cancelDrawing();
  assert.equal(pen.status.textContent, 'Curve cancelled.');
  pen.editor.beginDrawing(); pen.click(-1, 0); pen.click(1, 0);
  assert.deepEqual([pen.objects.length, pen.selected.length, pen.made.at(-1).userData.curve.points.length], [1, 1, 2], 'the draft is in the scene, selected');
  pen.editor.cancelDrawing();
  assert.deepEqual([pen.editor.drawing, pen.objects.length, pen.selected.length], [false, 0, 0], 'Cancel takes the draft out, as before');
  assert.doesNotMatch(pen.status.textContent, SELECT);
  assert.equal(pen.status.textContent, 'Curve cancelled.');
  pen.editor.beginDrawing(); pen.click(0, 0); pen.editor.cancelDrawing();
  assert.deepEqual([pen.objects.length, pen.status.textContent], [0, 'Curve cancelled.'], 'one knot: dropped, as before');
  // Should history no longer hold where the pen began, the draft goes as an edit of its own, nothing left selected.
  pen.history.setLimit(0);
  pen.editor.beginDrawing(); pen.click(0, 0); pen.editor.cancelDrawing();
  assert.deepEqual([pen.objects.length, pen.selected.length, pen.status.textContent], [0, 0, 'Curve cancelled.']);
});

// A Cage's Detail that cannot be made goes back a moment after it was chosen (main.ts putCageDetailBack): the step of
// its choice is taken back while it is the last, and otherwise it goes back by an edit of its own. The pen can be out by
// then, and its Cancel went back to where history stood as it came out. With the choice's step gone that was past the
// first knot, which stayed as a curve of one knot; with knots drawn already it was before the edit that put the Detail
// back, so the Cage was at the refused Detail again, though the page had just said that it stays at Balanced (the reader
// of the whole of pull request #14, 24 December; on main too). Now the pen's mark is let go of as a Detail goes back, and
// its Cancel takes the curve away as an edit of its own. Seen failing before the change, wherever the Detail went back.
// Wrong cures, each run and failing here: the mark let go of only where the choice's step was taken back; only where the
// Detail went back by an edit of its own; and the mark taken afresh as the Detail goes back.
test('the Bézier pen\'s Cancel takes its curve away and nothing else, also where a Cage\'s Detail went back while it was out', () => {
  const after = {}, expected = {};
  for (const when of ['before the first knot', 'after the first knot', 'as the second knot is pressed', 'after the last knot', 'never']) {
    const cage = newCageMesh(cageForm('box'), new THREE.MeshMatcapMaterial(), 'white'), pen = curvePen(cage), token = pen.history.mark();
    pen.history.begin(); setCageDetail(cage, 'extra-fine'); pen.history.commit();
    const refused = () => pen.putBack({ mesh: cage, from: 'balanced', to: 'extra-fine', why: 'it would fold over', token });
    pen.editor.beginDrawing();
    if (when === 'before the first knot') refused();
    pen.click(-1, 0);
    if (when === 'after the first knot') refused();
    pen.click(0, 0, when === 'as the second knot is pressed' ? refused : nothing); pen.click(1, 0);
    if (when === 'after the last knot') refused();
    assert.equal(pen.made[0].userData.curve.points.length, 3, `${when}: three knots drawn`);
    pen.editor.cancelDrawing();
    const now = () => [pen.objects.filter(isCurve).length, cageDetailOf(cage).id];
    after[when] = [...now(), pen.status.textContent];
    // (An edit of its own: Undo brings the curve back, and the Detail stays as it went back. With no Detail gone back
    // Cancel leaves nothing to undo but the choice, as before.)
    pen.history.undo(); after[when].push(...now());
    expected[when] = when === 'never' ? [0, 'extra-fine', 'Curve cancelled.', 0, 'balanced'] : [0, 'balanced', 'Curve cancelled.', 1, 'balanced'];
  }
  assert.deepEqual(after, expected);
});

test('the Bézier pen\'s lines where a curve is there to edit are as they were', () => {
  const SELECT_LINE = 'Curve · Select knots or handles · W/E/R transforms selection · Child curves repeat their parent 8 times';
  const pen = curvePen();
  // Finished with Enter, and put away (as W, E or R does): kept, and said as before. A draft of one knot is kept.
  pen.editor.beginDrawing(); pen.click(-1, 0); pen.click(1, 0);
  fire('keydown', { key: 'Enter' });
  assert.deepEqual([pen.editor.drawing, pen.objects.length], [false, 1]); assert.equal(pen.status.textContent, SELECT_LINE);
  pen.editor.beginDrawing(); pen.click(2, 2); pen.editor.finishDrawing();
  assert.deepEqual([pen.objects.length, pen.made.at(-1).userData.curve.points.length], [2, 1], 'the one-knot draft kept, as before');
  assert.equal(pen.status.textContent, SELECT_LINE);
  // With a curve selected from before the pen came out: put away with no knot, Escape, Cancel; that curve's line, as before.
  const earlier = pen.made.at(-1);
  pen.editor.beginDrawing(); pen.editor.finishDrawing();
  assert.equal(pen.status.textContent, SELECT_LINE);
  pen.editor.beginDrawing(); fire('keydown', { key: 'Escape' });
  assert.equal(pen.status.textContent, SELECT_LINE);
  pen.editor.beginDrawing(); pen.editor.cancelDrawing();
  assert.equal(pen.status.textContent, SELECT_LINE);
  // And Cancel with a draft drawn: the draft goes, the curve from before is selected again, and its line is as before.
  pen.editor.beginDrawing(); pen.click(-2, -2); pen.click(0, -2);
  assert.equal(pen.selected[0], pen.made.at(-1), 'the draft selected while it is drawn');
  pen.editor.cancelDrawing();
  assert.deepEqual([pen.objects.length, pen.selected], [2, [earlier]], 'the draft gone, the earlier curve selected again');
  assert.equal(pen.status.textContent, SELECT_LINE);
});

// Drop to Floor as main-arrange.ts does it (its button's passage), with points chosen
// (or the pivot, while Edit Pivot is on).
function dropButton(selected, objects, polygonEditor, curveEditor, { latticeHandles = null, pivotEditor = null } = {}) {
  const status = { textContent: '' }, gizmo = [];
  const scope = {
    floorButton: {}, isInteracting: () => false, objects, withCurrentGeometry: (label, action) => action(), getSelected: () => selected, parentOf, beginEdit: nothing,
    dropToFloor, notDropped, withDescendants, workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, commitEdit: nothing,
    // The move arrows go to the middle of what is chosen as the tools are told to sync.
    tools: { sync: () => gizmo.splice(0, gizmo.length, ...[polygonEditor, curveEditor, latticeHandles, pivotEditor].flatMap(editor => editor?.targets ?? []).map(target => target.position.clone())) },
    syncPalette: nothing, selection: { invalidateSurfaceHover: nothing }, alignWorkplaneGrid: nothing, setGrid: nothing, status, isObjectVisible,
    getPolygonEditor: () => polygonEditor, getCurveEditor: () => curveEditor, getLatticeHandles: () => latticeHandles, getPivotEditor: () => pivotEditor,
  };
  new Function(...Object.keys(scope), passage('  floorButton.onclick = () => {', '\n  };\n', ARRANGE))(...Object.values(scope));
  return { press: () => scope.floorButton.onclick(), status, gizmo };
}
const pointOf = (mesh, [x, z]) => new THREE.Vector3(x, 0, z).applyMatrix4(mesh.updateMatrixWorld() ?? mesh.matrixWorld);
const close = (a, b, message) => assert.ok(a.distanceTo(b) < 1e-9, `${message}: ${a.toArray()} against ${b.toArray()}`);

test('Drop to Floor with a polygon\'s points chosen takes them down with it: the move arrows on them, and a nudge moves only what it nudges', () => {
  const { common } = page();
  // Drawn in the Front view: standing upright, its lowest corner 1 above the floor.
  const polygon = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(square().flatMap(({ position: [x, z] }) => [x, 0, z]), 3)));
  polygon.userData = { kind: 'sdf-polygon', sdf: { contour: square() } };
  polygon.rotation.x = Math.PI / 2; polygon.position.y = 2; polygon.updateMatrixWorld();
  const polygonEditor = createPolygonEditor({ ...common, getSelected: () => polygon, onCreate: () => polygon });
  polygonEditor.update(); polygonEditor.selectPoints(['0:position']);
  const drop = dropButton([polygon], [polygon], polygonEditor, null);
  drop.press();
  assert.equal(drop.status.textContent, 'Dropped 1 object branch onto the workplane');
  assert.ok(Math.abs(polygon.position.y - 1) < 1e-9, `dropped by 1: ${polygon.position.y}`);
  const corner0 = pointOf(polygon, [-1, -1]), arrows = drop.gizmo[0];
  assert.deepEqual(polygonEditor.selection?.keys, ['0:position'], 'still chosen');
  // Nudged 0.1 to the right, as a drag of the move arrows does.
  polygonEditor.beginTransform();
  polygonEditor.targets[0].position.x += .1; polygonEditor.applyTransforms(); polygonEditor.endTransform();
  assert.deepEqual(polygon.userData.sdf.contour[0].position.map(value => Math.round(value * 1e9) / 1e9), [-.9, -1], 'moved 0.1, nothing more');
  assert.deepEqual(polygon.userData.sdf.contour.slice(1), square().slice(1), 'the other corners stay');
  close(arrows, corner0, 'the move arrows sat on the corner, where it now is');
  close(polygonEditor.targets[0].position, pointOf(polygon, [-.9, -1]), 'and stay on it');
});

test('Drop to Floor with a curve\'s knots chosen (a shape under the curve brings it down) takes them down with it', () => {
  const { common } = page();
  const curve = new THREE.Mesh();
  curve.userData = { kind: 'curve', curve: { points: [[-1, 0, 0], [1, 0, 0]].map(at => ({ position: at, in: [at[0] - .3, 0, 0], out: [at[0] + .3, 0, 0] })), closed: false, copies: 8 } };
  curve.position.y = 3; curve.updateMatrixWorld();
  const below = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)); below.userData = { kind: 'stl', parentId: curve.uuid };
  below.position.y = 2; below.updateMatrixWorld();
  const curveEditor = createCurveEditor({ ...common, getSelected: () => curve, onCreate: () => curve, onDiscard: nothing });
  curveEditor.update(); curveEditor.selectPoints(['1:position']);
  const drop = dropButton([curve], [curve, below], null, curveEditor);
  drop.press();
  assert.ok(Math.abs(curve.position.y - 1.5) < 1e-9 && Math.abs(below.position.y - .5) < 1e-9, 'the branch is on the floor');
  const knot = new THREE.Vector3(1, 0, 0).applyMatrix4(curve.updateMatrixWorld() ?? curve.matrixWorld), arrows = drop.gizmo[0];
  curveEditor.beginTransform();
  curveEditor.targets[0].position.x += .1; curveEditor.applyTransforms(); curveEditor.endTransform();
  assert.deepEqual(curve.userData.curve.points[1].position.map(value => Math.round(value * 1e9) / 1e9), [1.1, 0, 0], 'moved 0.1, nothing more');
  close(arrows, knot, 'the move arrows sat on the knot, where it now is');
});

test('Drop to Floor with no points chosen, or nothing to drop, is as before', () => {
  const { common } = page();
  const polygon = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(square().flatMap(({ position: [x, z] }) => [x, 0, z]), 3)));
  polygon.userData = { kind: 'sdf-polygon', sdf: { contour: square() } };
  polygon.position.y = 2; polygon.updateMatrixWorld();
  let chosen = 0;
  const polygonEditor = createPolygonEditor({ ...common, getSelected: () => polygon, onCreate: () => polygon, onSelectionChange: () => chosen++ });
  polygonEditor.update();
  const drop = dropButton([polygon], [polygon], polygonEditor, null);
  drop.press();
  assert.equal(drop.status.textContent, 'Dropped 1 object branch onto the workplane');
  assert.deepEqual([polygon.position.y, polygonEditor.selection, chosen, drop.gizmo], [0, null, 0, []], 'dropped, nothing chosen');
  polygonEditor.selectPoints(['2:position']); chosen = 0;
  drop.press();
  assert.equal(drop.status.textContent, 'Already on the workplane');
  assert.equal(chosen, 0, 'nothing moved: the points are left as they are');
  close(drop.gizmo[0], pointOf(polygon, [1, 1]), 'on the corner');
});

/** Rounded to a nanometre's worth, minus zeros as plain zeros. */
const round = value => Math.round(value * 1e9) / 1e9 + 0;
/** A lattice 3 above the floor with a box under it in the Scene list, the box's base 1.5 above the floor. */
function latticeOverBox() {
  const lattice = new THREE.Mesh();
  lattice.userData = { kind: 'lattice', lattice: { offsets: Array(81).fill(0), targets: null } };
  lattice.position.y = 3; lattice.updateMatrixWorld();
  const below = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)); below.userData = { kind: 'stl', parentId: lattice.uuid };
  below.position.y = 2; below.updateMatrixWorld();
  return { lattice, below };
}
/** A lattice's points as main.ts makes them (its handles), counting each time points are chosen. */
function latticePoints(lattice) {
  const { canvas } = page(), log = { chosen: 0 };
  const handles = createLatticeHandles(canvas, () => camera, () => lattice, nothing, nothing, nothing, nothing, () => true, () => true, () => log.chosen++);
  handles.update();
  return { handles, log };
}
/** The pivot editor as main.ts makes it, for one box 3 above the floor, counting each time its choice is told. */
function pivotOfBox(pivot) {
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)); box.userData = { kind: 'stl', ...pivot ? { pivot } : {} };
  box.position.y = 3; box.updateMatrixWorld();
  const log = { chosen: 0 };
  const editor = createPivotEditor({ getSelected: () => [box], canEdit: () => true, onSelectionChange: () => log.chosen++, onStart: nothing, onEnd: nothing });
  return { box, editor, log };
}

test('Drop to Floor with a lattice\'s points chosen (a shape under the lattice brings it down) takes them down with it', () => {
  const { lattice, below } = latticeOverBox(), { handles } = latticePoints(lattice);
  // A top corner and, half chosen, the middle of the top.
  handles.selectPoints([26, 16], [1, .5]);
  const drop = dropButton([lattice], [lattice, below], null, null, { latticeHandles: handles });
  drop.press();
  assert.equal(drop.status.textContent, 'Dropped 1 object branch onto the workplane');
  assert.ok(Math.abs(lattice.position.y - 1.5) < 1e-9 && Math.abs(below.position.y - .5) < 1e-9, 'the branch is on the floor');
  assert.deepEqual(handles.selection, { id: lattice.uuid, indices: [26, 16], weights: [1, .5] }, 'still chosen, as they were');
  const world = index => latticePoint(lattice, index).applyMatrix4(lattice.updateMatrixWorld() ?? lattice.matrixWorld);
  const corner = world(26), middle = world(16), arrows = [...drop.gizmo];
  // Nudged 0.1 to the right, as a drag of the move arrows does (the half-chosen point by half as much).
  handles.beginTransform();
  handles.targets[0].position.x += .1; handles.targets[1].position.x += .05; handles.applyTransforms(); handles.endTransform();
  const offsets = lattice.userData.lattice.offsets.map(round);
  assert.deepEqual([offsets.slice(78, 81), offsets.slice(48, 51)], [[.1, 0, 0], [.05, 0, 0]], 'moved by the nudge, nothing more');
  assert.ok(offsets.every((value, i) => value === 0 || i === 78 || i === 48), 'the other points stay');
  assert.equal(arrows.length, 2);
  close(arrows[0], corner, 'the move arrows sat on the corner, where it now is');
  close(arrows[1], middle, 'and on the middle of the top');
  close(handles.targets[0].position, world(26), 'and stay on it');
});

test('Drop to Floor while Edit Pivot is on takes the pivot down with its shape: the move arrows on it, and a nudge moves it by the nudge alone', () => {
  // The pivot set at the middle of the box's base, a quarter to the right.
  const { box, editor } = pivotOfBox({ position: [.25, -.5, 0], rotation: [0, 0, 0, 1] });
  editor.restore(box);
  const drop = dropButton([box], [box], null, null, { pivotEditor: editor });
  drop.press();
  assert.equal(drop.status.textContent, 'Dropped 1 object branch onto the workplane');
  assert.ok(Math.abs(box.position.y - .5) < 1e-9, `on the floor: ${box.position.y}`);
  assert.equal(editor.selection, box.uuid, 'its pivot still being edited');
  close(drop.gizmo[0], worldPivotPosition(box), 'the move arrows sat on the pivot, where it now is');
  // Nudged 0.1 to the right, as a drag of the move arrows does.
  editor.beginTransform();
  editor.targets[0].position.x += .1; editor.applyTransforms(); editor.endTransform();
  assert.deepEqual(box.userData.pivot.position.map(round), [.35, -.5, 0], 'moved 0.1, nothing more');
  assert.ok(Math.abs(box.position.y - .5) < 1e-9, 'the box stays where it was dropped');
});

test('Drop to Floor with no lattice points chosen, Edit Pivot off, or nothing to drop, is as before', () => {
  const { lattice, below } = latticeOverBox(), { handles, log } = latticePoints(lattice);
  const drop = dropButton([lattice], [lattice, below], null, null, { latticeHandles: handles });
  drop.press();
  assert.equal(drop.status.textContent, 'Dropped 1 object branch onto the workplane');
  assert.deepEqual([lattice.position.y, handles.selection, log.chosen, drop.gizmo], [1.5, null, 0, []], 'dropped, nothing chosen');
  handles.selectPoints([26]); log.chosen = 0;
  const [chosen] = handles.targets, at = chosen.position.clone();
  drop.press();
  assert.equal(drop.status.textContent, 'Already on the workplane');
  assert.equal(log.chosen, 0, 'nothing moved: the points are left as they are');
  assert.ok(handles.targets.length === 1 && handles.targets[0] === chosen && chosen.position.equals(at), 'the same point, where it was');
  // The pivot: not being edited, the box drops as before; being edited with nothing to drop, it is left as it is.
  const { box, editor, log: told } = pivotOfBox();
  const pivotDrop = dropButton([box], [box], null, null, { pivotEditor: editor });
  pivotDrop.press();
  assert.equal(pivotDrop.status.textContent, 'Dropped 1 object branch onto the workplane');
  assert.deepEqual([box.position.y, editor.editing, told.chosen, pivotDrop.gizmo], [.5, false, 0, []], 'dropped, its pivot not being edited');
  editor.restore(box); told.chosen = 0;
  const [handle] = editor.targets, seat = { position: handle.position.clone(), userData: handle.userData };
  pivotDrop.press();
  assert.equal(pivotDrop.status.textContent, 'Already on the workplane');
  assert.equal(told.chosen, 0);
  assert.ok(handle.userData === seat.userData && handle.position.equals(seat.position), 'the pivot\'s handle left as it is');
  close(pivotDrop.gizmo[0], worldPivotPosition(box), 'on the pivot');
});

// Keys while a box that holds the page is open (Hotkeys, its rows redrawn after a key is set: the focus fell from the
// box to the page, where the keys now land). The browser closes the box on an Escape nothing prevents.
const PAGE = new Element('body');
/** What `make` makes, with the keydown listeners it gave the window, and a key sent to those alone: whether one
 * prevented it. (Earlier tests' editors keep listening; their keys are not this one's.) */
function keysOf(make) {
  const before = (windowListeners.keydown ??= []).length;
  const made = make(), mine = windowListeners.keydown.slice(before);
  const key = (name, target = PAGE) => {
    let prevented = false;
    const event = { key: name, target, preventDefault() { prevented = true; }, stopImmediatePropagation() {} };
    for (const listener of mine) listener(event);
    return prevented;
  };
  return { ...made, key };
}
/** `body` with a box that holds the page open. */
function boxOpen(body) { holding = { open: true }; try { body(); } finally { holding = null; } }

test('Edit Pivot: an Escape while a box that holds the page is open is the box\'s; with none open, Escape finishes pivot editing as before', () => {
  const pivot = keysOf(() => pivotOfBox());
  pivot.editor.restore(pivot.box);
  assert.equal(pivot.editor.editing, true);
  boxOpen(() => {
    assert.equal(pivot.key('Escape'), false, 'nothing keeps the box open');
    assert.equal(pivot.editor.editing, true, 'the pivot is still being edited');
  });
  assert.equal(pivot.key('Escape'), true);
  assert.equal(pivot.editor.editing, false, 'finished, as before');
});

test('the Bézier pen: Escape and Enter while a box that holds the page is open are the box\'s; with none open, Enter finishes the curve as before', () => {
  const pen = keysOf(curvePen);
  pen.editor.beginDrawing(); pen.click(-1, 0); pen.click(1, 0);
  boxOpen(() => {
    for (const typed of ['Escape', 'Enter']) {
      assert.equal(pen.key(typed), false, `${typed}: nothing keeps the box open`);
      assert.equal(pen.editor.drawing, true, `${typed}: the pen is still out`);
    }
  });
  assert.equal(pen.made.at(-1).userData.curve.points.length, 2, 'the two knots drawn');
  assert.equal(pen.key('Enter'), true);
  assert.deepEqual([pen.editor.drawing, pen.objects.length], [false, 1], 'finished and kept, as before');
  // Its knots chosen, Escape lets them go; not while a box is open.
  pen.editor.selectPoints(['0:position']);
  assert.equal(pen.editor.targets.length, 1);
  boxOpen(() => { assert.equal(pen.key('Escape'), false); assert.equal(pen.editor.targets.length, 1, 'still chosen'); });
  assert.equal(pen.key('Escape'), true);
  assert.equal(pen.editor.targets.length, 0, 'let go, as before');
});

test('the polygon pen: Escape and Enter while a box that holds the page is open are the box\'s; with none open, Enter closes the outline as before', () => {
  const pen = keysOf(polygonPen);
  pen.editor.beginDrawing();
  for (const [x, z] of [[-1, -1], [1, -1], [0, 1]]) pen.click(x, z);
  boxOpen(() => {
    for (const typed of ['Escape', 'Enter']) {
      assert.equal(pen.key(typed), false, `${typed}: nothing keeps the box open`);
      assert.deepEqual([pen.editor.drawing, pen.made.length], [true, 0], `${typed}: the pen is still out, nothing made`);
    }
  });
  assert.equal(pen.key('Enter'), true);
  assert.deepEqual([pen.editor.drawing, pen.made.length], [false, 1], 'made, as before');
  // Its corners chosen, Escape lets them go; not while a box is open.
  pen.editor.selectPoints(['0:position']);
  assert.equal(pen.editor.targets.length, 1);
  boxOpen(() => { assert.equal(pen.key('Escape'), false); assert.equal(pen.editor.targets.length, 1, 'still chosen'); });
  assert.equal(pen.key('Escape'), true);
  assert.equal(pen.editor.targets.length, 0, 'let go, as before');
});

test('a lattice\'s chosen points: an Escape while a box that holds the page is open is the box\'s; with none open, Escape lets them go as before', () => {
  const { lattice } = latticeOverBox(), points = keysOf(() => latticePoints(lattice));
  points.handles.selectPoints([26, 16], [1, .5]);
  boxOpen(() => {
    assert.equal(points.key('Escape'), false, 'nothing keeps the box open');
    assert.deepEqual(points.handles.selection, { id: lattice.uuid, indices: [26, 16], weights: [1, .5] }, 'still chosen');
  });
  assert.equal(points.key('Escape'), true);
  assert.equal(points.handles.selection, null, 'let go, as before');
});
