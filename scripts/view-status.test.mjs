import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { installPage } from './page-stand-in.mjs';
import { load } from './load-typescript.mjs';

// What a press on the view cube (a face, a turn arrow), on the lens (Perspective · 35 mm, Isometric) or on
// Reset view says in the footer (src/view.ts, createView), on a stand-in page.
const { createView } = await load('view');
const ORTHOGRAPHIC = 'Orthographic · Drag to orbit · Shift snaps to a view · Right-drag to pan · Scroll to zoom · Right-click or hold X for the menu';
const PERSPECTIVE = 'Drag to orbit · Shift snaps to a view · Right-drag to pan · Scroll to zoom · Right-click or hold X for the menu';
// The tools' own lines (src/screen-cut.ts, HINTS.line; main.ts, the polygon pen's onDrawingChange).
const LINE_CUT = 'Line cut · Drag across the solid · Shift snaps to 45° · Hold Space to move the line · Red side is removed · Reverse the drag to cut the other side · Escape cancels';
const POLYGON_PEN = 'Polygon · Click points · Click the first point or Enter to close · Escape cancels';

function standIn() {
  const page = installPage();
  // (What view.ts asks of an element beyond the stand-in's: a style.)
  const make = page.document.createElement;
  page.document.createElement = tag => Object.assign(make(tag), { style: { setProperty() {} } });
  // The canvas as the view's controls listen on it (three's OrbitControls, tumble.ts).
  const listened = { addEventListener() {}, removeEventListener() {} };
  const canvas = { ...listened, style: {}, clientHeight: 600, getRootNode: () => listened, ownerDocument: listened, setPointerCapture() {} };
  const viewport = page.document.createElement('main');
  const view = createView(viewport, canvas, () => {});
  const elements = [], gather = element => { elements.push(element); for (const child of element.children) gather(child); };
  gather(viewport);
  const face = name => elements.find(element => element.textContent === name);
  const turn = side => elements.find(element => element.getAttribute('aria-label') === `Turn ${side}`);
  return { page, view, status: page.$('#status'), lens: page.$('#lens'), face, turn };
}

test('a press on the view cube, the lens or Reset view while a cut tool is out leaves the tool\'s own line in the footer', () => {
  const { page, view, status, lens, face, turn } = standIn();
  try {
    // The Line cut taken out (screen-cut.ts, begin): its line said, the view's navigation held off.
    status.textContent = LINE_CUT; view.setNavigationEnabled(false);
    face('Front').onclick({ isTrusted: true });
    assert.equal(view.camera.type, 'OrthographicCamera', 'the view is the front one, as asked');
    assert.equal(status.textContent, LINE_CUT, 'not "Drag to orbit": a drag still draws a cut');
    turn('left').onclick(); assert.equal(status.textContent, LINE_CUT);
    lens.onclick(); assert.equal(view.camera.type, 'PerspectiveCamera'); assert.equal(status.textContent, LINE_CUT);
    lens.onclick(); assert.equal(lens.textContent, 'Isometric'); assert.equal(status.textContent, LINE_CUT);
    view.reset(); assert.equal(view.camera.type, 'PerspectiveCamera'); assert.equal(status.textContent, LINE_CUT);
    // The tool put away (the view's navigation given back): the cube says what it always said.
    view.setNavigationEnabled(true);
    face('Front').onclick({ isTrusted: true }); assert.equal(status.textContent, ORTHOGRAPHIC);
  } finally { page.remove(); }
});

test('with a pen, On surface or the workplane out (the view\'s navigation still on), the tool\'s line stays too', () => {
  const { page, view, status, lens, face } = standIn();
  try {
    let out = true; view.setToolOut(() => out);
    status.textContent = POLYGON_PEN;
    face('Top').onclick({ isTrusted: true }); assert.equal(view.camera.type, 'OrthographicCamera');
    assert.equal(status.textContent, POLYGON_PEN, 'not "Drag to orbit": a press still adds a point');
    lens.onclick(); assert.equal(status.textContent, POLYGON_PEN);
    lens.onclick(); view.reset(); assert.equal(status.textContent, POLYGON_PEN);
    // The pen finished: as always.
    out = false; face('Top').onclick({ isTrusted: true }); assert.equal(status.textContent, ORTHOGRAPHIC);
  } finally { page.remove(); }
});

test('with no tool out, each press says in the footer what it always said', () => {
  const { page, view, status, lens, face, turn } = standIn();
  try {
    status.textContent = 'SDF Sphere 1 added';
    view.reset(); assert.equal(status.textContent, 'SDF Sphere 1 added', 'Reset view in perspective says nothing, as before');
    face('Front').onclick({ isTrusted: true }); assert.equal(status.textContent, ORTHOGRAPHIC);
    status.textContent = ''; turn('right').onclick(); assert.equal(status.textContent, ORTHOGRAPHIC);
    lens.onclick(); assert.equal(view.camera.type, 'PerspectiveCamera'); assert.equal(status.textContent, PERSPECTIVE);
    status.textContent = ''; lens.onclick(); assert.equal(lens.textContent, 'Isometric'); assert.equal(status.textContent, ORTHOGRAPHIC);
    status.textContent = ''; view.reset(); assert.equal(status.textContent, PERSPECTIVE);
    // And with the tool-out question asked and answered "none".
    view.setToolOut?.(() => false);
    status.textContent = ''; face('Back').onclick({ isTrusted: true }); assert.equal(status.textContent, ORTHOGRAPHIC);
  } finally { page.remove(); }
});

test('main.ts tells the view a tool is out for each cut tool, both pens, On surface and the workplane, and for nothing else', () => {
  // (`file`: main.ts, or main-tools.ts, cut out of it, docs/main-ts-split.md.)
  const passage = (from, to, file = 'main.ts') => {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${file} holds "${from.trim()}"`);
    return ts.transpileModule(source.slice(start, end + to.length), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  };
  // (main-tools.ts's, given On surface as main.ts hands it over.)
  const js = passage('  function placementActive()', '}\n') + 'const getSurfaceDraw = () => surfaceDraw;\n' + passage('  view.setToolOut(', ');\n', 'main-tools.ts');
  const state = { workplane: { placing: false }, curveEditor: { drawing: false }, polygonEditor: { drawing: false },
    screenCut: { active: false }, surfaceDraw: { active: false, drawing: false } };
  let toolOut = null;
  new Function('view', ...Object.keys(state), js)({ setToolOut: out => { toolOut = out; } }, ...Object.values(state));
  assert.equal(typeof toolOut, 'function');
  assert.equal(toolOut(), false, 'nothing out: the view says how to move it, as before');
  for (const [name, flag] of [['workplane', 'placing'], ['curveEditor', 'drawing'], ['polygonEditor', 'drawing'], ['screenCut', 'active'], ['surfaceDraw', 'active']]) {
    state[name][flag] = true; assert.equal(toolOut(), true, `${name}.${flag}`); state[name][flag] = false;
  }
});
