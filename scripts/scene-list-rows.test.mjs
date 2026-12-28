import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// A Scene list row says what its object is now: its icon, the icon's words and its name. The real list
// (src/outliner.ts) on a stand-in page, made as main.ts makes it, with main.ts's own To SDF command, the Inspector's
// own settings of a shape, and the page's own commit of an edit, busy flag and refresh of the panels, cut out of
// main.ts and run as they are (as scene-list-busy.test.mjs runs main.ts's code). The list was refreshed whenever the selection or the hierarchy
// changed, and by nothing else: a command that changed what one object is and left the selection alone left its row
// as it was. After To SDF the row kept its mesh icon; a shape set to Subtract in the Inspector kept its plain icon; a
// shape given a wall of its own kept "SDF primitive" in its icon's words, through later refreshes too.
const { createOutliner } = await load('outliner');
const { withDescendants, reorderObject } = await load('hierarchy');
const { setObjectsHidden, showObjects } = await load('object-visibility');
const { NO_PINS } = await load('matrix-pins');
const { isSDF, normalizeSDF, SDF_OPERATIONS } = await load('sdf');
const { createHistory } = await load('history');
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
function mainPart(from, to) {
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main.ts still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return ts.transpileModule(mainSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
// The same from one of the pieces cut out of main.ts (docs/main-ts-split.md).
function piecePart(file, from, to) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

/** A stand-in page. `written`: every write to an element since it was last cleared, as [element, what]: an attribute or
 * a property set, a `data-` entry set or taken away, a style set, children put in, taken out or replaced. */
function standIn() {
  const written = [];
  const take = node => { const siblings = node.parentElement?.children; if (siblings) siblings.splice(siblings.indexOf(node), 1); node.parentElement = null; };
  let made = 0;
  function element(tag = 'div') {
    const kept = { disabled: false, hidden: false, title: '', textContent: '', innerHTML: '', className: '', type: '', draggable: true, id: '' };
    const note = what => written.push([node, what]);
    const node = {
      tag, children: [], parentElement: null, attributes: new Map(), classList: { add() {}, remove() {}, toggle() {} },
      get childElementCount() { return node.children.length; },
      setAttribute(name, value) { note(name); node.attributes.set(name, String(value)); }, getAttribute: name => node.attributes.get(name) ?? null,
      removeAttribute(name) { note(name); node.attributes.delete(name); },
      insertBefore(child, before) { note('child put in'); take(child); node.children.splice(before ? node.children.indexOf(before) : node.children.length, 0, child); child.parentElement = node; },
      append(...nodes) { for (const child of nodes) node.insertBefore(child, null); },
      replaceChildren(...nodes) { note('children replaced'); for (const child of node.children) child.parentElement = null; node.children = [...nodes]; for (const child of nodes) child.parentElement = node; },
      remove() { note('taken out'); take(node); },
      querySelector: selector => node.children.find(child => child.tag === selector) ?? null, querySelectorAll: () => [],
      addEventListener() {}, scrollIntoView() {}, focus() {},
    };
    for (const key of Object.keys(kept)) Object.defineProperty(node, key, { get: () => kept[key], set(value) { note(key); kept[key] = value; } });
    node.dataset = new Proxy({}, { set(entries, key, value) { note(`data-${key}`); entries[key] = String(value); return true; }, deleteProperty(entries, key) { note(`data-${key}`); return delete entries[key]; } });
    node.style = new Proxy({ setProperty(name, value) { note(`style ${name}`); this[name] = value; } }, { set(styles, key, value) { note(`style ${key}`); styles[key] = value; return true; } });
    return node;
  }
  const known = new Map();
  const document = {
    body: element('body'),
    createElement(tag) { made++; return element(tag); },
    createTextNode: text => ({ tag: '#text', textContent: text, parentElement: null }),
    // (Every element asked for by its id is there, but the button that brings a hidden list back: the page may have none.)
    querySelector(selector) {
      if (selector === '#show-outliner') return null;
      if (!known.has(selector)) known.set(selector, element());
      return known.get(selector);
    },
    querySelectorAll: () => [],
  };
  return { written, document, get made() { return made; }, clear() { written.length = 0; made = 0; } };
}
const within = (node, className) => { const all = [], walk = from => { for (const child of from.children ?? []) { if (child.className === className) all.push(child); walk(child); } }; walk(node); return all; };
/** What each row of the list on `document` shows of its object, by the object's name: the row's kind, its icon (the
 * glyph drawn, its colour's two marks and its words), its mark as a group that cuts, and what its own words, its
 * eye's and its fold arrow's call it. */
function shown(document) {
  const rows = {};
  for (const node of within(document.querySelector('#object-list'), 'object-node')) {
    const [button, fold, eye, held] = node.children, icon = button.children.find(child => child.className === 'object-kind');
    rows[button.children.find(child => child.tag === '#text').textContent] = { kind: button.dataset.kind, type: icon.dataset.type, operation: icon.dataset.operation ?? '',
      words: icon.title, glyph: icon.innerHTML, cutting: button.dataset.cutting ?? '', label: button.getAttribute('aria-label'), row: node.getAttribute('aria-label'),
      // (But for whether it is the active one, which is the selection's to say.)
      title: button.title.replace(' · Active (parent target)', ''),
      eye: `${eye.getAttribute('aria-label')} | ${eye.title}`, fold: `${fold.getAttribute('aria-label')} | ${fold.title}`, holds: held.getAttribute('aria-label') };
  }
  return rows;
}
/** What a list made afresh of `objects` shows: every row new, as after Undo and Redo, which make the list anew. */
function afresh(objects) {
  const page = standIn(), live = { document: globalThis.document, window: globalThis.window };
  Object.assign(globalThis, { document: page.document, window: { addEventListener() {}, innerWidth: 1200, innerHeight: 800 } });
  try {
    createOutliner(objects, () => {}, () => {}, { focus() {} }, () => {}, () => false, () => {}, { onToggleVisibility() {}, isVisible: mesh => mesh.visible }).sync([]);
    return shown(page.document);
  } finally { Object.assign(globalThis, live); }
}
/** At most a dozen of `list`, and how many more there are: a failed comparison of thousands of rows then says what it
 * found in a few lines (written out in full, the difference took all the memory the tests have). */
const few = list => list.length > 12 ? [...list.slice(0, 12), `and ${list.length - 12} more`] : list;
/** The rows that two lists show otherwise, by name (a few of them). */
const unlike = (a, b) => few(Object.keys({ ...a, ...b }).filter(name => JSON.stringify(a[name]) !== JSON.stringify(b[name])));

/** A scene of `groups` groups, each holding `inside` SDF spheres, `empty` nulls that hold nothing (the first at the
 * scene's root, the rest in the first group) and a mesh named Box at the scene's root, in the Scene list as main.ts
 * makes it; over it main-files.ts's own To SDF command (the #convert-volume button), the Inspector's settings as main.ts
 * takes them (objectOptions' onStart, onChange and onEnd), commitEdit, setSceneBusy and syncPalette. */
function page(groups = 1, inside = 2, empty = 0) {
  const { written, document, clear, ...counts } = standIn();
  const objects = [], item = (name, kind, more = {}) => { const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial()); mesh.name = name; mesh.userData = { kind, parentId: null, ...more }; objects.push(mesh); return mesh; };
  for (let g = 0; g < groups; g++) {
    const group = item(`Null ${g + 1}`, 'null');
    for (let i = 0; i < inside; i++) item(`SDF Sphere ${g * inside + i + 1}`, 'sdf-sphere', { parentId: group.uuid, sdf: { blend: .25, operation: 'union' } });
  }
  for (let n = 0; n < empty; n++) item(`Empty ${n + 1}`, 'null', { parentId: n ? objects[0].uuid : null });
  item('Box', 'stl');
  const tools = { interacting: false, setSuspended() {} }, polygonEditor = { drawing: false, interacting: false, targets: [] };
  const selected = [], reports = [];
  let options = null;
  const history = createHistory(() => objects.map(mesh => [mesh.uuid, mesh.name, mesh.userData.kind, JSON.stringify(mesh.userData.sdf ?? null), mesh.position.x]), () => {}, state => JSON.stringify(state));
  const dependencies = {
    document, objects, selected, tools, polygonEditor, withDescendants, THREE, history, NO_PINS,
    // The list, as main.ts makes it: the real one, with main.ts's own rename and reorder; the rest stand in.
    createOutliner, reorderObject, setObjectsHidden, showObjects, changeParent() {}, changeVisibility() {},
    workplane: { placing: false, cancel() {} }, curveEditor: null, screenCut: null, surfaceDraw: null, pivotEditor: null, latticeHandles: null, cageHandles: null, softSpot: null, cylinderHandles: null,
    selectionModes: null, channels: null, alignmentControls: null, inspector: null, toolContext: null, workspaceUI: null,
    ceramicControls: null, cylinderControls: null, light: null, projectSession: null, sliding: false,
    modifiers: { update() {} }, invalidate() {}, syncActions() {},
    isLocator: mesh => mesh.userData.kind === 'null', isModifier: () => false, isCurve: () => false, isCage: () => false, getLocatorDisplayScale: mesh => mesh.scale,
    scaleMagnitude: () => 1, spawnScale: 1, slider: {}, value: {}, shadingModels: () => [], wireModels: () => [], selectedWire: () => 'off',
    wireframe: { setAttribute() {}, dataset: {} }, WIRE_LABELS: { off: 'off' }, shadingButtons: [], ceramicButton: { setAttribute() {} },
    ceramicOf: () => null, ceramicKey: () => '', drawCeramicPins() {}, matcapsLit: false, MATCAP_STAND_INS: {}, editableCylinder: () => null,
    getCylinderParameters: () => null, latticeDivisions: () => [],
    // To SDF: the conversion itself is the worker's (it gives the new object's settings), here done at once.
    finishDrawing() {}, report: text => reports.push(text), sourceShadedSmooth: () => false, sdfDisplayOn: () => false, volumeTextures: { prepare() {} },
    volumeSourcePositions: () => new Float32Array(), prepareVolumeConversion: async () => ({ settings: { voxelSize: .05, bandVoxels: 3 }, metrics: {} }),
    sdf: { meshing: {} }, sdfWorker: {}, meshWorker: {}, sourceGeometry: mesh => mesh.geometry, dataFromGeometry: () => ({}), geometryFromMeshData: () => new THREE.BufferGeometry(),
    markRepairedGeometry() {}, repairSummary: () => '', setWireDisplay() {}, setupSDFGuide() {}, renderer: { domElement: { focus() {} } }, sourceSmoothPieces: () => 1,
    // The Inspector: its panel is options.ts's; what it is given by main.ts is kept, to be called as the panel calls it.
    createOptions: given => { options = given; return { sync() {}, sliding: false }; }, isSDF, normalizeSDF, SDF_OPERATIONS,
    updateSDFGuide() {}, colorSDFGuide() {}, colorLocator() {}, updateModifierDisplay() {}, cutSDF() {}, makePanelsReady: () => false,
  };
  const js = [mainPart('  function gizmoSuspended()', '  function editableCylinder()'), mainPart('  function syncPaletteSoon() {', '  type SceneState ='),
    // (The commit of an edit, with what is declared beside it.)
    mainPart('  let matrixPins: MatrixPins = NO_PINS', '  let geometryCommand'), mainPart('  function setSceneBusy(', '  function beginTransform('),
    // (The list made, and what main.ts sets as it is made.)
    mainPart('  const outliner = createOutliner(', '  function changeParent('),
    // (main-files.ts's To SDF, given the selection and the edit's start as main.ts hands them over.)
    'const getSelected = () => selected, beginEdit = () => history?.begin();',
    piecePart('main-files.ts', '  document.querySelector<HTMLButtonElement>(\'#convert-volume\')!.onclick = async () => {', '  // What Export STL writes for the selection'),
    // (main-tools.ts's Options, with main.ts's setter for the panel and the getters, as main.ts hands them over.)
    `const setObjectOptions = value => { objectOptions = value; }, getLatticeHandles = () => latticeHandles, getPickingInstance = () => pickingInstance,
      setPickingInstance = value => { pickingInstance = value; }, getProjectSession = () => projectSession;`,
    piecePart('main-tools.ts', '  setObjectOptions(createOptions({', '  setPivotEditor(createPivotEditor(')].join('\n');
  Object.assign(globalThis, { document, window: { addEventListener() {}, innerWidth: 1200, innerHeight: 800 } });
  // (The selection stands in for selection.ts's, whose select() tells main.ts at once; main.ts's callback then
  // refreshes the panels and the list, as here.)
  const main = new Function(...Object.keys(dependencies), `let sceneBusy = false, busyRevision = 0, paletteDue = false, syncingPalette = false, uniformScale = 1,
      activeShading = 'clay', activeCeramic = null, lightShowing = '', objectOptions = null;
    const work = { volumeConversionKey: null, ioVersion: 0, conversionRepairing: false };
    const selection = { select(meshes) { selected.splice(0, selected.length, ...meshes); syncPalette(); outliner.sync(selected, true); }, invalidateSurfaceHover() {} };
    ${js}
    return { setSceneBusy, syncPalette, commitEdit, isInteracting, placementActive, outliner, selection };`)(...Object.values(dependencies));
  const list = main.outliner, named = name => objects.find(mesh => mesh.name === name);
  /** The selection set, as a press on rows sets it. */
  const select = (...names) => main.selection.select(names.map(named));
  /** One edit in the Inspector, as options.ts makes it: begun, each selected object changed, ended. */
  const inspect = patch => { options.onStart(); for (const object of [...selected]) options.onChange(object, patch); options.onEnd(); };
  list.sync([]); clear();
  const root = document.querySelector('#object-list'), inList = node => { for (let at = node; at; at = at.parentElement) if (at === root) return true; return false; };
  return {
    ...main, clear, counts, objects, document, reports, history, named, select,
    /** What was written in the list since the count was cleared: each write to the list or to an element in it. */
    get written() { return written.filter(([node]) => inList(node)).map(([, what]) => what); },
    /** To SDF pressed (Selection menu), to its end. */
    toSDF: () => document.querySelector('#convert-volume').onclick(),
    /** Add, Subtract or Intersect pressed in the Inspector's Combine. */
    combine: operation => inspect({ operation: SDF_OPERATIONS.indexOf(operation) }),
    /** A wall of its own typed in the Inspector (0: solid again). */
    wall: wall => inspect({ wall }),
    /** An edit that changes nothing a row shows: the selected objects moved. */
    move() { history.begin(); for (const object of selected) object.position.x += 1; main.commitEdit(); },
    /** The list refreshed, as a press on a row refreshes it. */
    refresh: () => list.sync(selected),
    get rows() { return shown(document); },
    /** The names of the rows written since the count was cleared (an element of no row: 'the list'). */
    get rowsWritten() {
      const names = new Set();
      for (const [node] of written) if (inList(node)) {
        let at = node; while (at && at.className !== 'object-node') at = at.parentElement;
        names.add(at ? at.children[0].children.find(child => child.tag === '#text')?.textContent ?? '?' : 'the list');
      }
      return [...names].sort();
    },
    get greyed() { return [...within(document.querySelector('#object-list'), 'object-visibility'), ...within(document.querySelector('#object-list'), 'object-collapse')].filter(button => button.disabled).length; },
  };
}

test('after To SDF the object\'s row shows an SDF object at once, with no row pressed', async () => {
  const view = page();
  view.select('Box');
  assert.deepEqual([view.rows.Box.kind, view.rows.Box.words], ['mesh', 'Mesh (imported or baked)']);
  await view.toSDF();
  assert.match(view.reports.at(-1), /^Volume · Converted/);
  assert.equal(view.named('Box').userData.kind, 'sdf-volume');
  assert.deepEqual([view.rows.Box.kind, view.rows.Box.type, view.rows.Box.words], ['volume', 'volume', 'SDF object (To SDF)'], 'the row says what the object is now');
  assert.deepEqual(view.rows, afresh(view.objects), 'every row shows what a list made afresh shows');
  assert.equal(view.greyed, 0, 'and no eye or fold arrow is left greyed by it');
  // An edit begun and ended with nothing changed, and a refresh of the list: the row stays as it is.
  view.move(); view.refresh();
  assert.deepEqual(view.rows, afresh(view.objects));
});

test('a shape set to Subtract, Intersect or Add in the Inspector shows it on its row at once', async () => {
  const view = page();
  view.select('SDF Sphere 1');
  assert.deepEqual([view.rows['SDF Sphere 1'].operation, view.rows['SDF Sphere 1'].words], ['', 'SDF primitive']);
  for (const [operation, words] of [['subtract', 'SDF primitive · subtracts'], ['intersect', 'SDF primitive · intersects'], ['union', 'SDF primitive']]) {
    view.combine(operation);
    assert.equal(view.named('SDF Sphere 1').userData.sdf.operation, operation);
    assert.deepEqual([view.rows['SDF Sphere 1'].operation, view.rows['SDF Sphere 1'].words], [operation === 'union' ? '' : operation, words], `set to ${operation}`);
    assert.deepEqual(view.rows, afresh(view.objects), `set to ${operation}: every row shows what a list made afresh shows`);
  }
  // A converted mesh the same, and several shapes selected and set together: each row.
  view.select('Box'); await view.toSDF();
  view.combine('subtract');
  assert.deepEqual([view.rows.Box.operation, view.rows.Box.words], ['subtract', 'SDF object (To SDF) · subtracts']);
  view.select('SDF Sphere 1', 'SDF Sphere 2', 'Box'); view.combine('intersect');
  for (const name of ['SDF Sphere 1', 'SDF Sphere 2', 'Box']) assert.equal(view.rows[name].operation, 'intersect', name);
  assert.deepEqual(view.rows, afresh(view.objects));
});

test('a shape given a wall of its own, or made solid again, says so in its icon\'s words at once, and after a refresh of the list too', () => {
  const view = page();
  view.select('SDF Sphere 2');
  view.wall(.1);
  assert.equal(view.named('SDF Sphere 2').userData.sdf.wall, .1);
  assert.equal(view.rows['SDF Sphere 2'].words, 'SDF primitive · hollow, its own wall');
  assert.deepEqual(view.rows, afresh(view.objects));
  view.wall(0);
  assert.equal(view.rows['SDF Sphere 2'].words, 'SDF primitive', 'solid again');
  // Changed where nothing commits an edit (a file opened into the same objects would be such a case): the list's own
  // refresh makes the words right as well. They used to stay through every refresh, the icon itself being the same.
  view.named('SDF Sphere 2').userData.sdf = { blend: .25, operation: 'union', wall: .2 };
  view.refresh();
  assert.equal(view.rows['SDF Sphere 2'].words, 'SDF primitive · hollow, its own wall', 'a refresh of the list writes the words that changed under one icon');
  assert.deepEqual(view.rows, afresh(view.objects));
});

test('a group set to Shell, Subtract or back to Add in the Inspector shows it on its row, as before', () => {
  const view = page();
  view.select('Null 1');
  assert.deepEqual([view.rows['Null 1'].words, view.rows['Null 1'].cutting], ['Group', '']);
  view.combine('subtract');
  assert.deepEqual([view.rows['Null 1'].operation, view.rows['Null 1'].cutting, view.rows['Null 1'].words], ['subtract', 'subtract', 'Cutting group · its SDFs subtract as one']);
  assert.deepEqual(view.rows, afresh(view.objects));
  view.combine('union');
  assert.deepEqual([view.rows['Null 1'].words, view.rows['Null 1'].cutting], ['Group', '']);
  assert.deepEqual(view.rows, afresh(view.objects));
});

test('a name an edit changes with the selection and the hierarchy left alone is written on its row as the edit is committed: the row, its eye and its fold arrow', () => {
  const view = page();
  view.select('SDF Sphere 2'); view.clear();
  // (No command of the page's does this today: Rename refreshes the list itself. An edit that named an object and
  // only committed would have left its row, its eye and its fold arrow calling it by its old name.)
  view.history.begin(); view.named('Null 1').name = 'Lid'; view.named('SDF Sphere 2').name = 'Knob'; view.commitEdit();
  assert.deepEqual(Object.keys(view.rows).sort(), ['Box', 'Knob', 'Lid', 'SDF Sphere 1']);
  assert.deepEqual([view.rows.Lid.fold, view.rows.Knob.eye], ['Collapse Lid | Collapse Lid', 'Hide Knob | Hide Knob in viewport']);
  assert.deepEqual(view.rows, afresh(view.objects), 'each row says what a list made afresh says, name for name');
  assert.deepEqual(view.rowsWritten, ['Knob', 'Lid'], 'and no other row is written');
});

test('a null that holds nothing and a group that holds shapes keep their own icons as edits are committed', () => {
  const view = page(2, 2, 2);
  assert.deepEqual(['Null 1', 'Null 2', 'Empty 1', 'Empty 2'].map(name => view.rows[name].words), ['Group', 'Group', 'Null', 'Null']);
  view.select('SDF Sphere 1'); view.clear();
  view.move(); view.combine('subtract');
  assert.deepEqual(view.rowsWritten, ['SDF Sphere 1'], 'the shape set to Subtract is written, and no group or null');
  assert.deepEqual(view.rows, afresh(view.objects));
});

test('thousands of rows: an edit that changes nothing a row shows writes nothing in the list, and one that changes an object\'s kind writes that object\'s row alone', async () => {
  const view = page(20, 99, 2);
  assert.equal(view.objects.length, 2003);
  view.select('Box'); view.clear();
  // Edits that change no row: the selection moved, five times; the scene busy and free again.
  for (let i = 0; i < 5; i++) view.move();
  view.setSceneBusy(true); view.setSceneBusy(false); view.syncPalette();
  assert.deepEqual(few(view.written), [], 'no element of the list is written');
  assert.equal(view.counts.made, 0);
  // To SDF: the row of the object converted, and no other. Nothing is taken out of the list or put into it but the
  // row's own new icon, and no eye or fold arrow is touched.
  await view.toSDF();
  assert.equal(view.rows.Box.kind, 'volume');
  assert.deepEqual(few(view.rowsWritten), ['Box'], 'only the converted object\'s row is written');
  const whats = view.written;
  assert.ok(whats.length <= 40, `one row's worth of writes, not the list's (${whats.length})`);
  assert.ok(!whats.includes('disabled') && !whats.includes('taken out') && !whats.includes('child put in'), `written: ${whats.join(', ')}`);
  // A shape set to Subtract: its row alone.
  view.select('SDF Sphere 1000'); view.clear();
  view.combine('subtract');
  assert.equal(view.rows['SDF Sphere 1000'].operation, 'subtract');
  assert.deepEqual(few(view.rowsWritten), ['SDF Sphere 1000']);
  // Set to Subtract again (nothing changes), and moved: nothing more.
  view.clear(); view.combine('subtract'); view.move();
  assert.deepEqual(few(view.written), [], 'a row that is right is not written again');
  assert.deepEqual(unlike(view.rows, afresh(view.objects)), [], 'every row shows what a list made afresh shows');
});
