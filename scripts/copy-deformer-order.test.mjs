import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { objectNumbers } from './object-numbers.mjs';

// A copy is bent as its original is. Lattices and Fields bend an object in the order they stand in the Scene list
// (src/sdf-deformation.ts scopedModifiers; src/modifiers.ts for a mesh), and the copies of one placing are listed level
// by level (src/main.ts clipboardEntries walks the selection's branches so), not as their originals stand. A ball in a
// group inside a group, a Field in each, the inner group's Field standing first in the list: its pasted copy was bent
// by the outer Field first, and its surface was not its original's. Now the copies of lattices and Fields that bend
// one thing stand in their originals' order (src/object-copies.ts relinkCopies gives the order, src/main.ts
// placeCopies puts them so), with every row where the Scene list showed it. Paste, the Shift+drag duplicate, a Slice
// and Emboss, the actual ones, run without WebGL as copy-order.test.mjs, screen-slice.test.mjs and relief.test.mjs run
// them, with what they call (registerObject, clipboardEntries, placeCopies) cut out of main.ts with them.
const { isSDF, sdfSeed, sdfJobObjects, normalizeSDF, DEFAULT_SDF } = await load('sdf');
const { isGridShape, isCage } = await load('grid-shape');
const { cageBounds } = await load('cage-volumes');
const { sdfAssemblies } = await load('sdf-scope');
const { isObjectHidden, applyObjectVisibility, cageFormless, cageUnmade, formsComingSaid, formsComingWhen } = await load('object-visibility');
const { withDescendants, parentOf, reparent } = await load('hierarchy');
const { sourceGeometry, createModifiers } = await load('modifiers');
const { primitiveBounds } = await load('sdf-primitives');
const { isModifier } = await load('modifier-objects');
const { createWholeFields } = await load('whole-fields');
const { isLocator, createLocatorGeometry } = await load('locator');
const { relinkCopies, leaveIsolationBehind } = await load('object-copies');
const { cutBoxReaches, cutSolidReaches, screenCutBox } = await load('screen-cut');
const { configureAffineBounds } = await load('affine-bounds');
const { deformers, bendTargets, deformationDescriptor, isShaped, staysAsDrawn, keepingBends, names } = await load('sdf-deformation');
const { bentBox } = await load('sdf-warp');
const { inUpdatePass } = await load('update-pass');
const { volumeFieldAt } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { contourPolygons } = await load('contour');
const { DEFAULT_RELIEF } = await load('relief');
const { createHistory } = await load('history');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const sliceModule = await load('sdf-slice');
const wasmBytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = (await WebAssembly.instantiate(wasmBytes)).instance.exports, nano = createVolumeKernel(await instantiateVolumeKernel(wasmBytes));

const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (`file`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
const between = (from, to, file = 'main.ts') => {
  const source = file === 'main.ts' ? mainSource : readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} holds "${from.trim()}"`);
  return source.slice(start, end);
};
const transpiled = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const registerJS = transpiled(between('  function registerObject(', '  // A new object out of view says so'));
// (main.ts's clipboardEntries and placeCopies, main-arrange.ts's Copy, Paste and Shift+drag duplicate.)
const entriesJS = transpiled(between('  function clipboardEntries(', '  // Registers copies of clipboard-style entries')
  + between('  function copySelection() {', '  function pasteSelection() {', 'main-arrange.ts'));
const placeJS = transpiled(between('  function placeCopies(', '  function removeObjects('));
const pasteJS = transpiled(between('  function pasteSelection() {', '  // Alt+Shift+drag: an instance of each selected root', 'main-arrange.ts'));
// The copying as it stood (the live site, 8f6a581): the entries listed level by level and the copies left in that order.
const beforeJS = `
  function clipboardEntries(sources) {
    return withDescendants(sources, objects).map(mesh => {
      const copy = mesh.clone(false);
      copy.material = mesh.material.clone();
      copy.geometry = sourceGeometry(mesh);
      copy.userData.sourceId = mesh.uuid;
      copy.userData.clipboardSelected = sources.includes(mesh);
      return copy;
    });
  }
  function copySelection() {
    for (const mesh of clipboard) mesh.material.dispose();
    clipboard = clipboardEntries(selected);
  }
  function placeCopies(entries, inPlace = false) {
    const cloned = mesh => { const copy = mesh.clone(false); copy.material = mesh.material.clone(); return copy; };
    const placed = copy => { registerObject(copy, false, undefined, false); return copy; };
    const cuts = entry => entry.userData.kind === 'null' && (entry.userData.sdf?.operation === 'subtract' || entry.userData.sdf?.operation === 'intersect');
    const told = kind => entries.flatMap((entry, i) => kind(entry) && typeof entry.userData.sourceId === 'string' ? [i] : []);
    const dealt = entries.length > 1 ? [told(isSDF), told(cuts)].filter(set => set.length > 1) : [];
    let copies;
    if (dealt.length) {
      copies = entries.map(cloned);
      const collator = new Intl.Collator();
      for (const set of dealt) {
        const fresh = set.map(i => copies[i].uuid).sort(collator.compare);
        [...set].sort((a, b) => collator.compare(entries[a].userData.sourceId, entries[b].userData.sourceId)).forEach((i, rank) => { copies[i].uuid = fresh[rank]; });
      }
      copies.forEach(placed);
    } else copies = entries.map(mesh => placed(cloned(mesh)));
    relinkCopies(copies, inPlace ? objects : undefined);
    leaveIsolationBehind(copies, objects);
    modifiers.update();
    selection.select(copies.filter(mesh => mesh.userData.clipboardSelected));
    updateObjectCount();
    return copies;
  }`;

/** What registering and placing a copy call, over a scene of `objects`. */
const placing = (objects, history = null) => ({ objects, isSDF, isGridShape, isCage, cageBounds, withDescendants, sourceGeometry, relinkCopies, leaveIsolationBehind, applyObjectVisibility, configureAffineBounds,
  objectNumbers: objectNumbers(), setupLocator() {}, setupModifier() {}, setupSDFGuide() {}, scene: { add() {} },
  frameDisplayed() {}, framedAll() {}, renderer: { domElement: {} }, updateObjectCount() {}, modifiers: { update() {} }, history, commitEdit: () => history?.commit() });
/** The page around Copy, Paste and the Shift+drag duplicate, over a scene of `objects`. `before`: copying as it stood.
 * `history`: the page's, if it keeps one. */
function page(objects, { before = false, history = null } = {}) {
  const dependencies = { ...placing(objects, history), ceramicOf: () => null, ceramics: { texture: () => null }, componentTargets: () => [], instancesForDrag: () => null };
  return new Function(...Object.keys(dependencies), `
    let selected = [], clipboard = [];
    // (As main.ts hands them to main-arrange.ts.)
    const getSelected = () => selected, beginEdit = () => history?.begin();
    const selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; }, release() {} };
    ${registerJS}
    ${before ? beforeJS : entriesJS + placeJS}
    ${pasteJS}
    return { select: chosen => selection.select(chosen), selected: () => selected, copy: copySelection, paste: pasteSelection,
      duplicate: () => duplicateForDrag(false), clipboardEntries, placeCopies };`)(...Object.values(dependencies));
}
/** `run` with the ids three.js deals (generateUUID, which draws them from Math.random) following from `n`: the same each time. */
function seeded(n, run) {
  const random = Math.random;
  Math.random = generator(n);
  try { return run(); } finally { Math.random = random; }
}
function generator(n) {
  let s = n;
  return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function shape(kind, name, sdf, { position = [0, 0, 0], parent = null } = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind, shading: 'white', parentId: parent?.uuid ?? null, sdf: { blend: .25, operation: 'union', ...sdf } };
  mesh.position.set(...position); mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
function helper(kind, name, parent = null, data = {}, position = [0, 0, 0]) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind, shading: 'white', parentId: parent?.uuid ?? null, ...data }; mesh.name = name; mesh.position.set(...position); mesh.updateMatrixWorld(); return mesh;
}
/** A Field at `at` under `parent`, bending what it holds (`named`: these of its parent and its siblings instead). */
const field = (name, parent, at, data, named = null) => helper('field', name, parent,
  { fieldTargets: named && named.map(mesh => mesh.uuid), field: { radius: 1.2, strength: 1, translation: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...data } }, at);
/** A lattice about the origin under `parent`, its cage's first corner pulled by `pull`. */
const lattice = (name, parent, pull, named = null) => {
  const offsets = Array(81).fill(0); offsets.splice(0, 3, ...pull);
  const mesh = helper('lattice', name, parent, { lattice: { offsets, targets: named && named.map(target => target.uuid) } }); mesh.scale.setScalar(2.2); mesh.updateMatrixWorld(); return mesh;
};
/** The copy of `original` among `copies`. */
const copyOf = (copies, original) => copies.find(copy => copy.userData.sourceId === original.uuid);
/** Points filling the box from `min` to `max`, `n` to a side. */
function samples(min, max, n) {
  const points = new Float32Array(n * n * n * 3);
  let at = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++)
    for (const [axis, step] of [i, j, k].entries()) points[at++] = min[axis] + (step + .5) / n * (max[axis] - min[axis]);
  return points;
}
/** The field of the shapes among `models` (in a scene of `objects`) at `points`, as the worker works out a bent form's
 * (src/volume.ts volumeFieldAt; the page's own field takes no bent shape). */
const fieldOf = (models, objects, points) => volumeFieldAt(wasm, nano, { objects: sdfJobObjects(models.filter(object => isSDF(object) && !isObjectHidden(object, objects)), objects),
  settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export' }, points, 0);
/** How two fields differ, sample for sample: how many differ, the most any does, and how deep the deepest sample lies
 * that is inside one form and outside the other. */
function strays(a, b) {
  let differing = 0, most = 0, deepest = 0;
  for (let i = 0; i < a.length; i++) {
    const apart = Math.abs(a[i] - b[i]);
    if (!(apart <= 0)) differing++;
    if (apart > most) most = apart;
    if (a[i] < 0 !== b[i] < 0) deepest = Math.max(deepest, Math.min(Math.abs(a[i]), Math.abs(b[i])));
  }
  return { differing, most, deepest };
}
const said = ({ differing, most, deepest }, of) => `${differing} of ${of} samples differ, by up to ${most.toFixed(3)}; the surface moves up to ${deepest.toFixed(3)} deep`;
/** The lattices and Fields that bend `mesh`, in the order they act, each by its original's name (a copy's: its original's). */
const bentBy = (mesh, objects) => deformers(mesh, objects).map(bender => (objects.find(object => object.uuid === bender.userData.sourceId) ?? bender).name).join(' then ');

// One ball in a group inside a group, a Field in each. `first`: which Field stands first in the Scene list.
function nested(first) {
  const set = helper('null', 'Set'), sub = helper('null', 'Sub', set);
  const ball = shape('sdf-sphere', 'Ball', { radius: .7, blend: .1 }, { parent: sub });
  const inner = field('Inner field', sub, [.5, .5, 0], { translation: [0, .5, 0] }), outer = field('Outer field', set, [-.4, .3, 0], { translation: [.6, 0, 0] });
  return { set, sub, ball, inner, outer, objects: first === 'inner' ? [set, inner, sub, outer, ball] : [set, outer, sub, inner, ball] };
}
const aroundBall = samples([-2, -2, -1.5], [2, 2, 1.5], 24);

for (const [how, copied] of [['pasted', tools => { tools.copy(); tools.paste(); }], ['duplicated in place (Shift+drag)', tools => { tools.duplicate(); }]]) {
  test(`a ball in a group inside a group, a Field in each, ${how}: the copy is bent in the order its original is, and is the form, sample for sample`, () => {
    const faults = [];
    for (const first of ['inner', 'outer']) seeded(5, () => {
      const { set, ball, objects } = nested(first), originals = [...objects], tools = page(objects);
      tools.select([set]); copied(tools);
      const copies = objects.slice(originals.length), twin = copyOf(copies, ball);
      assert.equal(copies.length, originals.length, 'each object has its copy');
      // The copy stands where its original stands (a paste, and a duplicate before it is dragged away): each on its own.
      const stray = strays(fieldOf(originals, objects, aroundBall), fieldOf(copies, objects, aroundBall));
      if (bentBy(twin, objects) !== bentBy(ball, objects) || stray.differing) faults.push(`the ${first} Field first in the list: the ball is bent by ${bentBy(ball, objects)}, its copy by ${bentBy(twin, objects)}; ${said(stray, aroundBall.length / 3)}`);
    });
    assert.deepEqual(faults, [], 'the copy is bent by the copies of what bends its original, in the same order');
  });
}

// A Slice copies what it cuts whole, cutter and all: its other side is such a copy. The cut tools' own code, as
// screen-slice.test.mjs runs it.
const sliceJS = transpiled([between('  function cuttingSDFs() {', '  // Escape ends a waiting Pick'), between('  function clipboardEntries(', '  // Registers copies of clipboard-style entries'),
  between('  function placeCopies(', '  function removeObjects('), between('  function worldBounds(', '  // Make Panels and Make blocks (main-make.ts).'),
  // (main.ts's own, as it hands them to main-tools.ts.)
  `const getSelected = () => selected, beginEdit = () => history?.begin(), getActiveShading = () => activeShading, getProjectSession = () => projectSession,
    getScreenCut = () => screenCut, setScreenCut = value => { screenCut = value; }, getSelectionModes = () => selectionModes, getSurfaceDraw = () => surfaceDraw,
    isSceneBusy = () => sceneBusy;`,
  between('  const cutButtons: Record<CutShape', '  // Ctrl+Shift held a moment', 'main-tools.ts'),
].join('\n'));
/** The page around the cut tools, Slice on, over a scene of `objects`: `cut(start, end)` draws a line between two points of the world (front view). */
function slicePage(objects) {
  const reports = [], buttons = new Map();
  const button = selector => { if (!buttons.has(selector)) buttons.set(selector, { selector, disabled: true, setAttribute() {} }); return buttons.get(selector); };
  let options = null;
  const tool = { active: false, momentary: false, drawing: false, shape: 'line', begin() {}, cancel() {}, relabel() {} };
  const camera = new THREE.OrthographicCamera(-4, 4, 3, -3, .1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const viewport = { width: 800, height: 600 }, pixel = (x, y) => new THREE.Vector2((x + 4) / 8 * viewport.width, (3 - y) / 6 * viewport.height);
  const dependencies = { ...placing(objects), THREE, wasm, wholeFields: createWholeFields(objects), ...sliceModule, sdfSeed, normalizeSDF, sdfAssemblies, isObjectHidden, cageFormless, cageUnmade, formsComingSaid, formsComingWhen, parentOf, reparent, primitiveBounds, isModifier, isLocator, cutBoxReaches, cutSolidReaches, bendTargets, deformationDescriptor, deformers, isShaped, staysAsDrawn, bentBox, inUpdatePass, keepingBends, names, keysFor: id => id === 'undo' ? ['Ctrl+Z'] : [],
    report: message => reports.push(message), shadingMaterial: () => new THREE.MeshMatcapMaterial(), activeShading: 'white', geometries: { null: createLocatorGeometry() }, spawnScale: 1, NULL_SIZE: 25,
    document: { querySelector: button }, createScreenCut: given => { options = given; return tool; },
    view: { camera, setNavigationEnabled() {} }, sceneBusy: false, hasActiveGesture: () => false, placementActive: () => false, isInteracting: () => false,
    tools: { interacting: false, tool: 'select', setSuspended() {} }, gizmoSuspended: () => false, selectionModes: null, projectSession: null,
    syncPalette() {}, outliner: { sync() {} }, invalidate() {}, workplane: { cancel() {} }, finishDrawing() {}, surfaceDraw: null };
  new Function(...Object.keys(dependencies), `
    let selected = [], screenCut = null;
    const selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; }, release() {} };
    ${registerJS}
    ${sliceJS}`)(...Object.values(dependencies));
  button('#screen-cut-slice').onclick();
  return { reports, cut(start, end) { const box = screenCutBox(camera, pixel(...start), pixel(...end), viewport, options.getBounds()); assert.ok(box, 'the line makes a cut'); options.onCommit({ shape: 'line', ...box }); } };
}

test('a Slice through two balls of a group, the group bent by a Field and one ball by a Field of its own made first: the other side is bent as the first, and the two are the same form but for their cutters', () => {
  seeded(9, () => {
    const set = helper('null', 'Set');
    const left = shape('sdf-sphere', 'Left ball', { radius: .7, blend: .1 }, { parent: set, position: [-.8, 0, 0] }), right = shape('sdf-sphere', 'Right ball', { radius: .7, blend: .1 }, { parent: set, position: [.8, 0, 0] });
    const own = field('Left ball\'s own field', left, [-.8, .5, 0], { translation: [0, .5, 0] }), whole = field('Set field', set, [.2, .3, 0], { translation: [.6, 0, 0] });
    // (The ball's own Field was made before the group's: it stands first, and bends first.)
    const objects = [set, left, right, own, whole], originals = [...objects], { cut, reports } = slicePage(objects);
    assert.equal(bentBy(left, objects), 'Left ball\'s own field then Set field');
    // Level through both balls: the cutter goes into their group, and the group is copied whole.
    cut([-3, 0], [3, 0]);
    assert.match(reports.at(-1), /^Slice · Set is two pieces now/, reports.at(-1));
    const piece = objects.find(object => object.name === 'Set · other side'), cutter = objects.find(object => object.name === 'Line cut 1'), twin = objects.find(object => object.name === 'Line cut 1 · keeps');
    assert.ok(piece && cutter && twin, 'the other side and its cutter are made');
    const copies = objects.filter(object => !originals.includes(object) && object !== cutter);
    const faults = [left, right].filter(ball => bentBy(copyOf(copies, ball), objects) !== bentBy(ball, objects))
      .map(ball => `${ball.name} is bent by ${bentBy(ball, objects)}, its other side by ${bentBy(copyOf(copies, ball), objects)}`);
    // The two sides without their cutters: one form, sample for sample.
    const stray = strays(fieldOf(originals, objects, aroundBall), fieldOf(copies.filter(copy => copy !== twin), objects, aroundBall));
    if (stray.differing) faults.push(`the two sides without their cutters: ${said(stray, aroundBall.length / 3)}`);
    assert.deepEqual(faults, [], 'the other side is bent as the first, and is the form the first is');
    assert.equal(bentBy(twin, objects), bentBy(cutter, objects), 'and its cutter is bent as the first side\'s is');
  });
});

// Emboss (squashed) copies the design and squashes the copy onto a block: main-create.ts's own, as relief.test.mjs runs it,
// here with the page's own copying. (The squash itself is left out: the copy stays where its original stands.)
const squashJS = transpiled(between('  function squashEmboss(', '  const reliefDialog =', 'main-create.ts'));
test('Emboss\'s copy of a design of groups in groups is bent in the order the design is', () => {
  seeded(11, () => {
    const { set, ball, objects } = nested('inner'), originals = [...objects], blocks = [], reports = [];
    // (The ball as it is shown: Emboss reads the design's outline from its surface.)
    ball.geometry = new THREE.SphereGeometry(.7, 16, 12);
    const dependencies = { ...placing(objects), THREE, isInstance: () => false, workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, report: text => reports.push(text),
      withCurrentGeometry: (label, action) => action(), contourPolygons, normalizeSDF, reparent, applyTransform() {}, captureTransform() {},
      addPolygon(contour, frame) {
        const block = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
        block.userData = { kind: 'sdf-polygon', shading: 'white', parentId: null, sdf: { ...DEFAULT_SDF, contour } }; block.name = 'Block';
        block.position.copy(frame.position); block.quaternion.copy(frame.orientation); block.updateMatrixWorld();
        blocks.push(block); objects.push(block); return block;
      } };
    new Function(...Object.keys(dependencies), `
      let selected = [], clipboard = [];
      const selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; }, release() {} };
      // (As main.ts hands them to main-create.ts.)
      const getSelected = () => selected, beginEdit = () => history?.begin();
      ${registerJS}
      ${entriesJS}
      ${placeJS}
      ${squashJS}
      return (design, settings, sources) => { selected = design; squashEmboss(settings, sources); };`)(...Object.values(dependencies))([set], { ...DEFAULT_RELIEF }, [ball]);
    assert.match(reports.at(-1), /^Emboss · Raised on a block/, reports.at(-1));
    const copies = objects.filter(object => !originals.includes(object) && !blocks.includes(object)), twin = copyOf(copies, ball);
    assert.equal(copies.length, originals.length, 'the design is copied whole');
    assert.equal(copyOf(copies, set).userData.parentId, blocks[0].uuid, 'the copy sits on the block');
    assert.equal(bentBy(ball, objects), 'Inner field then Outer field');
    assert.equal(bentBy(twin, objects), bentBy(ball, objects), 'the copy on the block is bent by the copies of what bends the design, in the same order');
  });
});

test('a group copied whole: lattices and Fields on three levels, some by name, bend the copy in their originals\' order, in every order they can stand in', () => {
  const faults = [];
  // Every order the five deformers can stand in among themselves, with the rest of the scene as it is: 120 lists.
  const orders = list => list.length < 2 ? [list] : list.flatMap((item, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [item, ...rest]));
  for (const [n, order] of orders([0, 1, 2, 3, 4]).entries()) seeded(40 + n, () => {
    const set = helper('null', 'Set'), sub = helper('null', 'Sub', set), deep = helper('null', 'Deep', sub);
    const ball = shape('sdf-sphere', 'Ball', { radius: .6 }, { parent: deep }), knob = shape('sdf-sphere', 'Knob', { radius: .3 }, { parent: sub, position: [1, 0, 0] });
    const benders = [field('Set field', set, [0, 0, 0], { translation: [.3, 0, 0] }), lattice('Sub lattice', sub, [.2, 0, 0]), field('Sub field, the knob\'s', sub, [1, 0, 0], { scale: [1.2, 1, 1] }, [knob]),
      lattice('Deep lattice', deep, [0, .2, 0]), field('Ball\'s own field', ball, [0, 0, 0], { rotation: [0, 0, 20] })];
    const objects = [set, sub, deep, knob, ball, ...order.map(i => benders[i])], count = objects.length, tools = page(objects);
    const copies = tools.placeCopies(tools.clipboardEntries([set]));
    assert.equal(objects.length, 2 * count);
    const otherwise = [ball, knob].filter(mesh => bentBy(copyOf(copies, mesh), objects) !== bentBy(mesh, objects));
    if (otherwise.length) faults.push(`${order.map(i => benders[i].name).join(', ')}: ${otherwise.map(mesh => `${mesh.name} is bent by ${bentBy(mesh, objects)}, its copy by ${bentBy(copyOf(copies, mesh), objects)}`).join('; ')}`);
  });
  assert.deepEqual(faults.slice(0, 3), [], `${faults.length} of the 120 orders the five can stand in give a copy bent otherwise`);
});

test('a mesh in a group inside a group is bent in the same order too: its copy\'s surface is its original\'s, point for point', () => {
  const faults = [];
  for (const first of ['inner', 'outer']) seeded(7, () => {
    const { set, sub, objects } = nested(first);
    // (A mesh of its own in the inner group, beside the ball: a few points of a box.)
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 3, 3, 3), new THREE.MeshMatcapMaterial());
    box.userData = { kind: 'stl', shading: 'white', parentId: sub.uuid }; box.name = 'Box'; box.position.set(.2, .3, 0); box.updateMatrixWorld();
    objects.push(box);
    const tools = page(objects), count = objects.length;
    tools.select([set]); tools.copy(); tools.paste();
    const twin = copyOf(objects.slice(count), box);
    // (The surfaces as the page's own evaluator bends them: src/modifiers.ts.)
    createModifiers(objects).update();
    const points = mesh => Array.from(mesh.geometry.getAttribute('position').array), apart = points(box).reduce((most, value, i) => Math.max(most, Math.abs(value - points(twin)[i])), 0);
    assert.notDeepEqual(points(box), Array.from(sourceGeometry(box).getAttribute('position').array), 'the Fields bend the box');
    if (apart > 0) faults.push(`the ${first} Field first in the list: the copy's points lie up to ${apart.toFixed(3)} from its original's`);
  });
  assert.deepEqual(faults, []);
});

test('pasted again, and pasted after its originals were deleted or the list was put in another order: bent as its original was when it was copied', () => {
  seeded(21, () => {
    const { set, ball, inner, outer, objects } = nested('inner'), tools = page(objects);
    tools.select([set]); tools.copy();
    const twinOf = count => objects.slice(count).find(copy => copy.userData.sourceId === ball.uuid);
    tools.paste(); tools.paste();
    assert.equal(bentBy(twinOf(5), objects), 'Inner field then Outer field', 'the first paste');
    assert.equal(bentBy(twinOf(10), objects), 'Inner field then Outer field', 'the second, of the same copy');
    // The two Fields change places in the list, as a row dragged: the ball is bent the other way round now, and what
    // was copied is still pasted as it was when it was copied.
    objects.splice(objects.indexOf(inner), 1); objects.splice(objects.indexOf(outer) + 1, 0, inner);
    assert.equal(bentBy(ball, objects), 'Outer field then Inner field');
    tools.paste();
    assert.equal(bentBy(twinOf(15), objects), 'Inner field then Outer field', 'pasted after the list was put in another order');
    objects.length = 0;
    tools.paste();
    assert.equal(deformers(objects.find(copy => copy.userData.sourceId === ball.uuid), objects).map(bender => bender.userData.sourceId).join(), [inner.uuid, outer.uuid].join(), 'pasted after its originals were deleted');
  });
});

test('undo and redo of a paste bring the copies back in the order they were placed in', () => {
  seeded(12, () => {
    const { set, ball, objects } = nested('inner');
    const restore = rows => { objects.length = 0; objects.push(...rows.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()))); };
    const history = createHistory(() => captureSceneObjects(objects), restore, rows => JSON.stringify(rows.map(row => [row.id, row.parentId, row.name])));
    const tools = page(objects, { history });
    tools.select([set]); tools.copy(); tools.paste();
    const pasted = objects.map(mesh => mesh.uuid), twin = copyOf(objects.slice(5), ball).uuid, bends = () => deformers(objects.find(mesh => mesh.uuid === twin), objects).map(bender => bender.name).join(' then ');
    const placed = bends();
    assert.equal(objects.length, 10);
    history.undo();
    assert.equal(objects.length, 5, 'undone: the originals alone');
    history.redo();
    assert.deepEqual(objects.map(mesh => mesh.uuid), pasted, 'redone: the same copies in the same order');
    assert.equal(bends(), placed, 'and bent in the same order');
  });
});

// What the placing changes and what it does not, against the copying as it stood, the ids seeded alike for both, and
// against every order the copies could stand in.
/** A random scene of groups in groups, shapes, lattices and Fields (some by name: siblings, and now and then their
 * parent), in a list order of its own, and a random selection of it in an order of its own, copied by the page `before`
 * or now: pasted, pasted after the list was turned round and a row deleted, or duplicated in place. */
function random(seeding, how, before) {
  return seeded(seeding, () => {
    const pick = generator(7000 + seeding), chance = share => pick() < share, among = list => list[Math.floor(pick() * list.length)];
    const objects = [], groups = [];
    for (let g = 0, count = 1 + Math.floor(pick() * 3); g < count; g++) { const group = helper('null', `Group ${g + 1}`, groups.length && chance(.75) ? among(groups) : null); groups.push(group); objects.push(group); }
    const shapes = Array.from({ length: 1 + Math.floor(pick() * 3) }, (_, i) => shape('sdf-sphere', `Ball ${i + 1}`, { radius: .5 }, { parent: chance(.85) ? among(groups) : null, position: [i, 0, 0] }));
    objects.push(...shapes);
    for (let b = 0, count = 2 + Math.floor(pick() * 4); b < count; b++) {
      const parent = chance(.85) ? among([...groups, ...shapes]) : null, siblings = objects.filter(object => object.userData.parentId === (parent?.uuid ?? null));
      const named = chance(.35) ? [...new Set([...(siblings.length ? [among(siblings)] : []), ...(siblings.length > 1 && chance(.3) ? [among(siblings)] : []), ...(parent && chance(.3) ? [parent] : [])])] : null;
      if (!parent && !named?.length) continue;
      objects.push(chance(.5) ? field(`Field ${b + 1}`, parent, [0, 0, 0], { translation: [.1 * (b + 1), 0, 0] }, named) : lattice(`Lattice ${b + 1}`, parent, [.1 * (b + 1), 0, 0], named));
    }
    // The list in an order of its own: how the rows were made, or last dropped.
    for (let i = objects.length - 1; i > 0; i--) { const j = Math.floor(pick() * (i + 1)); [objects[i], objects[j]] = [objects[j], objects[i]]; }
    const originals = [...objects], tools = page(objects, { before });
    // Chosen in an order of its own too, as rows are clicked.
    const chosen = originals.filter(() => chance(.3));
    for (let i = chosen.length - 1; i > 0; i--) { const j = Math.floor(pick() * (i + 1)); [chosen[i], chosen[j]] = [chosen[j], chosen[i]]; }
    if (!chosen.length) chosen.push(among(originals));
    tools.select(chosen);
    // (Where each original stands as it is copied.)
    const stood = new Map(originals.map((object, place) => [object.uuid, place]));
    if (how === 'duplicated') tools.duplicate();
    else { tools.copy(); if (how === 'pasted later') { objects.reverse(); objects.splice(0, 1); } tools.paste(); }
    const kept = objects.filter(object => originals.includes(object)), copies = objects.filter(object => !originals.includes(object)), made = new Set(copies), next = THREE.MathUtils.generateUUID();
    // A link as the name of what it names (a copy's: its own name, which is new).
    const name = id => typeof id === 'string' ? objects.find(object => object.uuid === id)?.name ?? id : id;
    const links = copies.map(copy => ({ name: copy.name, id: copy.uuid, kind: copy.userData.kind, visible: copy.visible, parent: name(copy.userData.parentId), source: name(copy.userData.sourceId),
      field: copy.userData.fieldTargets?.map(name), lattice: copy.userData.lattice?.targets?.map(name), data: JSON.stringify(copy.userData), keys: Reflect.ownKeys(copy.userData).join() })).sort((a, b) => a.name.localeCompare(b.name));
    return { links, next, selected: tools.selected().map(mesh => mesh.name), kept: kept.map(object => object.name), copies: copies.map(copy => copy.name),
      last: objects.slice(kept.length).every(object => made.has(object)),
      // For every object of the scene, copied or not, the copied lattices and Fields that bend it.
      bent: objects.map(object => deformers(object, objects).filter(bender => made.has(bender)).map(bender => bender.name)).filter(benders => benders.length > 1),
      stood: Object.fromEntries(copies.map(copy => [copy.name, stood.get(copy.userData.sourceId)])), parent: Object.fromEntries(copies.map(copy => [copy.name, copy.userData.parentId])) };
  });
}
/** Every order of `list`: first those that begin as the list does, as a dictionary's words come whose letters are the list's own places. */
function* orders(list) {
  if (list.length < 2) { yield list; return; }
  for (let i = 0; i < list.length; i++) for (const rest of orders([...list.slice(0, i), ...list.slice(i + 1)])) yield [list[i], ...rest];
}

for (const how of ['pasted', 'pasted later', 'duplicated']) {
  test(`random groups in groups ${how === 'pasted later' ? 'pasted after the list was turned round and a row deleted' : how}: the copies stand in the nearest order that bends them as their originals, every row where the Scene list showed it; where none was bent otherwise, the scene is as before to the last place`, t => {
    let wrong = 0, mended = 0, rowsInTheWay = 0, large = 0;
    for (let seeding = 1; seeding <= 300; seeding++) {
      const was = random(seeding, how, true), now = random(seeding, how, false), scene = `scene ${seeding}`;
      // Names, ids, what shows, what is selected and in which order, every link and every setting, key for key: the same.
      assert.deepEqual(now.links, was.links, `${scene}: each copy is named, linked and set as before`);
      assert.deepEqual(now.selected, was.selected, `${scene}: the same copies are selected, in the same order`);
      assert.equal(now.next, was.next, `${scene}: as many ids were drawn`);
      // What was not copied stands where it stood, and the copies come after all of it.
      assert.deepEqual(now.kept, was.kept, `${scene}: what was not copied stands where it stood`);
      assert.ok(was.last && now.last, `${scene}: the copies come last in the list`);
      // What the Scene list shows: each parent's rows, in their order.
      const rows = order => { const shown = new Map(); for (const copy of order) shown.set(was.parent[copy], [...(shown.get(was.parent[copy]) ?? []), copy]); return JSON.stringify([...shown].sort()); };
      assert.equal(rows(now.copies), rows(was.copies), `${scene}: every row is where the Scene list showed it`);
      // Every two copied lattices or Fields that bend one object and are not rows of one parent: [the one whose original stood first, the other].
      const pairs = new Map();
      assert.deepEqual(now.bent.map(benders => [...benders].sort()).sort(), was.bent.map(benders => [...benders].sort()).sort(), `${scene}: the same copies bend the same objects`);
      for (const benders of was.bent) for (const a of benders) for (const b of benders) if (was.stood[a] < was.stood[b] && was.parent[a] !== was.parent[b]) pairs.set(`${a}|${b}`, [a, b]);
      const right = order => { const at = new Map(order.map((copy, place) => [copy, place])); return [...pairs.values()].every(([a, b]) => at.get(a) < at.get(b)); };
      if (right(was.copies)) { assert.deepEqual(now.copies, was.copies, `${scene}: nothing was bent otherwise, and the scene is in the same order to the last place`); continue; }
      wrong++;
      if (was.copies.length > 8) {
        // (Too many orders to try: put right, or left as it was.)
        large++;
        if (right(now.copies)) mended++; else { rowsInTheWay++; assert.deepEqual(now.copies, was.copies, `${scene}: not put right, so left as it was`); }
        continue;
      }
      // Of every order the copies could stand in, the first that keeps the rows and is right: the nearest to the order as it stood.
      let nearest = null;
      for (const order of orders(was.copies)) if (rows(order) === rows(was.copies) && right(order)) { nearest = order; break; }
      if (nearest) { mended++; assert.deepEqual(now.copies, nearest, `${scene}: the copies stand in the nearest order that bends them as their originals`); }
      // (None: two rows of one parent, chosen in the other order than they stand, are between two others.)
      else { rowsInTheWay++; assert.deepEqual(now.copies, was.copies, `${scene}: no order is right without moving a row, and the scene is as before`); }
    }
    assert.ok(wrong >= 20, `some of these scenes gave a copy bent in another order (${wrong})`);
    assert.equal(mended + rowsInTheWay, wrong);
    assert.ok(mended > 5 * rowsInTheWay, `nearly all are put right (${mended} of ${wrong})`);
    t.diagnostic(`${how}: of 300 scenes, ${wrong} gave copies bent in another order than their originals: ${mended} put right, ${rowsInTheWay} left as they were (no order is right without moving a row); ${large} of them had too many copies to try every order`);
  });
}

test('two Fields naming one ball, clicked in the other order than they stand, are pasted as rows in the order clicked, as before: the list shows the order they bend in', () => {
  seeded(3, () => {
    const ball = shape('sdf-sphere', 'Ball', { radius: .6 }), first = field('First', null, [0, 0, 0], { translation: [.3, 0, 0] }, [ball]), second = field('Second', null, [0, 0, 0], { rotation: [0, 0, 30] }, [ball]);
    const objects = [ball, first, second], tools = page(objects);
    tools.select([second, first, ball]); tools.copy(); tools.paste();
    assert.deepEqual(objects.slice(3).map(copy => copy.userData.sourceId), [second.uuid, first.uuid, ball.uuid], 'the copies are rows of the scene in the order they were clicked');
    assert.equal(bentBy(copyOf(objects.slice(3), ball), objects), 'Second then First', 'and bend in the order of their rows');
    // Clicked as they stand, or all taken at once (Ctrl+A): bent as the original.
    for (const chosen of [[first, second, ball], [ball, first, second]]) {
      const count = objects.length; tools.select(chosen); tools.copy(); tools.paste();
      assert.equal(bentBy(copyOf(objects.slice(count), ball), objects), 'First then Second');
    }
  });
});

test('rows clicked in another order stay as clicked; what stands under another parent is still put in its original\'s place among them, where there is one', () => {
  // A ball under a group: two Fields of the group's (Early stands before Late), and one of the ball's own. `where`:
  // where the ball's own stands in the list among them.
  const scene = where => {
    const set = helper('null', 'Set'), ball = shape('sdf-sphere', 'Ball', { radius: .6 }, { parent: set });
    const early = field('Early', set, [0, 0, 0], { translation: [.3, 0, 0] }), own = field('Own', ball, [0, 0, 0], { rotation: [0, 0, 30] }), late = field('Late', set, [0, 0, 0], { scale: [1.2, 1, 1] });
    return { set, ball, early, own, late, objects: where === 'first' ? [set, ball, own, early, late] : [set, ball, early, own, late] };
  };
  /** The scene pasted with Late clicked before its group, so that Late is the first of the copy's rows: the rows of the
   * group's copy, and what bends the ball's copy, by the page `before` or now. */
  const pasted = (where, before) => seeded(4, () => {
    const { set, ball, late, objects } = scene(where), tools = page(objects, { before });
    tools.select([late, set]); tools.copy(); tools.paste();
    const copies = objects.slice(5), under = copyOf(copies, set).uuid, name = copy => objects.find(object => object.uuid === copy.userData.sourceId).name;
    return { rows: copies.filter(copy => copy.userData.parentId === under).map(name).join(', '), bent: bentBy(copyOf(copies, ball), objects) };
  });
  // The ball's own Field stands first: its copy can stand before both rows, as its original does.
  assert.deepEqual(pasted('first', true), { rows: 'Late, Ball, Early', bent: 'Late then Early then Own' }, 'as it stood');
  assert.deepEqual(pasted('first', false), { rows: 'Late, Ball, Early', bent: 'Own then Late then Early' }, 'the two rows bend in the order shown, as before; the ball\'s own Field first, as in its original');
  // It stands between the two: after Early and before Late, which no place among the rows as they were clicked is. As before.
  assert.deepEqual(pasted('between', true), { rows: 'Late, Ball, Early', bent: 'Late then Early then Own' });
  assert.deepEqual(pasted('between', false), pasted('between', true), 'no order is right without moving a row: left as it was');
});
