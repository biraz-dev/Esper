import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
const { createProgressiveSDF } = await load('progressive-sdf');
const { createModifiers } = await load('modifiers');
const { dropToFloor } = await load('floor');
const { exportSTL } = await load('stl');
const { parentOf, withDescendants } = await load('hierarchy');
const { isObjectVisible, isObjectHidden, formlessSaid, cagesBeforeCommand, cagesAwaited, cagesComing, cagesLeftOut, cagesTakingPart, eyeClosed, formsAwaited } = await load('object-visibility');
const { holdCageGrids } = await load('cage-volumes');
const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
function model(kind = 'cube') {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry());
  mesh.userData = { kind, sdf: { blend: 0, operation: 'union' } }; return mesh;
}
function setup(prefix = [], factory = createProgressiveSDF) {
  const bad = model('sdf-sphere'); bad.position.x = 100;
  const objects = [...prefix, bad], requests = [];
  const runner = { run(job, key) { return new Promise((resolve, reject) => {
    const request = { job, key, pending: true,
      resolve(value) { if (request.pending) { request.pending = false; resolve(value); } },
      reject(error = Error('unrelated failure')) { if (request.pending) { request.pending = false; reject(error); } } };
    requests.push(request);
  }); }, cancel(key) { requests.filter(r => r.key === key).forEach(r => r.reject(new DOMException('cancelled', 'AbortError'))); } };
  const sdf = factory({}, objects, () => {}, runner, () => {});
  const mods = createModifiers(objects, () => {}, sdf.geometry, sdf.sharedEvaluation);
  const finish = request => request.resolve(request.job.objects.map(object => ({ id: object.id, limited: false, index: null,
    vertices: new Float32Array([0,0,0,0,0,1, .1,0,0,0,0,1, 0,.1,0,0,0,1]) })));
  return { bad, objects, requests, sdf, mods, finish, dispose() { sdf.dispose(); mods.dispose(); objects.forEach(m => { m.geometry.dispose(); m.material.dispose(); }); } };
}

test('ordinary commands finish despite unrelated pending and failed SDF, without clearing its failure', async () => {
  const cube = model(), s = setup([cube]); let calls = 0;
  await s.sdf.withCurrent(() => { s.mods.update(); calls++; }, undefined, [cube]);
  assert.equal(calls, 1); assert(s.requests.some(r => r.pending));
  s.requests.forEach(r => r.reject()); await tick();
  await s.sdf.withCurrent(() => { s.mods.update(); calls++; }, undefined, [cube]);
  assert.equal(calls, 2); await assert.rejects(s.sdf.whenIdle(), /unrelated failure/); s.dispose();
});

for (const kind of ['sdf', 'instance', 'descendant', 'helper', 'unknown', 'unresolved', 'cycle', 'unspecified']) {
  test(`${kind} dependency retains the exact-current barrier`, async () => {
    const target = model(kind === 'helper' ? 'radial' : kind === 'unknown' ? 'future-kind' : 'cube'), s = setup([target]);
    if (kind === 'sdf') target.userData.kind = 'sdf-cube';
    if (kind === 'instance') { target.userData.kind = 'instance'; target.userData.parentId = s.bad.uuid; }
    if (kind === 'descendant') s.bad.userData.parentId = target.uuid;
    if (kind === 'unresolved') { target.userData.kind = 'instance'; target.userData.parentId = 'missing'; }
    if (kind === 'cycle') { target.userData.kind = 'instance'; s.bad.userData.kind = 'instance'; s.objects.push(model('sdf-cube')); }
    let calls = 0; const controller = new AbortController();
    const waiting = s.sdf.withCurrent(() => calls++, controller.signal, kind === 'unspecified' ? [] : [target]);
    const rejected = assert.rejects(waiting);
    await tick(); assert.equal(calls, 0); assert(s.requests.some(r => r.pending));
    s.requests.forEach(r => r.reject()); await rejected;
    assert.equal(calls, 0); s.dispose();
  });
}

test('a related failed SDF instance cannot use its old geometry; retry waits for replacement', async () => {
  const instance = model('instance'), s = setup([instance]); instance.userData.parentId = s.bad.uuid;
  let calls = 0; const waiting = s.sdf.withCurrent(() => calls++, undefined, [instance]);
  const rejected = assert.rejects(waiting, /unrelated failure/); s.requests.forEach(r => r.reject()); await rejected;
  assert.equal(calls, 0); s.sdf.retry(); const retry = s.sdf.withCurrent(() => calls++, undefined, [instance]);
  assert.equal(calls, 0); s.requests.filter(r => r.pending).forEach(s.finish); await retry; assert.equal(calls, 1); s.dispose();
});

// With no Cage in the scene and the GPU display drawing it (as Esper starts), a command that waits for the current
// geometry (Drop to Floor on Ball, say) is cancelled when a second one begins on a shape nothing has meshed (Align on
// Pot), as on main: meshing that shape is an evaluation asked for afresh (progressive-sdf.ts update), though nobody
// changed the scene. Scenes without a Cage keep main's way; letting the first run would be a choice, not a mistake. A
// wrong cure of the rule that lets a Cage's grid be meshed without cancelling a waiting command passed every other test
// (the final review of 22 December, W2b: grids alone judged without `needless`, which says no shape left unmeshed is
// now needed): under it the first command ran. Seen passing on main and on the head, and failing on W2b.
test('under the GPU display, a command still waiting is cancelled when a second begins on a shape left unmeshed, as on main', async () => {
  const ball = model('sdf-sphere'), pot = model('sdf-sphere'), s = setup([ball, pot]);
  ball.position.x = -20; pot.position.x = 20;
  // (setup() draws meshes: the GPU display draws every shape instead, and nothing is meshed until a command needs it.)
  s.sdf.setDrawn(() => new Set(s.objects.filter(mesh => mesh.userData.kind === 'sdf-sphere')));
  const answer = () => s.requests.filter(r => r.pending).forEach(s.finish);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  s.sdf.update(false);
  for (let i = 0; i < 4; i++) { answer(); await settle(); }
  const told = {};
  const command = (name, target) => s.sdf.withCurrent(() => { told[name] = 'ran'; }, undefined, target)
    .then(() => {}, error => { told[name] = error?.name === 'AbortError' ? 'cancelled' : `failed: ${error?.message}`; });
  const first = command('first', [ball]);
  await settle();
  const second = command('second', [pot]);
  for (let round = 0; round < 30 && Object.keys(told).length < 2; round++) { s.sdf.update(false); answer(); await settle(); await settle(); }
  await Promise.all([first, second]);
  assert.deepEqual([told.first, told.second], ['cancelled', 'ran']);
  s.dispose();
});

// Exercise the actual private main adapter without booting WebGL or duplicating
// its selection/workplane guards. This is not browser event/layout validation.
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const adapterSource = mainSource.slice(mainSource.indexOf('  async function withCurrentGeometry('), mainSource.indexOf('  function setSceneBusy('));
const adapterJS = ts.transpileModule(adapterSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function mainAdapter(s, selected, workplane, reports) {
  return new Function('sdf', 'selected', 'workplane', 'meshModifiers', 'report', 'setSceneBusy', 'objects', 'withDescendants', 'cagesBeforeCommand',
    `let geometryCommand=null, sceneBusy=false, busyRevision=0; ${adapterJS}; return withCurrentGeometry;`)
    (s.sdf, selected, workplane, s.mods, text => reports.push(text), () => {}, s.objects, withDescendants, cagesBeforeCommand);
}
// (Said as the other commands say it: "Measure: Command context changed" told the owner nothing. Seen failing before the
// change of 24 December.)
for (const context of ['selection', 'workplane']) test(`main command adapter rejects changed ${context} before mutation`, async () => {
  const cube = model(), s = setup([cube]), selected = [cube], reports = [];
  const plane = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
  const command = mainAdapter(s, selected, plane, reports); let calls = 0;
  const pending = command('Measure', () => calls++, [cube]);
  if (context === 'selection') selected.length = 0; else plane.position.y = 1;
  await pending; assert.equal(calls, 0); assert.equal(reports.at(-1), `Measure cancelled · The ${context} changed while it waited · nothing changed`); s.dispose();
});

// (The scene is held meanwhile, but a row can be renamed. "Measure: Geometry command cancelled because its scene
// changed." was said of it: seen failing before the change of 24 December. And Stats can be opened, which has every
// shape meshed and stops the command too: nothing of the scene has changed then, so the words say "Something".)
test('main command adapter says so where something else changed while it waited, and does nothing', async () => {
  const ball = model('sdf-sphere'), s = setup([ball]), reports = [];
  const command = mainAdapter(s, [ball], { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, reports); let calls = 0, over = false;
  const pending = command('Measure', () => calls++, [ball]).then(() => { over = true; });
  await tick(); assert(s.requests.some(r => r.pending), 'the ball is being meshed for the command');
  ball.name = 'Renamed';
  for (let round = 0; round < 30 && !over; round++) { s.requests.filter(r => r.pending).forEach(s.finish); await new Promise(resolve => setImmediate(resolve)); }
  await pending; assert.equal(calls, 0); assert.equal(reports.at(-1), 'Measure cancelled · Something changed while it waited · nothing done'); s.dispose();
});

test('main command adapter gives a failure in its own words, not as a scene that changed', async () => {
  const ball = model('sdf-sphere'), s = setup([ball]), reports = [];
  const command = mainAdapter(s, [ball], { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, reports); let calls = 0;
  const pending = command('Measure', () => calls++, [ball]);
  await tick(); s.requests.filter(r => r.pending).forEach(r => r.reject(new Error('The worker stopped.')));
  await pending; assert.equal(calls, 0); assert.match(reports.at(-1), /^Measure: .*The worker stopped\.$/); s.dispose();
});

test('actual Drop to Floor handler declares selected visible branch dependencies and commits once', async () => {
  const cube = model(), s = setup([cube]), selected = [cube], reports = [], floorButton = {};
  cube.position.y = 5;
  const plane = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
  const adapter = mainAdapter(s, selected, plane, reports); let pending, begins = 0, commits = 0;
  const arrangeSource = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
  const source = arrangeSource.slice(arrangeSource.indexOf('  floorButton.onclick ='), arrangeSource.indexOf('\n  return {'));
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const dependencies = { floorButton, withCurrentGeometry(label, action, required) {
    assert.deepEqual(required, [cube]); pending = adapter(label, action, required); return pending;
  }, isInteracting: () => false, objects: s.objects, getSelected: () => selected, parentOf, beginEdit() { begins++; },
    dropToFloor, workplane: plane, commitEdit() { commits++; }, tools: { sync() {} }, syncPalette() {},
    selection: { invalidateSurfaceHover() {} }, alignWorkplaneGrid() {}, setGrid() {}, status: {}, withDescendants, isObjectVisible,
    // (No points chosen on a polygon, a curve or a lattice, and no pivot being edited: scripts/point-editors.test.mjs has those.)
    getPolygonEditor: () => null, getCurveEditor: () => null, getLatticeHandles: () => null, getPivotEditor: () => null };
  new Function(...Object.keys(dependencies), js)(...Object.values(dependencies));
  floorButton.onclick(); await pending;
  assert.equal(begins, 1); assert.equal(commits, 1); assert.equal(cube.position.y, .5);
  assert(s.requests.some(r => r.pending));
  s.requests.filter(r => r.pending).forEach(s.finish); await tick(); s.mods.update(); assert.equal(cube.position.y, .5);
  s.dispose();
});

test('ordinary instance chains and locator groups measure fresh source modifier output and export it', async () => {
  const group = model('null'), radial = model('radial'), cube = model(), a = model('instance'), b = model('instance');
  cube.userData.parentId = radial.uuid; a.userData.parentId = cube.uuid; b.userData.parentId = a.uuid;
  radial.userData.radial = { count: 1, radius: 0 };
  const s = setup([group, radial, cube, a, b]); s.mods.update(); radial.userData.radial.count = 2;
  await s.sdf.withCurrent(() => {
    s.mods.update(); assert.equal(cube.geometry.getAttribute('position').count, 48);
    assert.equal(b.geometry.getAttribute('position').count, 48);
    assert.equal(exportSTL([b]).getUint32(80, true), 24);
  }, undefined, [b]);
  // A locator only owns ordinary children here, so its branch is independent.
  a.userData.parentId = group.uuid; cube.userData.parentId = group.uuid;
  await s.sdf.withCurrent(() => { s.mods.update(); }, undefined, [group]); s.dispose();
});

test('relinking an SDF-backed instance to ordinary geometry discards stale managed membership', async () => {
  const cube = model(), instance = model('instance'), s = setup([cube, instance]); instance.userData.parentId = s.bad.uuid;
  s.sdf.update(false); s.requests.filter(r => r.pending).forEach(s.finish); await s.sdf.whenIdle(); s.mods.update();
  assert.equal(instance.geometry.getAttribute('position').count, 3);
  instance.userData.parentId = cube.uuid;
  await s.sdf.withCurrent(() => { s.mods.update(); assert.equal(instance.geometry.getAttribute('position').count, 24); }, undefined, [instance]); s.dispose();
});

for (const change of ['abort', 'dispose', 'reset', 'delete', 'replace', 'transform', 'modifier', 'relink']) {
  test(`ordinary readiness cancels across ${change} during the context-check boundary`, async () => {
    const cube = model(), radial = model('radial'), s = setup([cube, radial]), controller = new AbortController(); let calls = 0;
    const command = s.sdf.withCurrent(() => calls++, controller.signal, [cube]); const rejected = assert.rejects(command, { name: 'AbortError' });
    if (change === 'abort') controller.abort();
    if (change === 'dispose') s.sdf.dispose();
    if (change === 'reset') s.sdf.invalidate();
    if (change === 'delete') s.objects.splice(0, 1);
    if (change === 'replace') { const replacement = model(); replacement.uuid = cube.uuid; s.objects[0] = replacement; }
    if (change === 'transform') cube.position.y++;
    if (change === 'modifier') radial.userData.radial = { count: 3, radius: 1 };
    if (change === 'relink') { cube.userData.kind = 'instance'; cube.userData.parentId = s.bad.uuid; }
    await rejected; assert.equal(calls, 0); s.dispose();
  });
}

test('pre-aborted and stale-identity commands never act', async () => {
  const cube = model(), s = setup([cube]), controller = new AbortController(); controller.abort(); let calls = 0;
  await assert.rejects(s.sdf.withCurrent(() => calls++, controller.signal, [cube]), { name: 'AbortError' });
  const old = model(); old.uuid = cube.uuid;
  await assert.rejects(s.sdf.withCurrent(() => calls++, undefined, [old]), { name: 'AbortError' });
  assert.equal(calls, 0); s.dispose();
});

test('200 independent floor commands converge under failures, cancellation and 20 resets with bounded requests', async () => {
  const cube = model(), s = setup([cube]); let mutations = 0, cancelled = 0;
  for (let i = 0; i < 200; i++) {
    cube.position.y = 4 + i / 10;
    const controller = new AbortController();
    const command = s.sdf.withCurrent(() => {
      s.mods.update(); assert.equal(dropToFloor([[cube]], { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, s.objects), 1);
      mutations++; assert(Math.abs(new THREE.Box3().setFromObject(cube).min.y) < 1e-7);
    }, controller.signal, [cube]);
    if (i % 7 === 0) { controller.abort(); await assert.rejects(command, { name: 'AbortError' }); cancelled++; } else await command;
    assert(s.sdf.pendingInputs <= 2);
    if (i % 5 === 0) { s.requests.filter(r => r.pending).forEach(r => r.reject()); await tick(); }
    if (i % 10 === 9) s.sdf.invalidate();
  }
  assert.equal(mutations + cancelled, 200); assert.equal(mutations, 171);
  s.dispose(); await tick(); assert(s.requests.every(r => !r.pending)); assert.equal(s.sdf.pendingInputs, 0);
});

for (const change of ['source-kind', 'attach-sdf-descendant', 'source-order', 'replace-source']) {
  test(`new SDF dependency or source identity at commit is fenced: ${change}`, async () => {
    const cube = model(), instance = model('instance'), s = setup([cube, instance]);
    const target = change === 'attach-sdf-descendant' ? cube : instance;
    if (change !== 'source-order') instance.userData.parentId = cube.uuid;
    let calls = 0; const pending = s.sdf.withCurrent(() => calls++, undefined, [target]);
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    if (change === 'source-kind') cube.userData.kind = 'sdf-cube';
    if (change === 'attach-sdf-descendant') s.bad.userData.parentId = cube.uuid;
    if (change === 'source-order') s.objects.splice(0, s.objects.length, s.bad, cube, instance);
    if (change === 'replace-source') { const replacement = model(); replacement.uuid = cube.uuid; s.objects[0] = replacement; }
    await rejected; assert.equal(calls, 0); s.dispose();
    if (change === 'replace-source') { cube.geometry.dispose(); cube.material.dispose(); }
  });
}

const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { createHistory } = await load('history');
const capture = objects => ({ objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null,
  polygonPoints: null, editingPivot: null, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });

test('actual undo restoration fences an in-progress ordinary command and preserves redo', async () => {
  const cube = model(), s = setup([cube]);
  for (const mesh of s.objects) mesh.userData.shading = 'white';
  const history = createHistory(() => capture(s.objects), state => {
    s.objects.forEach(mesh => mesh.material.dispose());
    s.objects.splice(0, s.objects.length, ...state.objects.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial())));
    s.sdf.invalidate();
  }, sceneHistoryKey);
  history.begin(); cube.position.y = 8; history.commit();
  let calls = 0; const pending = s.sdf.withCurrent(() => calls++, undefined, [cube]);
  const rejected = assert.rejects(pending, { name: 'AbortError' }); history.undo(); await rejected;
  assert.equal(calls, 0); assert.notEqual(s.objects[0], cube); assert.equal(s.objects[0].uuid, cube.uuid);
  assert.equal(s.objects[0].position.y, 0); assert.equal(history.canRedo, true);
  history.redo(); assert.equal(s.objects[0].position.y, 8); s.dispose();
});

// The scene's commands as main.ts lists them (Search, the marking menu, pins
// and keys all offer these), with the reason a greyed one gives, against a
// plain scene: only what a test asks for is given. Beside them, the commands'
// own refusals, run from main.ts as they are, so a greyed command is held to
// what it would say if it were run anyway.
const { isPanelNull, sdfAddingSolids } = await load('sdf-scope');
const { isSDF, normalizeSDF } = await load('sdf');
const { isLocator } = await load('locator');
const { isModifier } = await load('modifier-objects');
const { shellForm } = await load('export-selection');
// (`file`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
function between(from, to, file = 'main.ts') {
  const source = file === 'main.ts' ? mainSource : readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still holds "${from.trim()}", then "${to.trim()}"`);
  return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
// (main-commands.ts's, given main.ts's state as main.ts hands it over.)
const sceneCommandsJS = `const getHistory = () => history, getMarkingMenu = () => markingMenu, getBoards = () => boards, getImagePanel = () => imagePanel,
  getSnappedDirection = () => snappedDirection, getLight = () => light, getPanelLayout = () => panelLayout;\n`
  + between('  // Whether Make Panels can run', '  // The scene commands, Search, the marking menu')
  + between('  const objectSelection = () =>', '  setWorkspaceUI(createWorkspace(', 'main-commands.ts')
  + between('  const unavailableReasons: Record<string, string> = {', '  setSyncActions(() => {', 'main-commands.ts');
const ran = (js, name, scope) => new Function(...Object.keys(scope), `${js}; return ${name};`)(...Object.values(scope));
function sceneOf(objects, selected = [], extra = {}) {
  const said = [], scope = { objects, selected, getSelected: () => selected, componentTargets: () => [], isInteracting: () => false, panelling: false, getPanelling: () => false,
    isPanelNull, isObjectVisible, isObjectHidden, formlessSaid, isSDF, isLocator, isModifier, parentOf, withDescendants, shellForm, sdfAddingSolids, normalizeSDF,
    report: text => said.push(text), copySelection() {}, pasteSelection() {}, deleteSelection() {}, groupSelection() {},
    ungroupSelection() {}, shellCommand() {}, addPanelCut() {}, ...extra };
  const commands = Object.fromEntries(ran(sceneCommandsJS, 'sceneCommands', scope).map(command => [command.id, command]));
  return { commands, said, scope };
}
const item = (uuid, kind, more = {}) => ({ uuid, name: uuid, userData: { kind, ...more } });

test('Make Panels is ready only while a Panel cut is shown, as it cuts only along shown ones', async () => {
  // Make Panels itself: past its refusal, it would go on to find the form's cutters.
  const proceeded = new Error('past the refusal');
  const makePanelsJS = between('  async function makePanels() {', '  // Make blocks (docs/matrix-blocks.md', 'main-make.ts');
  const acts = async scene => {
    const makePanels = ran(makePanelsJS, 'makePanels', { ...scene.scope, cuttingSDFs: () => { throw proceeded; },
      cagesAwaited, cagesComing, cagesLeftOut, cagesTakingPart, eyeClosed, formsAwaited, holdCageGrids });
    try { await makePanels(); } catch (error) { if (error === proceeded) return true; throw error; }
    return false;
  };
  const shape = item('Sphere', 'sdf-sphere', { sdf: { operation: 'union' } }), group = item('Group', 'null');
  const cut = item('Panel Cut 1', 'null', { sdf: { operation: 'panel' } }), objects = [shape, cut, group];
  let scene = sceneOf(objects);
  assert.equal(await acts(scene), true); assert.equal(scene.commands['make-panels'].enabled(), true);
  // Make Panels hides its cuts with the form; a cut hidden by hand, or in a hidden group, is the same.
  for (const hide of [() => { cut.userData.hidden = true; }, () => { cut.userData.parentId = group.uuid; group.userData.hidden = true; }]) {
    delete cut.userData.hidden; delete cut.userData.parentId; delete group.userData.hidden; hide();
    scene = sceneOf(objects);
    assert.equal(await acts(scene), false, 'Make Panels refuses');
    assert.equal(scene.commands['make-panels'].enabled(), false, 'and is not offered as ready');
    // Greyed, it says what it says when run.
    assert.equal(`Make Panels · ${scene.commands['make-panels'].reason()}`, `${scene.said[0]}.`);
  }
  // With no Panel cut at all, the same.
  scene = sceneOf([shape]);
  assert.equal(await acts(scene), false); assert.equal(scene.commands['make-panels'].enabled(), false);
  assert.equal(`Make Panels · ${scene.commands['make-panels'].reason()}`, `${scene.said[0]}.`);
});

test('with only the mood board, which framing all leaves out, Frame All and Frame Selection are not ready', () => {
  const board = item('Mood Board', 'null'), sphere = item('Sphere', 'sdf-sphere', { sdf: { operation: 'union' } });
  const boards = { isBoard: object => object === board }, framedAllJS = between('  const framedAll = () =>', '  let meshingBusy = () => false;');
  // Each command run as it is: what it asks to frame (nothing framed is no change of view).
  const framing = (objects, selected = []) => {
    const asked = [], scene = sceneOf(objects, selected, { boards, withDescendants, framedAll: ran(framedAllJS, 'framedAll', { objects, boards }),
      frameDisplayed: meshes => asked.push(meshes.map(mesh => mesh.name)) });
    return Object.fromEntries(['frame-all', 'frame-selection'].map(id => {
      const command = scene.commands[id]; command.run();
      return [id, { ready: command.enabled(), frames: asked.pop(), reason: command.reason() }];
    }));
  };
  // The board alone, nothing selected: nothing to frame, so not offered.
  assert.deepEqual(framing([board]), {
    'frame-all': { ready: false, frames: [], reason: 'Add an object first.' },
    'frame-selection': { ready: false, frames: [], reason: 'Add an object first.' } });
  // Selected, the board is framed as any object.
  assert.deepEqual(framing([board], [board])['frame-selection'], { ready: true, frames: ['Mood Board'], reason: 'Add an object first.' });
  // With a shape beside it, as before.
  const both = framing([board, sphere]);
  assert.deepEqual([both['frame-all'].ready, both['frame-all'].frames, both['frame-selection'].ready], [true, ['Sphere'], true]);
  // And an empty scene, as before.
  assert.deepEqual(Object.values(framing([])).map(entry => entry.ready), [false, false]);
});

test('a greyed scene command says what would make it ready, in the words it uses itself', () => {
  const sphere = item('Sphere', 'sphere');
  // Ungroup, with an object selected that is not a group: what Ungroup says when run.
  let scene = sceneOf([sphere], [sphere]);
  ran(between('  function ungroupSelection() {', '  function deleteSelection() {', 'main-arrange.ts'), 'ungroupSelection', scene.scope)();
  assert.equal(scene.commands['ungroup-selection'].enabled(), false);
  assert.equal(`Ungroup: ${scene.commands['ungroup-selection'].reason()}`.toLowerCase(), `${scene.said[0]}.`.toLowerCase());
  // Shell, with no SDF shape in the scene: what Shell says when run.
  const shellSelection = ran(between('  function shellSelection():', '  function shellCommand() {', 'main-arrange.ts'), 'shellSelection', scene.scope);
  assert.equal(scene.commands['shell-selection'].enabled(), false);
  assert.equal(scene.commands['shell-selection'].reason(), shellSelection().refused);
  // Mesh Master and the Hollower in an empty scene, where there is nothing to
  // select: what Select All and Frame All say there.
  scene = sceneOf([]);
  for (const id of ['mesh-master', 'hollower']) {
    assert.equal(scene.commands[id].enabled(), false);
    assert.equal(scene.commands[id].reason(), scene.commands['select-all'].reason(), id);
  }
  assert.equal(scene.commands['select-all'].reason(), 'Add an object first.');
  // Point editing still says to finish it first, as before.
  scene = sceneOf([sphere], [sphere], { componentTargets: () => [sphere] });
  for (const id of ['mesh-master', 'hollower', 'ungroup-selection', 'copy-selection']) {
    assert.equal(scene.commands[id].enabled(), false);
    assert.equal(scene.commands[id].reason(), 'Finish point editing for object actions.', id);
  }
  // And where the reason was already right, it is unchanged.
  scene = sceneOf([sphere]);
  for (const id of ['copy-selection', 'delete-selection', 'group-selection', 'ungroup-selection', 'deselect-all']) assert.equal(scene.commands[id].enabled(), false);
  for (const id of ['copy-selection', 'delete-selection', 'group-selection', 'deselect-all']) assert.equal(scene.commands[id].reason(), 'Select an object first.', id);
  assert.equal(scene.commands['rename-selection'].reason(), 'Select one object to rename.');
  assert.equal(scene.commands['unparent-selection'].reason(), 'Select an object that has a parent.');
});

// Shell and Bake SDF, run from main-arrange.ts and main-bake.ts as they are: what goes into a new
// Shell's group, and what a bake stands in for (and hides when it is done).
const { exportObjects, exportSDFSources } = await load('export-selection');
const { sdfAssemblies, sdfShells } = await load('sdf-scope');
const { normalizeVolumeSettings } = await load('volume-types');
const { bendsOf, keepingBends, changedBendsLine } = await load('sdf-deformation');
const { isGridShape, isCage } = await load('grid-shape');
const { cageBuilt } = await load('cage-volumes');
const shellSelectionJS = between('  function shellSelection():', '  function shellCommand() {', 'main-arrange.ts');
const bakeSubjectJS = between('  const listed = (meshes', '  // Mesh Master (mesh-master-panel.ts)', 'main-bake.ts');
// Shell, run as it is: the objects it puts in its new group, or why it refuses.
function shellRun(selected, objects) {
  let grouped = null;
  const { scope } = sceneOf(objects, selected, { beginEdit() {}, groupUnder: roots => { grouped = roots; return { userData: {} }; },
    normalizeShellSDF: () => ({ operation: 'shell', wall: .1 }), defaultShellWall: () => .1, shellShapeBounds: () => null,
    modifiers: { update() {} }, selection: { select() {} }, updateObjectCount() {}, commitEdit() {}, bendsOf, keepingBends, changedBendsLine, keysFor: () => [] });
  const done = ran(shellSelectionJS, 'shellSelection', scope)();
  return done.group ? grouped.map(object => object.name) : done.refused;
}
const shellHidden = 'Nothing shown to hollow: the SDF shapes are hidden (show them, or select them).';
const shellNone = 'No SDF shapes to hollow: an SDF shell hollows SDF shapes (To SDF makes one of a mesh).';

test('Shell with nothing selected leaves out what Bake SDF leaves out: the mood board, Panel cuts and empty groups stay where they are', () => {
  const shape = (name, kind, more = {}) => item(name, kind, { sdf: { operation: 'union' }, ...more });
  const vase = shape('Vase', 'sdf-sphere'), board = item('Mood Board', 'null'), cut = item('Panel Cut 1', 'null', { sdf: { operation: 'panel', joint: 'keys' } });
  const empty = item('Group', 'null'), folder = item('Folder', 'null'), lid = shape('Lid', 'sdf-cube', { parentId: 'Folder' });
  // A group holding only a Panel cut, and one whose only shape is hidden.
  const cuts = item('Cuts', 'null'), inner = item('Panel Cut 2', 'null', { sdf: { operation: 'panel', joint: 'butt' }, parentId: 'Cuts' });
  const kept = item('Kept', 'null'), old = shape('Old', 'sdf-sphere', { parentId: 'Kept', hidden: true });
  const scene = [vase, board, cut, empty, folder, lid, cuts, inner, kept, old];
  const shelled = (selected, objects = scene) => shellRun(selected, objects);
  // Bake SDF, run as it is: the form it stands in for.
  const baked = (selected, objects = scene) => ran(bakeSubjectJS, 'bakeSubject', { getSelected: () => selected, objects, exportObjects, exportSDFSources, isLocator, isModifier,
    shellForm, isObjectHidden, withDescendants, isSDF, normalizeSDF, normalizeVolumeSettings, isGridShape, isCage, cageBuilt, sdfAssemblies, sdfShells, rootCutters: () => [] })().form.map(object => object.name);
  assert.deepEqual(baked([]), ['Vase', 'Folder']);
  assert.deepEqual(shelled([]), baked([]), 'the board, the cuts and the empty groups stay out of the Shell');
  // A shown group whose shapes are all hidden holds nothing to hollow, as it holds nothing to bake: Shell says they are hidden.
  assert.deepEqual(baked([], [kept, old]), []);
  assert.equal(shelled([], [kept, old]), shellHidden);
  // With only the board, a cut and an empty group, Shell says there is nothing to hollow, as before.
  assert.equal(shelled([], [board, cut, empty]), shellNone);
  // A selection is the Shell's as it is, as before.
  assert.deepEqual(shelled([vase, board]), ['Vase', 'Mood Board']);
  assert.deepEqual(shelled([folder]), ['Folder']);
});

test('Shell with nothing selected and every SDF shape hidden says they are hidden, not that there are none', () => {
  // Shell with nothing selected takes what is shown (shellForm): with every shape hidden, it said there were no SDF
  // shapes to hollow, though they are there.
  const shape = (name, kind, more = {}) => item(name, kind, { sdf: { operation: 'union' }, ...more });
  // Their eyes closed, or their group's.
  const vase = shape('Vase', 'sdf-sphere', { hidden: true }), lid = shape('Lid', 'sdf-cube', { hidden: true });
  assert.equal(shellRun([], [vase, lid]), shellHidden);
  const folder = item('Folder', 'null', { hidden: true }), inner = shape('Inner', 'sdf-sphere', { parentId: 'Folder' });
  assert.equal(shellRun([], [folder, inner]), shellHidden);
  // Shown beside them, the mood board, a Panel cut, a cutter and a reference mesh: still nothing shown to hollow.
  const board = item('Mood Board', 'null'), cut = item('Panel Cut 1', 'null', { sdf: { operation: 'panel', joint: 'keys' } });
  const cutter = shape('Cutter', 'sdf-cube', { sdf: { operation: 'subtract' } }), reference = item('Reference', 'stl');
  assert.equal(shellRun([], [vase, board, cut, cutter, reference]), shellHidden);
  // Selected, hidden shapes are the Shell's, as before; shown, or isolated out of view, the scene's are.
  assert.deepEqual(shellRun([vase], [vase, lid]), ['Vase']);
  delete lid.userData.hidden;
  assert.deepEqual(shellRun([], [vase, lid]), ['Lid']);
  lid.userData.isolatedOut = true;
  assert.deepEqual(shellRun([], [vase, lid]), ['Lid']);
  // Where nothing hidden would add to a form (a cutter, or a shape in a Subtract group, only bites), and with a
  // selection, the words are as before.
  const hiddenCutter = shape('Hidden Cutter', 'sdf-cube', { sdf: { operation: 'subtract' }, hidden: true });
  assert.equal(shellRun([], [hiddenCutter]), shellNone);
  const bite = item('Bite', 'null', { sdf: { blend: 0, operation: 'subtract' }, hidden: true }), ball = shape('Ball', 'sdf-sphere', { parentId: 'Bite' });
  assert.equal(shellRun([], [bite, ball]), shellNone);
  assert.equal(shellRun([board], [board, vase]), shellNone);
  assert.equal(shellRun([], [board, cut]), shellNone);
});

// The Inspector's Options panel (options.ts), made as main.ts makes it, beside
// the scene's commands, on a stand-in for the page: each element it looks up
// is made as it is asked for, once.
const { createOptions } = await load('options');
// (main-tools.ts's, with main.ts's setter for the panel and the getters, as main.ts hands them over.)
const optionsJS = `const setObjectOptions = value => { objectOptions = value; }, beginEdit = () => history?.begin(), getLatticeHandles = () => latticeHandles,
  getPickingInstance = () => pickingInstance, setPickingInstance = value => { pickingInstance = value; }, getProjectSession = () => projectSession;\n`
  + between('  setObjectOptions(createOptions({', '  setPivotEditor(createPivotEditor(', 'main-tools.ts');
function standInPage() {
  class Element {
    constructor() { Object.assign(this, { dataset: {}, style: {}, attributes: {}, hidden: false, disabled: false, textContent: '', value: '', title: '' }); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    append() {}
    querySelector(selector) { return found(selector); }
    querySelectorAll() { return []; }
  }
  const elements = new Map(), found = selector => elements.get(selector) ?? elements.set(selector, new Element()).get(selector);
  const saved = { document: globalThis.document, window: globalThis.window };
  Object.assign(globalThis, { document: { createElement: () => new Element(), querySelector: found, activeElement: null }, window: { addEventListener() {} } });
  return { element: found, restore() { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } };
}

test('the Inspector\'s own Make Panels button is greyed while the command is, as it cuts only along shown Panel cuts', () => {
  const page = standInPage();
  try {
    const shape = item('Sphere', 'sdf-sphere', { sdf: { operation: 'union' } }), group = item('Group', 'null');
    const cut = item('Panel Cut 1', 'null', { sdf: { operation: 'panel', joint: 'keys', key: .06, spacing: .5, clearance: .004 } });
    const other = item('Panel Cut 2', 'null', { sdf: { operation: 'panel', joint: 'butt', key: .06, spacing: .5, clearance: .004 } });
    const objects = [shape, cut, group], selected = [cut];
    const { scope } = sceneOf(objects, selected, { createOptions, objectOptions: null, commitEdit() {}, cutSDF() {}, makePanels() {}, placementActive: () => false,
      sdf: { meshing: { resolution: 2, decimation: 0 }, triangles: 0, limited: false, drawn: new Set() } });
    const { objectOptions, sceneCommands } = ran(optionsJS + sceneCommandsJS, '{ objectOptions, sceneCommands }', scope);
    const command = sceneCommands.find(entry => entry.id === 'make-panels'), button = page.element('#make-panels');
    const pressable = () => { objectOptions.sync(); return !button.disabled; };
    // Shown and selected: ready, and its button pressable, as before.
    assert.equal(command.enabled(), true); assert.equal(pressable(), true);
    // Hidden by hand, or by its hidden group, and selected in the Scene list: nothing to cut along.
    for (const hide of [() => { cut.userData.hidden = true; }, () => { cut.userData.parentId = group.uuid; group.userData.hidden = true; }]) {
      delete cut.userData.hidden; delete cut.userData.parentId; delete group.userData.hidden; hide();
      assert.equal(command.enabled(), false);
      assert.equal(pressable(), false, 'the button is greyed, as the command is');
    }
    // A hidden cut selected while another is shown: Make Panels cuts along the shown one, from its button too.
    objects.push(other);
    assert.equal(command.enabled(), true); assert.equal(pressable(), true);
    // Two cuts selected, both shown again: as before.
    delete cut.userData.parentId; delete group.userData.hidden; selected.push(other);
    assert.equal(command.enabled(), true); assert.equal(pressable(), true);
  } finally { page.restore(); }
});
