import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { helperRunner } from './export-page-kit.mjs';

// A command that reads its targets' surfaces (main.ts withCurrentGeometry: Drop to Floor here, as the page runs it,
// main-arrange.ts's handler over the display's own meshes) beside a Cage whose newest grid is still to come. It read
// the surface meshed from the grid the Cage still showed: a Cage whose lowest points had just been dragged 10 mm down
// was put down by its pose before, and once its grid came it stood 9.2 mm below the workplane (the final review of 22
// December). Now the command waits for such a Cage among its targets first ("Drop to Floor · Waiting for Cage 1's form
// · Escape cancels"), Escape stopping the wait; one the cage helper could not make just now is taken as drawn, and said.
//
// Seen failing before the change: the Cage put down 9.2 mm low. Wrong cures, each failing here: waiting for the Cages
// the display is meshing (the progressive display's own wait: it meshes the grid the Cage shows, which is the older
// one); refusing while a Cage's newest form is to come (the helper's trouble then refuses a Cage drawn plainly on the
// screen, where the export takes it as drawn: the lead's pick 6).
//
// And where a target is a linked copy of such a Cage (an instance: it shows the Cage's form), the Cage is waited for
// too: the copy was put down by the form the Cage showed before, and stood 9.2 mm below the workplane once the grid came,
// with nothing said (the fifth round's check, 22 December). So are a copy of that copy, a copy of a group that holds the
// Cage, and a copy whose Cage is hidden: the copy shows it all the same; and both kinds of copy the page makes, one with
// its source picked (Alt+Shift+drag) and one beneath its source in the Scene list (the Instance button). What must not
// start happening is held too: a moved Cage that the command does not read brings no wait (one that is no target, with
// a copy of it on show; a hidden one; the one a hidden copy shows), and the wait asks for no grid of a hidden one.
// Escape during the wait says "Drop to Floor cancelled · nothing changed", as Bake SDF says its own (it said "Drop to
// Floor: Stopped while the Cages' forms were being made", of one Cage too).
//
// Seen failing before that change: each of the copies moved at once, with no wait, and stood off the workplane
// once the grid had come; the two cases of what must not happen passed before it and pass after. Wrong cures, each run
// and failing here: every Cage on show waited for, whatever the command reads; hidden rows waited for (all of them, the
// Cages alone, or the copies alone); every copy in the scene followed, or every copy on show, not those among the
// targets; a copy's Cage waited for only while the Cage itself is on show; a copy of a copy not followed; a copy followed
// to its source alone, not to the shapes of a group it copies; a stopped wait not told from one that ended (the command
// goes on to the display's own stop, and says that); the stop said, and the command carried on.
//
// And Align, which is given the selected rows and measures each with all it holds (alignment.ts), waits for the Cages
// in all that those rows hold. A group whose Cage had just moved was aligned by the form the Cage showed before, with
// no wait, and stood 9.2 mm off once the grid had come (seen failing so before the change). A hidden Cage in such a
// group is not waited for, nor is a moved Cage outside the selection. Wrong cures, each run and failing here: Align
// giving its rows alone, as before; the wait not taking what Align reads; Align waiting for every Cage in the scene.
//
// Four things the review of 23 December found in the test browser, each seen failing here before its change:
//   - the form come, the footer went on saying "Waiting for Cage 1's form" while the display meshed it for the command
//     (43 s of it, a copy at Extra fine), and an Escape then said "Drop to Floor: Geometry command cancelled because its
//     scene changed." Now the footer says that it waits for the current geometry, and that Escape stops that too;
//   - Contour and Emboss, given the selected rows alone as Align was, outlined a group whose Cage had just moved by the
//     form it showed before;
//   - in the usual display, which draws the shapes on the GPU and meshes none until a command needs it, both looked for
//     surfaces before the display had made them: a Cage alone was refused ("Contour: select the objects to outline
//     first", of a Cage selected), and one in a group was left out of the outline without a word;
//   - in a scene of thousands of copies the wait took as long as the display's own walk of them (2.3 s, 3,000 copies),
//     to wait for nothing. Now no copy is followed unless some Cage's form is to come.
// Wrong cures of these, each run and failing here: the line never said again; Escape told apart in the wait for the form
// alone; the height map, or the squashed Emboss, waiting for its rows alone; no look at the selection before the wait
// (an empty group then waits, to be refused); what Contour reads, read before the wait; hidden shapes read too; no copy
// followed unless a Cage among the targets themselves is awaited.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh, setCageDetail, cageDetailOf } = await load('cage-record');
const { isCage } = await load('grid-shape');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageAwaited, cageHelperTrouble, cageOwnGrid, cageDetailChanged, startCageDrag, endCageDrag, isCagePreviewKey } = await load('cage-volumes');
const { cagesAwaited, cagesBeforeCommand, isObjectVisible, applyObjectVisibility, formlessSaid } = await load('object-visibility');
const { isSDFOperator } = await load('sdf-scope');
const { copiedModels, DEFAULT_SCATTER } = await load('scatter');
const { createProgressiveSDF } = await load('progressive-sdf');
const { createModifiers } = await load('modifiers');
const { dropToFloor, notDropped } = await load('floor');
const { alignObjects } = await load('alignment');
const { parentOf, withDescendants } = await load('hierarchy');
const { isSDF, normalizeSDF, sdfSeed, DEFAULT_SDF } = await load('sdf');
const { contourGeometry, contourPolygons, DEFAULT_CONTOUR } = await load('contour');
const { reliefGeometry, DEFAULT_RELIEF } = await load('relief');
const { primitiveBounds } = await load('sdf-primitives');
const { isModifier } = await load('modifier-objects');
const { isLocator } = await load('locator');
const { instanceModels, isInstance } = await load('instances');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const adapterJS = js(mainSource.slice(mainSource.indexOf('  async function withCurrentGeometry('), mainSource.indexOf('  function setSceneBusy(')));
// (Align's own call of that wait, main-tools.ts: which rows it gives, and which it says it reads.)
const alignCall = /withGeometry: (action => \{ void withCurrentGeometry\('Align',[^\n]*?\); \})/.exec(readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8'))?.[1];
assert.ok(alignCall, 'main-tools.ts still gives Align its wait in one line');
const arrangeSource = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
const floorJS = js(arrangeSource.slice(arrangeSource.indexOf('  floorButton.onclick ='), arrangeSource.indexOf('\n  return {', arrangeSource.indexOf('  floorButton.onclick ='))));

// (Contour and Emboss, both methods, as main-create.ts has them, their boxes left out.)
const createSource = readFileSync(new URL('../src/main-create.ts', import.meta.url), 'utf8'), outlineStart = createSource.indexOf('  // Contour: the selection\'s outline on the workplane');
const outlinesJS = js(createSource.slice(outlineStart, createSource.indexOf('  const reliefDialog =', outlineStart)));

/** A Cage named `name`, the Rounded box, at x `at` (millimetres), Blend 0. */
function cage(name = 'Cage 1', at = 0) {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.position.x = at; mesh.updateMatrixWorld();
  return mesh;
}
/** A linked copy of `source` (an instance, its source picked) named `name`, at x `at`. */
function copyOf(source, name, at) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  mesh.name = name; mesh.userData = { kind: 'instance', parentId: null, instanceSourceId: source.uuid }; mesh.position.x = at; mesh.updateMatrixWorld();
  return mesh;
}
/** `mesh`'s lower points moved 10 mm down, as a drag leaves its record. */
const lowered = mesh => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[1] < 0 ? [point[0], point[1] - .4, point[2]] : point), freeform: true };
};
/** `mesh`'s points on its +x side moved 10 mm out, as a drag leaves its record: its outline on the workplane is wider. */
const widened = mesh => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[0] > 0 ? [point[0] + .4, point[1], point[2]] : point), freeform: true };
};
/** The cage helper making grids, its settled ones held until `open()`; in `trouble`, failing every grid as the helper's
 * trouble. `asked`: how many grids it was asked for. After a `shut()` those asked for since are held until the next
 * `open()`, and what it gives lets the ones before go, and ends once they are made. */
function gated() {
  let open, gate, making;
  const shut = () => {
    const first = open, made = making;
    making = []; gate = new Promise(resolve => { open = resolve; });
    return async () => { first(); await Promise.all(made); await flush(); };
  };
  shut();
  const helper = { trouble: false, asked: 0, open: () => open(), shut };
  helper.maker = { build: (model, pixel = 0, ask) => {
    helper.asked++;
    if (helper.trouble) return Promise.reject(cageHelperTrouble('The cage helper stopped.'));
    if (pixel > 0) return builder.build(model, pixel, ask);
    const made = gate.then(() => builder.build(model, pixel, ask));
    making.push(made); return made;
  } };
  return helper;
}
/** The lowest point of `mesh`'s own grid's surface, in the world, in millimetres. */
const lowest = mesh => cageOwnGrid(mesh).bounds[1] + mesh.position.y;
/** Whether `work` ends within `ms`: 'ended', or 'still waiting', so that a wait nothing stops fails with words (awaited,
 * it would hang the suite). */
const ends = (work, ms = 20_000) => {
  let timer;
  return Promise.race([work.then(() => 'ended'), new Promise(resolve => { timer = setTimeout(() => resolve('still waiting'), ms); })]).finally(() => clearTimeout(timer));
};

/** The page beside `objects`: their Cages' grids made and shown, the scene meshed by the display, then the cage helper
 * `helper`'s and `before()` run (a move, as a drag leaves it). Then a command, as the page runs it: Drop to Floor pressed
 * with `selected`; or, with `align` given, Align of those targets through main.ts withCurrentGeometry by main-tools.ts's
 * own call (its targets are the selection as it stands, hidden rows too); or, `align` a function, what it runs, given that
 * wait and the footer. What it said (`lines`, `status`), Escape
 * (`escape`), its end (`done`), `shows(mesh)`: the lowest point of what `mesh` shows once every grid has come and the
 * display has meshed anew, in millimetres above the workplane; and `close()`, the display put away. `helper.runner`: the
 * mesher's helper workers, if a test holds them; `helper.gpu`: the usual display, every SDF shape drawn on the GPU and
 * none meshed until a command needs it, but those that a linked copy shows or a Scatter covers (main.ts
 * meshlessModels); `helper.back`: how the page puts back a level that could not be made. As a grid comes, or is
 * refused, the display meshes the scene anew, as the page does; while `helper.dragging`, as it does as something moves:
 * in the usual display, whose GPU shows what moves, nothing. `before` is given the display, and that look. */
async function pressed(helper, objects, selected, before = () => {}, align) {
  clearCageGrids(); setCageGridMaker(builder);
  const cages = objects.filter(isCage);
  applyObjectVisibility(objects);
  await cagesSettled(cages); cages.forEach(cageShown); applyObjectVisibility(objects);
  const display = createProgressiveSDF({}, objects, () => {}, helper.runner ?? helperRunner, () => {}), meshes = createModifiers(objects, () => {}, display.geometry, display.sharedEvaluation);
  if (helper.gpu) display.setDrawn(() => { const copied = copiedModels(objects); return new Set(objects.filter(mesh => isSDF(mesh) && !copied.has(mesh))); });
  display.update(false); await display.whenIdle(); meshes.update();
  const look = () => { display.update(!!helper.dragging, !!helper.dragging && !!helper.gpu); meshes.update(); };
  setCageGridMaker(helper.maker, look, helper.back);
  try { await before(display, look); } catch (error) { display.dispose(); throw error; }
  const lines = [], status = { textContent: '' }, floorButton = {};
  const report = line => { status.textContent = line; lines.push(line); };
  const workplane = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
  const page = new Function('sdf', 'selected', 'workplane', 'meshModifiers', 'report', 'setSceneBusy', 'objects', 'withDescendants', 'cagesBeforeCommand', 'document',
    `let geometryCommand = null, sceneBusy = false, busyRevision = 0; ${adapterJS}; return { withCurrentGeometry, stop: () => geometryCommand?.abort() };`)(
    display, selected, workplane, meshes, report, () => {}, objects, withDescendants, cagesBeforeCommand, { querySelector: () => status });
  let pending;
  if (typeof align === 'function') align((...asked) => pending = page.withCurrentGeometry(...asked), report);
  else if (align) {
    // (main-tools.ts's own call, and alignment-controls.ts's own action.)
    const withGeometry = new Function('withCurrentGeometry', 'getSelected', 'withDescendants', 'objects', `return ${alignCall};`)(
      (...asked) => pending = page.withCurrentGeometry(...asked), () => selected, withDescendants, objects);
    withGeometry(() => {
      const moved = alignObjects(selected, objects, 'y', 'min');
      report(moved ? 'Aligned Y minimum bounds.' : 'The selection is already aligned.');
    });
  } else {
    const dependencies = { floorButton, withCurrentGeometry: (...asked) => pending = page.withCurrentGeometry(...asked), isInteracting: () => false, objects,
      getSelected: () => selected, parentOf, beginEdit() {}, dropToFloor, notDropped, workplane, commitEdit() {}, tools: { sync() {} }, syncPalette() {},
      selection: { invalidateSurfaceHover() {} }, alignWorkplaneGrid() {}, setGrid() {}, status, withDescendants, isObjectVisible,
      getPolygonEditor: () => null, getCurveEditor: () => null, getLatticeHandles: () => null, getPivotEditor: () => null };
    new Function(...Object.keys(dependencies), floorJS)(...Object.values(dependencies));
    floorButton.onclick();
  }
  const shows = async mesh => {
    await cagesSettled(cages); cages.forEach(cageShown);
    display.update(false); await display.whenIdle(); meshes.update();
    const at = mesh.geometry.getAttribute('position'), point = new THREE.Vector3();
    mesh.updateMatrixWorld(true);
    let low = Infinity;
    for (let i = 0; i < (at?.count ?? 0); i++) low = Math.min(low, point.fromBufferAttribute(at, i).applyMatrix4(mesh.matrixWorld).y);
    return low;
  };
  return { lines, status, escape: page.stop, done: pending, shows, close: () => display.dispose() };
}
/** Cage 1 at the middle, selected, and Drop to Floor pressed (`pressed`). */
const dropped = (helper, before = () => {}) => { const one = cage(); return pressed(helper, [one], [one], () => before(one)).then(press => ({ ...press, one })); };
const waiting = 'Drop to Floor · Waiting for Cage 1\'s form · Escape cancels', put = 'Dropped 1 object branch onto the workplane';

test('Drop to Floor on a Cage whose lowest points were just moved down waits for its newest grid, and puts that on the workplane; Escape stops the wait', async () => {
  {
    const helper = gated(), press = await dropped(helper, lowered);
    try {
      await flush();
      assert.equal(press.lines.at(-1), waiting);
      assert.equal(press.one.position.y, 0, 'not moved while it waits');
    } finally { helper.open(); await press.done; press.close(); }
    assert.equal(press.status.textContent, put);
    assert.ok(Math.abs(lowest(press.one)) < .05, `its newest lowest point on the workplane (${lowest(press.one).toFixed(2)} mm)`);
  }
  // Escape while it waits: said as the other commands say it, and nothing moves. (Bounded: an Escape that stopped
  // nothing would leave the wait to the test's end.)
  {
    const helper = gated(), press = await dropped(helper, lowered);
    try {
      await flush();
      press.escape();
      assert.equal(await ends(press.done), 'ended', 'Escape ends the wait');
    } finally { helper.open(); await press.done; press.close(); }
    assert.equal(press.status.textContent, 'Drop to Floor cancelled · nothing changed');
    assert.equal(press.one.position.y, 0, 'not moved');
  }
});

test('the Cage\'s form come, Drop to Floor says that it waits for the current geometry, and Escape stops that wait in the same words', async () => {
  // (The mesher's helper workers held from the move on: the display goes on meshing the form for the command.)
  const helper = gated();
  let mesh = () => {}, held = Promise.resolve();
  helper.runner = { run: (job, key) => held.then(() => helperRunner.run(job, key)), cancel() {} };
  const press = await dropped(helper, one => { lowered(one); held = new Promise(resolve => { mesh = resolve; }); });
  const seen = {};
  try {
    await flush();
    seen.waiting = press.lines.at(-1);
    helper.open();
    for (let i = 0; i < 400 && press.lines.at(-1) === seen.waiting; i++) await new Promise(resolve => setTimeout(resolve, 5));
    seen.come = press.lines.at(-1);
    press.escape();
    seen.ended = await ends(press.done);
  } finally { helper.open(); mesh(); await press.done; await cagesSettled([press.one]); press.close(); }
  assert.deepEqual({ ...seen, said: press.status.textContent, moved: press.one.position.y !== 0 },
    { waiting, come: 'Drop to Floor · Waiting for current geometry · Escape cancels', ended: 'ended', said: 'Drop to Floor cancelled · nothing changed', moved: false });
});

test('Drop to Floor on a Cage the cage helper could not make anew just now puts it down as drawn, and says so; a linked copy of such a Cage too', async () => {
  const helper = gated();
  helper.trouble = true;
  const press = await dropped(helper, async one => {
    lowered(one);
    assert.deepEqual((await cagesSettled([one])).map(left => left.drawn), [true]);
  });
  await press.done; press.close();
  assert.equal(press.status.textContent, `${put} · Cage 1 is taken as drawn: its newest form could not be made just now (The cage helper stopped.)`);
  // (As drawn: its grid before, 15.1 mm below its middle, on the workplane.)
  assert.ok(Math.abs(cageShown(press.one).built.bounds[1] + press.one.position.y) < .05, `as drawn, on the workplane (${press.one.position.y.toFixed(2)} mm up)`);
  // A linked copy of such a Cage, selected alone: put down as its Cage is drawn, and the Cage named. (Before the wait
  // took in the Cage a copy shows, the copy was put down so with nothing said.)
  const again = gated();
  again.trouble = true;
  const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 60);
  const pressing = await pressed(again, [one, copy], [copy], async () => {
    lowered(one);
    assert.deepEqual((await cagesSettled([one])).map(left => left.drawn), [true]);
  });
  await pressing.done; pressing.close();
  assert.equal(pressing.status.textContent, `${put} · Cage 1 is taken as drawn: its newest form could not be made just now (The cage helper stopped.)`);
  assert.ok(Math.abs(cageShown(one).built.bounds[1] + copy.position.y) < .05, `the copy as its Cage is drawn, on the workplane (${copy.position.y.toFixed(2)} mm up)`);
});

// "Taken as drawn" was not so in the usual display after a drag. It meshes nothing while points are dragged, so its copy
// of the Cage (cage-volumes.ts cageCopied) had seen none of the drag's previews, and in the helper's trouble it went on
// showing the form from before the drag: Drop to Floor left the Cage 9 mm below the workplane, and Contour outlined the
// older form, each saying "taken as drawn" (found on 24 December, by driving the drag as the page does; so on main too,
// since a Cage in the helper's trouble was first taken so). Now, in that trouble, the copy shows what the Cage goes on
// showing. Seen failing before the change: the usual display's four. Wrong cures, each run and failing here: the copy
// shown it, but the display not looking again as the trouble comes (with a linked copy on show, for which the Cage is
// meshed already); and the copy shown it only where it shows nothing of its own.
test('in the cage helper\'s trouble a command takes a Cage just dragged as it is drawn: the pose let go, not the form from before the drag', async () => {
  const seen = {}, wanted = {}, said = 'Cage 1 is taken as drawn: its newest form could not be made just now (The cage helper stopped.)';
  for (const gpu of [true, false]) for (const copied of [false, true]) for (const method of ['floor', 'contour']) {
    const one = cage(), objects = [one, ...copied ? [copyOf(one, 'Copy', 120)] : []], helper = Object.assign(gated(), { gpu });
    const drag = async (_, look) => {
      helper.dragging = true; startCageDrag(one, .01);
      (method === 'floor' ? lowered : widened)(one);
      // (The usual display looks at what it draws in each frame; the other through its copies.)
      for (let i = 0; i < 400 && !isCagePreviewKey(cageShown(one).key); i++) { look(); await flush(); }
      helper.trouble = true; helper.dragging = false; endCageDrag(one); look(); await flush();
    };
    const press = method === 'floor' ? await pressed(helper, objects, [one], drag) : await outlined(helper, method, objects, [one], drag);
    await press.done;
    const { key, built } = cageShown(one), name = `${gpu ? 'usual' : 'meshes'}, ${copied ? 'a linked copy, ' : ''}${method}`;
    // (`off`: how far off what is on screen the command was, in millimetres: the lowest point from the workplane, or the outline's width.)
    const off = method === 'floor' ? built.bounds[1] + one.position.y : widths(press.made)[0] - (built.bounds[3] - built.bounds[0]);
    seen[name] = { preview: isCagePreviewKey(key), said: press.status.textContent, off: Math.abs(off) < 1.5 ? 'as drawn' : off.toFixed(1) }; press.close();
    wanted[name] = { preview: true, said: `${method === 'floor' ? put : 'Contour · Outline of 1 object on the workplane'} · ${said}`, off: 'as drawn' };
  }
  assert.deepEqual(seen, wanted);
});

// Nor does a linked copy on screen ever go back to an older form than it has shown (the last look at pull request #14, 24
// December; in both displays):
//   - Cage 1 hidden by its eye, Copy, a linked copy of it, on show. Nothing looks at a hidden Cage but the display's copy
//     of it, so what Cage 1 "goes on showing" in the helper's trouble was the form from before it was hidden: changed
//     twice (its Detail or Junction blend, which can be set while it is hidden), the helper in trouble the second time,
//     what Copy showed went back to before both. Now a form that the display's copy shows is shown to the Cage too; so
//     it is there for a copy that the display makes anew, while the second change's form is on its way and a shape is
//     added.
//   - Cage 1 hidden or on show, the second change made before the first's form has come, the display still at work (on
//     Ball, which another copy shows): the first's form is then shown by the display's copy, while Cage 1 has moved on.
//     Cage 1 is shown it too, and so it stays, in that trouble as where the second's form is on its way and a shape is
//     added (found by the random scenes, and by the second and third looks at the pull request).
//   - But Cage 1 changed and then dragged, all while the display is at work: the first's form comes to the display's copy
//     after the drag is let go. Cage 1 is ahead of it, and stays as it was dragged (`and Cage 1`).
//   - Cage 1 on show, dragged and let go in the helper's trouble; then a Junction blend typed, its form on its way. What
//     the display's copy was shown in the trouble it keeps as the last it showed. Hidden just as it was let go of, Cage 1
//     is shown by Copy so too, though the display's copy of it is a new one then.
//   - Cage 1 on show, dragged and let go, no trouble, and before its settled form comes a shape added: the display makes
//     its copies of the scene anew, and a new one, which had shown nothing, showed the form from before the drag again
//     (so on the live site too). It shows what Cage 1 shows. (In the usual display Copy is not meshed during a drag.)
// Seen failing before the change: Cage 1 changed twice, the helper in trouble the second time, hidden or on show, at once
// or not; and a shape added after a drag. The other cases hold against the wrong cures.
// Wrong cures, each run and failing here: the Cage not shown what its copy shows; shown it only while it still wants that
// form; shown it also where it is ahead of its copy; a new copy shown the last settled form; and what a copy was shown in
// the trouble not kept as the last it showed.
test('a linked copy on screen never goes back to an older form than it has shown, though the cage helper is in trouble over the newest', async () => {
  const { sphere } = await import('./slice-kit.mjs');
  const seen = {}, wanted = {}, said = 'Cage 1 is taken as drawn: its newest form could not be made just now (The cage helper stopped.)';
  for (const gpu of [true, false]) for (const how of ['hidden', 'hidden, then a shape added', 'hidden, changed twice at once', 'hidden, changed twice at once, then a shape added',
    'on show, changed twice at once', 'on show, changed twice at once, then a shape added', 'changed, and dragged at once', 'dragged', 'dragged, and hidden as it is let go', 'dragged, then a shape added']) {
    const one = cage(), copy = copyOf(one, 'Copy', 120), ball = born(sphere, 'Ball', 240), second = copyOf(ball, 'Copy of Ball', 360), hidden = how.startsWith('hidden');
    const objects = [one, copy, ball, second], helper = Object.assign(gated(), { gpu }), lows = [];
    let mesh = () => {}, held = Promise.resolve(); helper.runner = { run: (job, key) => held.then(() => helperRunner.run(job, key)), cancel() {} };
    if (hidden) one.userData.hidden = true;
    const adds = how.endsWith('then a shape added'), twice = how.includes('changed twice at once'), on = how === 'changed, and dragged at once', hides = how.endsWith('hidden as it is let go');
    if (hidden && !twice) helper.open();
    const press = await pressed(helper, objects, [copy], async (display, meshed) => {
      // (The usual display looks at a Cage on show each time it draws; the other through its copies alone.)
      const look = () => { meshed(); if (gpu && one.visible) cageShown(one); };
      /** The lowest point of what Copy shows, once the display is still, to the millimetre. */
      const low = async () => {
        for (let i = 0; i < 3; i++) { await flush(); await display.whenIdle(); look(); }
        lows.push(Math.round(new THREE.Box3().setFromBufferAttribute(copy.geometry.getAttribute('position')).min.y));
      };
      const blended = blend => { one.userData.cage = { ...one.userData.cage, blend }; look(); };
      const added = () => { objects.push(born(sphere, 'Ball 2', 480)); applyObjectVisibility(objects); look(); };
      await low();
      if (hidden && !twice) {
        lowered(one); look(); await cagesSettled([one]); await low();
        helper.trouble = !adds; helper.shut(); blended(.1); await flush(); if (adds) added();
        await low();
      } else if (twice || on) {
        held = new Promise(resolve => { mesh = resolve; });
        ball.userData.sdf = { ...ball.userData.sdf, radius: 9 }; (on ? widened : lowered)(one); look(); await flush();
        const first = helper.shut();
        if (on) {
          helper.dragging = true; startCageDrag(one, .01); lowered(one);
          for (let i = 0; i < 400 && !isCagePreviewKey(cageShown(one).key); i++) { look(); await flush(); }
          helper.dragging = false; endCageDrag(one); look(); await flush();
        } else { helper.trouble = !adds; blended(.1); await flush(); }
        await first(); mesh(); await low(); if (adds) { added(); await low(); }
        // (And Cage 1 itself, on show.)
        if (!hidden) lows.push(`and Cage 1 ${Math.round(cageShown(one).built.bounds[1])}`);
      } else {
        helper.dragging = true; startCageDrag(one, .01); lowered(one);
        for (let i = 0; i < 400 && !isCagePreviewKey(cageShown(one).key); i++) { look(); await flush(); }
        helper.trouble = !adds; helper.dragging = false; endCageDrag(one);
        if (hides) { one.userData.hidden = true; applyObjectVisibility(objects); }
        look(); await low();
        if (adds) added(); else if (!hides) { helper.trouble = false; blended(.1); }
        await low();
      }
      if (hidden || hides) { one.userData.hidden = false; applyObjectVisibility(objects); look(); await low(); }
    });
    helper.open(); await press.done;
    const name = `${gpu ? 'usual' : 'meshes'}, ${how}`;
    seen[name] = { lows, said: press.status.textContent, onFloor: Math.abs(await press.shows(copy)) < .05 }; press.close();
    wanted[name] = { lows: on ? [-15, -15, 'and Cage 1 -24'] : twice ? [-15, -24, ...adds ? [-24] : [], hidden ? -24 : 'and Cage 1 -24'] : hidden || hides ? [-15, -24, -24, -24] : [-15, gpu && adds ? -15 : -24, -24],
      said: !adds && (twice || hides || hidden) ? `${put} · ${said}` : put, onFloor: true };
  }
  assert.deepEqual(seen, wanted);
});

test('Drop to Floor of a Cage whose grid has come waits for nothing, and says nothing more', async () => {
  const helper = gated(), press = await dropped(helper);
  await press.done; press.close();
  assert.ok(!press.lines.some(line => line.includes('Waiting for Cage 1')), press.lines.join('\n'));
  assert.equal(press.status.textContent, put);
  assert.ok(Math.abs(lowest(press.one)) < .05);
});

test('Drop to Floor of a Cage with no form says why nothing went down, not that it is hidden', async () => {
  // (Seen failing before the change of 24 December: "Nothing to put down: the selection is hidden" of a Cage on show. A
  // hidden one is still said to be hidden.)
  const builds = { refused: () => { throw new Error('The points fold over.'); }, trouble: () => Promise.reject(cageHelperTrouble('The cage helper stopped.')) };
  const seen = {};
  for (const [why, build] of Object.entries(builds)) for (const hidden of [false, true]) {
    const one = cage(), objects = [], press = await pressed({ gpu: true, maker: { build } }, objects, [one], () => {
      if (hidden) one.userData.hidden = true;
      objects.push(one); applyObjectVisibility(objects);
    });
    await press.done; press.close();
    seen[`${why}${hidden ? ', hidden' : ''}`] = press.status.textContent;
  }
  assert.deepEqual(seen, { refused: 'Nothing to put down: Cage 1\'s form could not be made, and a shape with no form takes no part', 'refused, hidden': 'Nothing to put down: the selection is hidden',
    trouble: 'Nothing to put down: the cage helper could not make Cage 1\'s form just now', 'trouble, hidden': 'Nothing to put down: the selection is hidden' });
});

test('with a linked copy of a Cage with no form on show, a command on another shape goes ahead; and one on the copy alone says why nothing came of it', async () => {
  // Cage 1, just added, its form refused, or not made for the helper's trouble, or still on its way; Copy, a linked copy
  // of it; and Ball. The Cage takes no part, and is in no group of the display's: taken for the hidden source of a copy,
  // it was meshed in a job of its own, which failed, and every command on Ball with it ("Drop to Floor: SDF: The volume
  // source has no finite surface."; the review of the joined branch's mends, 24 December: so it was on the live site
  // too, in both displays, seen failing before the change). Wrong cures, each run and failing here: only one of the
  // mesher's two looks at a copy's sources mended, whichever; a Cage passed over only once its form was refused.
  const { sphere } = await import('./slice-kit.mjs');
  const builds = { refused: () => { throw new Error('The points fold over.'); }, trouble: () => Promise.reject(cageHelperTrouble('The cage helper stopped.')), coming: () => new Promise(() => {}) };
  const seen = {}, wanted = {}, whys = { refused: 'Cage 1\'s form could not be made, and a shape with no form takes no part', trouble: 'the cage helper could not make Cage 1\'s form just now' };
  for (const [why, build] of Object.entries(builds)) for (const gpu of [true, false]) {
    const scene = () => {
      const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 0), ball = born(sphere, 'Ball', 60), objects = [ball];
      copy.userData.shading = 'white'; // (As the page's next frame leaves a copy: shaded as its source is.)
      return { ball, one, copy, objects, add() { objects.push(one, copy); applyObjectVisibility(objects); } };
    };
    const name = `${why}, ${gpu ? 'usual' : 'meshes'}`, first = scene(), press = await pressed({ gpu, maker: { build } }, first.objects, [first.ball], first.add);
    seen[name] = { ended: await ends(press.done), said: press.status.textContent, y: first.ball.position.y.toFixed(1) }; press.close();
    wanted[name] = { ended: 'ended', said: put, y: '12.0' };
    if (why === 'coming') continue;
    // The Cage hidden by its eye, and its copy selected with Ball: the command asks for what the copy shows itself.
    const hid = scene(); hid.one.userData.hidden = true;
    const both = await pressed({ gpu, maker: { build } }, hid.objects, [hid.copy, hid.ball], hid.add);
    await both.done; both.close();
    seen[name].hidden = [both.status.textContent, hid.ball.position.y.toFixed(1)]; wanted[name].hidden = [put, '12.0'];
    // The copy hidden by its own eye: said to be hidden, and no more of the Cage it would show.
    const shut = scene(); shut.copy.userData.hidden = true;
    const closed = await pressed({ gpu, maker: { build } }, shut.objects, [shut.copy], shut.add);
    await closed.done; closed.close();
    seen[name].shut = closed.status.textContent; wanted[name].shut = 'Nothing to put down: the selection is hidden';
    // The copy alone selected: why nothing came of it, as of the Cage itself. (Drop to Floor said that the selection
    // shows no surface, and Contour and Emboss that a shape wholly inside another has none.)
    const second = scene(), floor = await pressed({ gpu, maker: { build } }, second.objects, [second.copy], second.add);
    await floor.done; floor.close();
    seen[name].copy = [floor.status.textContent]; wanted[name].copy = [`Nothing to put down: ${whys[why]}`];
    for (const [method, label] of Object.entries(methods)) {
      const third = scene(), outline = await outlined({ gpu, maker: { build } }, method, third.objects, [third.copy], third.add);
      await outline.done; outline.close();
      seen[name].copy.push(outline.status.textContent); wanted[name].copy.push(`${label}: ${whys[why]}`);
    }
  }
  assert.deepEqual(seen, wanted);
});

test('a Cage that had a form and whose newest pose is refused is drawn no longer, nor is a linked copy of it, and a command on the copy says why', async () => {
  // Cage 1 and Copy, a linked copy of it, meshed and on show; then a pose of Cage 1's that the engine refuses. It takes
  // no part from then on, but it kept its last surface wherever it had been meshed: in the usual display for a linked
  // copy, drawn as meshes always. Both stayed on screen as they had been, and a command on Copy took that surface
  // ("Contour · Outline of 1 object on the workplane"), while the footer said that Cage 1 takes no part (the browser walk
  // of 24 December; so it was on the live site too). Seen failing before the change, in both displays. Its pose taken
  // back, as an Undo leaves its record, both are drawn again. Wrong cures, each run and failing here: its surface no
  // longer kept, but not given out, or the other way about; a hidden Cage that the copy shows left out of the cure; and
  // the words asked of the Cage by its own eye, though the copy shows it.
  const { sphere } = await import('./slice-kit.mjs');
  const corners = mesh => mesh.geometry.getAttribute('position')?.count ?? 0, why = 'Cage 1\'s form could not be made, and a shape with no form takes no part';
  const seen = {}, wanted = {};
  for (const gpu of [true, false]) for (const hidden of [false, true]) {
    const scene = () => {
      const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 0), ball = born(sphere, 'Ball', 60), group = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
      group.name = 'Pair'; group.userData = { kind: 'null', parentId: null }; one.userData.parentId = group.uuid; ball.userData.parentId = group.uuid;
      const pair = copyOf(group, 'Copy of Pair', 200); for (const made of [copy, pair]) made.userData.shading = 'white';
      if (hidden) one.userData.hidden = true; // (Its eye closed: Copy shows it all the same.)
      return { ball, one, copy, pair, objects: [group, one, ball, copy, pair] };
    };
    const refusing = () => { const helper = { gpu, refuse: false }; helper.maker = { build: (...asked) => { if (helper.refuse) throw new Error('The points fold over.'); return builder.build(...asked); } }; return helper; };
    /** Cage 1's points moved to a pose that is refused, and the display's looks until it is still. */
    const refused = (helper, one) => async (display, look) => {
      helper.refuse = true; const before = one.userData.cage; lowered(one); look();
      for (let i = 0; i < 3; i++) { await flush(); await display.whenIdle(); look(); }
      return before;
    };
    const name = `${gpu ? 'usual' : 'meshes'}${hidden ? ', Cage 1 hidden' : ''}`, first = scene(), helper = refusing(), drawn = {};
    const { ball, one, copy, pair } = first;
    const press = await pressed(helper, first.objects, [ball], async (display, look) => {
      drawn.before = [one, copy, pair].map(mesh => corners(mesh) > 0);
      const all = corners(pair), pose = await refused(helper, one)(display, look);
      // (The copy of the two shows the ball alone.)
      drawn.refused = [corners(one) > 0, corners(copy) > 0, corners(pair) > 0 && corners(pair) < all];
      helper.refuse = false; one.userData.cage = pose; look(); await flush(); await display.whenIdle(); look();
      drawn.back = [corners(one) > 0, corners(copy) > 0, corners(pair) === all];
    });
    await press.done; press.close();
    // (Hidden, Cage 1 keeps a surface where the copies had it meshed; nobody sees it, and what the copies show is theirs.)
    seen[name] = drawn; wanted[name] = { before: [true, true, true], refused: [false, false, true], back: [true, true, true] };
    const second = scene(), again = refusing(), floor = await pressed(again, second.objects, [second.copy], refused(again, second.one));
    await floor.done; floor.close();
    seen[name].said = [floor.status.textContent]; wanted[name].said = [`Nothing to put down: ${why}`];
    for (const [method, label] of Object.entries(methods)) {
      const third = scene(), helper = refusing(), outline = await outlined(helper, method, third.objects, [third.copy], refused(helper, third.one));
      await outline.done; outline.close();
      seen[name].said.push(outline.status.textContent); wanted[name].said.push(`${label}: ${why}`);
    }
  }
  assert.deepEqual(seen, wanted);
});

test('Drop to Floor on a linked copy of a Cage whose lowest points were just moved down waits for the Cage\'s newest grid, and puts what the copy then shows on the workplane', async () => {
  // What each press said while the gate was shut, and after; where the copy's lowest point stood once every grid had come
  // (`lows`, in millimetres above the workplane: said if a copy is not on it).
  const { group } = await import('./slice-kit.mjs');
  const seen = {}, lows = {};
  const press = async (name, scene) => {
    const helper = gated(), { objects, one, selected } = scene(), pressing = await pressed(helper, objects, selected, () => lowered(one));
    try {
      await flush();
      seen[name] = { waited: pressing.lines.at(-1), moved: selected[0].position.y !== 0 };
    } finally { helper.open(); await pressing.done; }
    try {
      lows[name] = (await pressing.shows(selected[0])).toFixed(2);
      seen[name].said = pressing.status.textContent; seen[name].onFloor = Math.abs(lows[name]) < .05;
    } finally { pressing.close(); }
  };
  // Copy, a linked copy of Cage 1 beside it, selected alone.
  await press('copy', () => { const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 60); return { objects: [one, copy], one, selected: [copy] }; });
  // A copy made by the Instance button: it stands beneath the Cage in the Scene list, and shows its parent's form.
  await press('copyBeneath', () => {
    const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 60);
    copy.userData = { kind: 'instance', parentId: one.uuid };
    return { objects: [one, copy], one, selected: [copy] };
  });
  // A copy of that copy: it shows the Cage's form through it.
  await press('copyOfCopy', () => {
    const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 0), second = copyOf(copy, 'Copy 2', 60);
    return { objects: [one, copy, second], one, selected: [second] };
  });
  // A copy of a group that holds the Cage: it shows the group's shapes.
  await press('copyOfGroup', () => {
    const one = cage('Cage 1', -60), pot = group('Pot', [one]), copy = copyOf(pot, 'Copy', 60);
    return { objects: [pot, one, copy], one, selected: [copy] };
  });
  // The Cage hidden, its copy on show: the copy shows the Cage's form all the same.
  await press('hiddenCage', () => {
    const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 60);
    one.userData.hidden = true;
    return { objects: [one, copy], one, selected: [copy] };
  });
  const waitedFor = { waited: waiting, moved: false, said: put, onFloor: true };
  assert.deepEqual(seen, { copy: waitedFor, copyBeneath: waitedFor, copyOfCopy: waitedFor, copyOfGroup: waitedFor, hiddenCage: waitedFor }, `each copy's lowest point once every grid had come, in millimetres: ${JSON.stringify(lows)}`);
});

test('Align of a group that holds a Cage whose lowest points were just moved down waits for the Cage\'s newest grid, and aligns what the group then shows', async () => {
  // Pot, a group holding Cage 1, and Ball beside it, both selected.
  const { sphere, group } = await import('./slice-kit.mjs');
  const helper = gated(), one = cage('Cage 1', -60), pot = group('Pot', [one]), ball = sphere(40, 'Ball', 12);
  ball.userData.sdf.blend = 0; ball.updateMatrixWorld();
  const press = await pressed(helper, [pot, one, ball], [pot, ball], () => lowered(one), true);
  let waited, moved, apart;
  try { await flush(); waited = press.lines.at(-1); moved = one.position.y !== 0 || ball.position.y !== 0; } finally { helper.open(); await press.done; }
  // (`apart`: the lowest point of what Cage 1 shows above Ball's, once every grid has come, in millimetres.)
  try { apart = await press.shows(one) - await press.shows(ball); } finally { press.close(); }
  assert.deepEqual({ waited, moved, said: press.status.textContent, level: Math.abs(apart) < .05 },
    { waited: 'Align · Waiting for Cage 1\'s form · Escape cancels', moved: false, said: 'Aligned Y minimum bounds.', level: true },
    `Cage 1's lowest point stands ${apart.toFixed(2)} mm above Ball's`);
});

/** Contour, Emboss by its height map or Emboss by squashing (`method`: 'contour', 'heightmap', 'squash') of `selected`
 * among `objects`, as main-create.ts runs it through the page's wait (`pressed`). `made`: the outlines and reliefs it
 * registered, a squashed one's blocks. */
async function outlined(helper, method, objects, selected, before) {
  const made = [], workplane = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
  const press = await pressed(helper, objects, selected, before, (withCurrentGeometry, report) => {
    const dependencies = { THREE, withDescendants, getSelected: () => selected, objects, isModifier, isLocator, isSDF, isInstance, instanceModels, formlessSaid, isSDFOperator, report, withCurrentGeometry, workplane,
      contourGeometry, contourPolygons, reliefGeometry, normalizeSDF, modelMaterial: () => new THREE.MeshMatcapMaterial(), getActiveShading: () => 'white', beginEdit() {}, commitEdit() {},
      registerObject(mesh, _frame, name) { mesh.name = name; made.push(mesh); }, selection: { select() {} }, modifiers: { update() {} },
      addPolygon(contour, frame) {
        const block = new THREE.Mesh(sdfSeed());
        block.userData = { kind: 'sdf-polygon', sdf: { ...DEFAULT_SDF, contour } }; block.position.copy(frame.position);
        made.push(block); return block;
      },
      clipboardEntries: () => [], placeCopies: () => [], applyTransform() {}, captureTransform() {}, reparent() {}, createContourDialog: () => ({}) };
    const { createContour, createRelief } = new Function(...Object.keys(dependencies), `${outlinesJS}; return { createContour, createRelief };`)(...Object.values(dependencies));
    if (method === 'contour') createContour({ ...DEFAULT_CONTOUR, detail: 60 }); else createRelief({ ...DEFAULT_RELIEF, detail: 60, method });
  });
  return { ...press, made };
}
/** The widths, in millimetres, of what `outlined` made: of each outline or relief, or of a squashed one's blocks. */
const widths = made => made.map(mesh => {
  const box = mesh.userData.sdf ? primitiveBounds(mesh.userData.kind, mesh.userData.sdf) : new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute('position'));
  return Math.round((box.max.x - box.min.x) * 10) / 10;
});
const methods = { contour: 'Contour', heightmap: 'Emboss', squash: 'Emboss' };

test('Contour and Emboss of a group that holds a Cage whose points were just moved wait for the Cage\'s newest grid, and outline that', async () => {
  const { group } = await import('./slice-kit.mjs');
  const seen = {}, wanted = {};
  for (const [method, label] of Object.entries(methods)) {
    // As it comes out with every form come; and with the Cage's newest still to come at the press.
    const scene = () => { const one = cage('Cage 1'), pot = group('Pot', [one]); return { one, pot, objects: [pot, one] }; };
    const settled = scene(), open = gated(); open.open();
    const plain = await outlined(open, method, settled.objects, [settled.pot], async () => { widened(settled.one); await cagesSettled([settled.one]); cageShown(settled.one); });
    await plain.done; plain.close();
    const helper = gated(), { one, pot, objects } = scene(), press = await outlined(helper, method, objects, [pot], () => widened(one));
    try { await flush(); seen[method] = { waited: press.lines.at(-1), made: press.made.length }; } finally { helper.open(); await press.done; press.close(); }
    seen[method].widths = widths(press.made);
    wanted[method] = { waited: `${label} · Waiting for Cage 1's form · Escape cancels`, made: 0, widths: widths(plain.made) };
    assert.equal(plain.made.length, 1, `${method}: ${plain.status.textContent}`);
  }
  assert.deepEqual(seen, wanted);
});

test('in the usual display, which meshes no shape until a command needs it, Contour and Emboss take a Cage selected, alone or in a group beside a ball', async () => {
  const { sphere, group } = await import('./slice-kit.mjs');
  // Cage 1 alone; and Pot, a group that holds Ball, 24 mm across and 60 mm along from it, Cage 1, and Ball 2, hidden since
  // it was drawn (it keeps its mesh, where it had one), which takes no part.
  const scenes = {
    alone() { const one = cage('Cage 1'); return { objects: [one], selected: [one] }; },
    group() {
      const one = cage('Cage 1'), ball = sphere(60, 'Ball', 12), hid = sphere(-90, 'Ball 2', 12), pot = group('Pot', [ball, one, hid]);
      ball.userData.sdf.blend = hid.userData.sdf.blend = 0;
      const objects = [pot, ball, one, hid];
      return { objects, selected: [pot], before() { hid.userData.hidden = true; applyObjectVisibility(objects); } };
    },
  };
  // (Held to what each command makes with meshes drawn, where every shape has its mesh before the press.)
  const seen = {}, wanted = {}, said = {};
  for (const method of Object.keys(methods)) for (const [name, rows] of Object.entries(scenes)) for (const gpu of [false, true]) {
    const helper = gated(); helper.gpu = gpu; helper.open();
    const { objects, selected, before } = rows(), press = await outlined(helper, method, objects, selected, before);
    await press.done; press.close();
    (gpu ? seen : wanted)[`${method}, ${name}`] = { said: press.status.textContent, widths: widths(press.made) };
    if (!gpu) said[`${method}, ${name}`] = press.status.textContent;
  }
  assert.deepEqual(seen, wanted);
  assert.deepEqual(said, {
    'contour, alone': 'Contour · Outline of 1 object on the workplane', 'contour, group': 'Contour · Outline of 2 objects on the workplane',
    'heightmap, alone': 'Relief · 1 object on the workplane', 'heightmap, group': 'Relief · 2 objects on the workplane',
    'squash, alone': 'Emboss · Raised on a block of the outline · All parts stay editable SDF', 'squash, group': 'Emboss · Raised on a block of the outline · All parts stay editable SDF',
  });
});

test('a selection with nothing to outline is refused at once, and one whose shapes show no surface of their own says so', async () => {
  const { sphere, group } = await import('./slice-kit.mjs');
  // Pot, an empty group: refused with no wait begun. Pip, a ball wholly inside Ball, selected alone: the display meshes
  // the two as one form, and gives Pip no surface.
  const seen = {};
  for (const method of Object.keys(methods)) {
    const helper = gated(); helper.gpu = true; helper.open();
    const pot = group('Pot', []), empty = await outlined(helper, method, [pot], [pot]);
    await empty.done; empty.close();
    const ball = sphere(0, 'Ball', 30), pip = sphere(0, 'Pip', 5); ball.userData.sdf.blend = pip.userData.sdf.blend = 0;
    const inside = await outlined(helper, method, [ball, pip], [pip]);
    await inside.done; inside.close();
    // Cut, a ball set to Subtract, selected alone. And Cage 1, added a moment ago, whose form the engine refuses, or the
    // helper cannot make just now: that a shape wholly inside another has no surface was said of all three.
    const cut = sphere(20, 'Cut', 12); cut.userData.sdf = { ...cut.userData.sdf, blend: 0, operation: 'subtract' };
    const cutter = await outlined(helper, method, [sphere(0, 'Ball', 30), cut], [cut]);
    await cutter.done; cutter.close();
    // (Cut and Pip together: not a cutter's fault.)
    const both = [ball, pip, cut], mixed = await outlined(helper, method, both, [pip, cut]);
    await mixed.done; mixed.close();
    const formless = {};
    for (const [why, build] of Object.entries({ refused: () => { throw new Error('The points fold over.'); }, trouble: () => Promise.reject(cageHelperTrouble('The cage helper stopped.')) })) {
      const failing = { gpu: true, maker: { build } }, one = cage(), objects = [sphere(90, 'Ball', 12)];
      const press = await outlined(failing, method, objects, [one], () => { objects.push(one); });
      await press.done; press.close();
      formless[why] = press.lines.at(-1); assert.equal(press.made.length, 0);
    }
    seen[method] = { empty: empty.lines, inside: inside.lines.at(-1), cutter: cutter.lines.at(-1), mixed: mixed.lines.at(-1), ...formless,
      made: empty.made.length + inside.made.length + cutter.made.length + mixed.made.length };
  }
  const reasons = { cutter: 'a cutter has no surface of its own', refused: 'Cage 1\'s form could not be made, and a shape with no form takes no part', trouble: 'the cage helper could not make Cage 1\'s form just now' };
  const wanted = (label, empty, inside) => ({ empty: [`${label}: ${empty}`], inside: `${label}: ${inside} (a shape wholly inside another has none)`,
    mixed: `${label}: ${inside} (a shape wholly inside another has none)`,
    ...Object.fromEntries(Object.entries(reasons).map(([name, reason]) => [name, `${label}: ${reason}`])), made: 0 });
  const contour = wanted('Contour', 'select the objects to outline first', 'the selection has no surface to outline');
  const emboss = wanted('Emboss', 'select the design to emboss first', 'the selection has no surface to emboss');
  assert.deepEqual(seen, { contour, heightmap: emboss, squash: emboss });
});

// What the review of the joined branch found (24 December), in the usual display unless said, each seen failing here
// before its change:
//   - a command pressed while the display meshed another shape for itself read its own shapes as they were made: a ball
//     24 mm across as the 50 mm ball the page makes. The display meshes what a linked copy shows, or a Scatter covers;
//     what the command asked for meanwhile, of the same scene, was let go of as nothing new (progressive-sdf.ts start).
//     So it was at every wait for a Cage of which a linked copy stood in the scene;
//   - a linked copy of a Cage just moved, or just added, selected alone, was refused by Contour and Emboss, "select the
//     objects to outline first", though Drop to Floor took it;
//   - a Scatter over a Cage just moved, or a shape that such a Cage cuts, was read by the form the Cage showed before;
//   - a level of Detail put back while a command waited for its Cage was said in the footer for no time at all: the
//     command's next line took it away, and the command's last said nothing of it;
//   - a level put back while a command on another shape waited for the display stopped that command.
// Wrong cures, each run and failing here or in the file named: what waited begun only where it leaves fewer shapes to
// the GPU than the one before, or begun always (meshless-sdf); a level left out of the scene's key altogether
// (cage-levels); every Cage on show waited for, or every one that cuts anything, wherever it cuts; the Scatter's
// surface waited for, but not where one of its pieces is the target; the reason of a cutter given where a cutter is
// among other shapes.
/** A ball named `name` at x `at` and 20 mm up, 24 mm across, as the page makes one: born as its 50 mm ball. */
const born = (sphere, name, at) => {
  const mesh = sphere(at, name, 12);
  mesh.userData.sdf.blend = 0; mesh.geometry = new THREE.IcosahedronGeometry(25, 4); mesh.position.y = 20; mesh.updateMatrixWorld();
  return mesh;
};
/** The mesher's helper workers, each answer `ms` milliseconds after its question, as a worker's comes. */
const slowly = ms => ({ run: (job, key) => new Promise(resolve => setTimeout(resolve, ms)).then(() => helperRunner.run(job, key)), cancel() {} });

test('a command pressed while the display meshes another shape for itself reads its own shapes as they are, not as they were made', async () => {
  const { sphere, group } = await import('./slice-kit.mjs');
  // Ball, and Cage 1, of which a linked copy stands apart, so that the usual display meshes it anew as each grid comes.
  const scenes = {
    // Pot, a group that holds both, Cage 1's points just moved: the command waits for its form, and as that comes the
    // display begins to mesh it for the copy.
    waited() {
      const one = cage('Cage 1'), ball = born(sphere, 'Ball', 60), pot = group('Pot', [one, ball]); one.position.y = 40; one.updateMatrixWorld();
      return { one, ball, objects: [pot, one, ball, copyOf(one, 'Copy', -80)], selected: [pot], before: () => lowered(one) };
    },
    // Ball alone, pressed while the display meshes Cage 1's form, just come: nothing for the command to wait for but that.
    pressedMeanwhile() {
      const one = cage('Cage 1'), ball = born(sphere, 'Ball', 60);
      return { one, ball, objects: [one, ball, copyOf(one, 'Copy', -80)], selected: [ball],
        async before(display) { lowered(one); await cagesSettled([one]); display.update(false); assert.ok(display.busy, 'the display is at work'); } };
    },
  };
  const seen = {};
  for (const [name, make] of Object.entries(scenes)) for (const gpu of [true, false]) {
    const helper = () => { const held = gated(); held.gpu = gpu; held.runner = slowly(40); if (name === 'pressedMeanwhile') held.open(); return held; };
    const run = async (made, press, held) => { try { await flush(); } finally { held.open(); } const ended = await ends(press.done); press.close(); return ended; };
    const down = make(), floor = helper(), dropping = await pressed(floor, down.objects, down.selected, down.before);
    const ended = await run(down, dropping, floor), low = Math.min(down.ball.position.y - 12, name === 'waited' ? lowest(down.one) : Infinity);
    const flat = make(), outline = helper(), outlining = await outlined(outline, 'contour', flat.objects, flat.selected, flat.before);
    seen[`${name}, ${gpu ? 'usual' : 'meshes'}`] = { ended, said: dropping.status.textContent, onFloor: Math.abs(low) < .05 || low, outlined: await run(flat, outlining, outline), wide: widths(outlining.made) };
  }
  const right = wide => ({ ended: 'ended', said: put, onFloor: true, outlined: 'ended', wide: [wide] });
  assert.deepEqual(seen, { 'waited, usual': right(85), 'waited, meshes': right(85), 'pressedMeanwhile, usual': right(23.6), 'pressedMeanwhile, meshes': right(23.6) });
});

test('Contour and Emboss take a linked copy selected alone, its Cage just moved, just added, or hidden and never drawn', async () => {
  // (Each held to what is made with meshes drawn and every form come.)
  const scenes = {
    moved(one, copy, objects) { objects.push(one, copy); return () => widened(one); },
    added(one, copy, objects) { return () => { objects.push(one, copy); }; },
    hidden(one, copy, objects) { return () => { one.userData.hidden = true; objects.push(one, copy); applyObjectVisibility(objects); }; },
  };
  const { sphere } = await import('./slice-kit.mjs'), seen = {}, wanted = {};
  for (const method of Object.keys(methods)) for (const [name, make] of Object.entries(scenes)) for (const gpu of [false, true]) {
    const one = cage('Cage 1'), copy = copyOf(one, 'Copy', 80), objects = [sphere(200, 'Ball', 12)], before = make(one, copy, objects);
    const helper = gated(); helper.gpu = gpu;
    const press = await outlined(helper, method, objects, [copy], gpu ? before : async display => { await before(); helper.open(); await cagesSettled([one]); cageShown(one); display.update(false); await display.whenIdle(); });
    if (gpu) { try { await flush(); } finally { helper.open(); } }
    const ended = await ends(press.done); press.close();
    (gpu ? seen : wanted)[`${method}, ${name}`] = { ended, said: press.status.textContent, widths: widths(press.made) };
  }
  assert.deepEqual(Object.values(wanted).map(({ widths }) => widths.length), Object.keys(wanted).map(() => 1), 'one made of each with meshes drawn');
  assert.deepEqual(seen, wanted);
});

test('a command waits for the Cages that its targets\' surfaces hang on: the one a Scatter covers, and one that cuts a target', async () => {
  const { sphere, group } = await import('./slice-kit.mjs');
  const scenes = {
    // A Scatter of 120 copies of Piece over Cage 1, selected alone; and Piece itself, a row beneath it.
    scatter() {
      const one = cage('Cage 1'), piece = sphere(100, 'Piece', 2), scatter = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
      scatter.name = 'Scatter'; scatter.userData = { kind: 'scatter', shading: 'white', parentId: null, scatter: { ...DEFAULT_SCATTER, count: 120, targetId: one.uuid } };
      scatter.position.x = 100; piece.userData.parentId = scatter.uuid; piece.userData.sdf.blend = 0; scatter.updateMatrixWorld();
      return { one, objects: [one, scatter, piece], selected: [scatter] };
    },
    piece() { const made = scenes.scatter(); return { ...made, selected: [made.objects[2]] }; },
    // A linked copy of the Scatter, of Piece, and of Pot, a group that holds the Scatter: each selected alone, it shows
    // the pieces as they lie on Cage 1. (No wait was begun for these: the review of the mends above, 24 December, seen
    // failing before that change. Wrong cures, each run and failing here: the Scatters looked for among the targets
    // alone, or among those of a copy's source alone, not through a group.)
    copyOfScatter() { const made = scenes.scatter(), copy = copyOf(made.objects[1], 'Copy', -200); return { ...made, objects: [...made.objects, copy], selected: [copy] }; },
    copyOfPiece() { const made = scenes.scatter(), copy = copyOf(made.objects[2], 'Copy', -200); return { ...made, objects: [...made.objects, copy], selected: [copy] }; },
    copyOfPot() {
      const made = scenes.scatter(), pot = group('Pot', [made.objects[1]]), copy = copyOf(pot, 'Copy', -200);
      return { ...made, objects: [pot, ...made.objects, copy], selected: [copy] };
    },
    // The Scatter's surface itself a linked copy, of Cage 1.
    overCopy() {
      const made = scenes.scatter(), copy = copyOf(made.one, 'Copy', 200); made.objects[1].userData.scatter.targetId = copy.uuid;
      return { ...made, objects: [made.one, copy, ...made.objects.slice(1)] };
    },
    // Ball, 40 mm across, cut from its side by Cage 1, set to Subtract.
    cut() {
      const one = cage('Cage 1'), ball = sphere(0, 'Ball', 20); ball.userData.sdf.blend = 0;
      one.userData.sdf.operation = 'subtract'; one.position.set(-24, 0, 0); one.updateMatrixWorld();
      return { one, objects: [ball, one], selected: [ball] };
    },
  };
  const seen = {}, wanted = {};
  for (const [name, make] of Object.entries(scenes)) for (const at of ['come', 'to come']) {
    const helper = gated(), { one, objects, selected } = make();
    const press = await outlined(helper, 'contour', objects, selected, at === 'to come' ? () => widened(one)
      : async display => { widened(one); helper.open(); await cagesSettled([one]); cageShown(one); display.update(false); await display.whenIdle(); });
    let waited; try { await flush(); waited = press.lines.filter(line => line.includes('Cage 1')); } finally { helper.open(); }
    const ended = await ends(press.done); press.close();
    if (at === 'come') wanted[name] = { waited: ['Contour · Waiting for Cage 1\'s form · Escape cancels'], ended, widths: widths(press.made) };
    else seen[name] = { waited, ended, widths: widths(press.made) };
  }
  assert.deepEqual(seen, wanted);
});

/** The page's cage helper with the level Extra fine refused, once `refuse()` is called, and the level put back as
 * main.ts putCageDetailBack puts it: the level alone, on the Cage as it stands. */
function refusing() {
  let refuse; const told = new Promise(resolve => { refuse = resolve; });
  return { gpu: true, refuse: () => refuse(), back: ({ mesh, from }) => { setCageDetail(mesh, from); return [mesh]; },
    maker: { build: (model, pixel, ask) => ask?.factor === 2 ? told.then(() => { throw new Error('its grid would hold 18.0 million samples'); }) : builder.build(model, pixel, ask) } };
}
const extraFine = (...cages) => () => { for (const one of cages) setCageDetail(one, 'extra-fine'); for (const one of cages) { cageDetailChanged(one, 'balanced', 1); cageShown(one); } };

test('a level of Detail that goes back while a command waits for its Cage is said in the command\'s own line', async () => {
  const { sphere } = await import('./slice-kit.mjs');
  const helper = refusing(), one = cage('Cage 1'), ball = born(sphere, 'Ball', 80);
  const press = await pressed(helper, [one, ball], [one, ball], extraFine(one));
  let waited; try { await flush(); waited = press.lines.at(-1); } finally { helper.refuse(); }
  const ended = await ends(press.done); press.close();
  assert.deepEqual({ waited, ended, level: cageDetailOf(one).id, said: press.status.textContent }, { waited: waiting, ended: 'ended', level: 'balanced',
    said: 'Dropped 2 object branches onto the workplane · Cage 1 is taken at Balanced: Extra fine could not be made (its grid would hold 18.0 million samples)' });
});

test('a level of Detail that goes back while a command on another shape waits for the display does not stop it', async () => {
  const { sphere } = await import('./slice-kit.mjs');
  const helper = refusing(), one = cage('Cage 1'), ball = born(sphere, 'Ball', 80);
  helper.runner = slowly(60);
  const press = await pressed(helper, [one, ball], [ball], extraFine(one));
  let meanwhile; try { await flush(); meanwhile = press.lines.at(-1); } finally { helper.refuse(); }
  await flush(); const back = cageDetailOf(one).id, over = await Promise.race([press.done.then(() => true), flush(1).then(() => false)]);
  const ended = await ends(press.done); press.close();
  assert.deepEqual({ meanwhile, back, over, ended, said: press.status.textContent, y: ball.position.y.toFixed(1) },
    { meanwhile: 'Drop to Floor · Waiting for current geometry · Escape cancels', back: 'balanced', over: false, ended: 'ended', said: put, y: '12.0' });
});

// The wait for the Cages' forms over, the display still has the command's shapes to mesh (43 s of it seen), and what is
// said of a Cage must be true of what the command then reads (the review of the joined branch's mends, 24 December):
//   - Fine chosen for Cage 1 and Cage 2 in one step, a command on Cage 1 pressed, Cage 1's own form come, or there
//     before the press: Cage 2's refused while the display meshes takes both back, and Cage 1 was read at Balanced with
//     nothing said;
//   - a Cage that the helper could not make for the wait, and made while the display meshed: put down by its newest
//     form, and said to be taken as drawn, that form not made.
// Each seen failing before the change. Wrong cures, each run and failing here: what is said settled as the wait ends, or
// asked for only where there was a wait; the level said to be taken though the Cage's form at that level was still to
// come, and the one at the level chosen was read. And both at once: the helper in trouble over the Cage's newest form,
// and its level gone back then. It was read by its older form, and nothing said (the random scenes with duplicates of a
// Cage, one in 6,000), for the helper had not been asked for that form at that level.
test('what a command says of a Cage is true of the form it read, though a level goes back, or the helper makes a form after all, while the display meshes', async () => {
  const why = 'its grid would hold 18.0 million samples', seen = {}, wanted = {};
  for (const how of ['Cage 1\'s own came to the wait', 'Cage 1\'s own there before', 'Cage 1 blended since, its form at Balanced still to come', 'Cage 1 blended since, the helper in trouble over it']) {
    const one = cage('Cage 1'), two = cage('Cage 2', 90), both = [one, two]; widened(two);
    let refuse, mesh = () => {}, held = Promise.resolve(), open; const told = new Promise(resolve => { refuse = resolve; }), gate = new Promise(resolve => { open = resolve; });
    const widest = model => Math.max(...model.verts.map(([x]) => x)), isTwo = model => widest(model) === widest(two.userData.cage);
    const helper = { gpu: true, back: ({ from }) => { for (const cage of both) setCageDetail(cage, from); return both; },
      runner: { run: (job, key) => held.then(() => helperRunner.run(job, key)), cancel() {} },
      maker: { build: (model, pixel, ask) => ask?.factor === 1 ? model.blend === .3 ? gate.then(() => builder.build(model, pixel, ask)) : builder.build(model, pixel, ask)
        : isTwo(model) ? told.then(() => { throw new Error(why); }) : how.endsWith('in trouble over it') && model.blend === .3 ? Promise.reject(cageHelperTrouble('The cage helper stopped.'))
        : builder.build(model, pixel, ask) } };
    const press = await pressed(helper, both, [one], async () => {
      for (const cage of both) setCageDetail(cage, 'fine');
      for (const cage of both) { cageDetailChanged(cage, 'balanced', 1); cageShown(cage); }
      if (how !== 'Cage 1\'s own came to the wait') await cagesSettled([one]);
      if (how.startsWith('Cage 1 blended')) { cageShown(one); one.userData.cage = { ...one.userData.cage, blend: .3 }; await cagesSettled([one]); cageShown(one); }
      held = new Promise(resolve => { mesh = resolve; });
    });
    const at = {}, over = () => press.lines.at(-1).includes('current geometry') && (!cageAwaited(one) || press.lines.some(line => line.includes('Cage 1\'s form')));
    try {
      for (let i = 0; i < 400 && !over(); i++) await new Promise(resolve => setTimeout(resolve, 10));
      at.meshing = press.lines.at(-1); at.level = cageDetailOf(one).id;
      refuse(); await flush(); at.back = cageDetailOf(one).id;
    } finally { refuse(); mesh(); }
    at.ended = await ends(press.done); press.close(); open();
    seen[how] = { ...at, said: press.status.textContent };
    wanted[how] = { meshing: 'Drop to Floor · Waiting for current geometry · Escape cancels', level: 'fine', back: 'balanced', ended: 'ended',
      said: how.endsWith('still to come') ? put : `${put} · Cage 1 is taken ${how.endsWith('in trouble over it') ? 'as drawn: its newest form could not be made just now (The cage helper stopped.)' : `at Balanced: Fine could not be made (${why})`}` };
  }
  assert.deepEqual(seen, wanted);
  // Cage 1's lowest points moved down as the helper is in trouble; well again while the display meshes it as it was drawn.
  const helper = gated(); helper.gpu = true; helper.trouble = true; helper.open();
  let mesh = () => {}, held = Promise.resolve(); helper.runner = { run: (job, key) => held.then(() => helperRunner.run(job, key)), cancel() {} };
  const press = await dropped(helper, one => { lowered(one); held = new Promise(resolve => { mesh = resolve; }); });
  let troubled;
  try {
    await flush(); troubled = cageAwaited(press.one) && press.lines.at(-1);
    helper.trouble = false; await cagesSettled([press.one]);
  } finally { mesh(); }
  const ended = await ends(press.done); press.close();
  assert.deepEqual({ troubled, ended, said: press.status.textContent, onFloor: Math.abs(lowest(press.one)) < .05 || lowest(press.one) },
    { troubled: 'Drop to Floor · Waiting for current geometry · Escape cancels', ended: 'ended', said: put, onFloor: true });
});

test('with no Cage\'s form still to come, the wait before a command follows no linked copy; with one to come, it does', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const one = cage('Cage 1', -60), copy = copyOf(one, 'Copy', 60);
  // (Each look at which row the copy shows is counted.)
  let followed = 0;
  Object.defineProperty(copy.userData, 'instanceSourceId', { enumerable: true, get() { followed++; return one.uuid; } });
  const wait = () => { followed = 0; return cagesBeforeCommand([copy], [one, copy], new AbortController().signal, () => {}).then(taken => taken()); };
  await cagesSettled([one]); cageShown(one);
  const come = { said: await wait(), followed: followed > 0 };
  lowered(one);
  const awaited = { said: await wait(), followed: followed > 0 };
  assert.deepEqual({ come, awaited }, { come: { said: '', followed: false }, awaited: { said: '', followed: true } });
});

test('a moved Cage that the command does not read brings no wait: one that is no target, and a hidden one, whose grid is not asked for', async () => {
  const { sphere } = await import('./slice-kit.mjs');
  const ball = (name, at) => { const mesh = sphere(at, name, 12); mesh.userData.sdf.blend = 0; mesh.updateMatrixWorld(); return mesh; };
  // Drop to Floor of Ball, Cage 2 beside it just moved (drawn since, so its newest grid is asked for already), and a
  // linked copy of Cage 2 beside that, neither selected: the command ends while that grid is still to come, and asks
  // for no other.
  {
    const helper = gated(), one = ball('Ball', 0), two = cage('Cage 2', 80);
    const press = await pressed(helper, [one, two, copyOf(two, 'Copy', 160)], [one], () => { lowered(two); cageShown(two); });
    try {
      const ended = await ends(press.done);
      assert.deepEqual({ ended, waits: press.lines.filter(line => line.includes('Cage')), said: press.status.textContent, asked: helper.asked },
        { ended: 'ended', waits: [], said: put, asked: 1 });
    } finally { helper.open(); await press.done; press.close(); }
  }
  // Align of Ball and Ball 2 with two hidden rows selected beside them: Cage 3, hidden, just moved; and a hidden copy of
  // Cage 4, hidden and just moved too. Hidden shapes take no part: neither Cage is waited for, and the wait asks for no
  // grid. (Asked of the wait itself: the display meshes a hidden row that is a command's target, as it always has, and
  // asks for its Cage's grid then.)
  {
    const helper = gated(), one = ball('Ball', 0), other = ball('Ball 2', 40), three = cage('Cage 3', 80), four = cage('Cage 4', 120), copy = copyOf(four, 'Copy', 160);
    other.position.y = 5; other.updateMatrixWorld();
    for (const mesh of [three, four, copy]) mesh.userData.hidden = true;
    const objects = [one, other, three, four, copy], selected = [one, other, three, copy], told = [];
    const press = await pressed(helper, objects, selected, async () => {
      lowered(three); lowered(four);
      const drawn = [], wait = cagesBeforeCommand(withDescendants(selected, objects), objects, new AbortController().signal, awaited => told.push(awaited)).then(taken => drawn.push(taken()));
      assert.deepEqual({ ended: await ends(wait, 5000), drawn, told, asked: helper.asked }, { ended: 'ended', drawn: [''], told: [], asked: 0 });
    }, true);
    try {
      const ended = await ends(press.done);
      assert.deepEqual({ ended, waits: press.lines.filter(line => line.includes('Cage')), said: press.status.textContent },
        { ended: 'ended', waits: [], said: 'Aligned Y minimum bounds.' });
    } finally { helper.open(); await press.done; press.close(); }
  }
  // Align of Pot and Ball. Pot, a group, holds Ball 2 and Cage 5, which is hidden and just moved; Cage 6 beside them is
  // on show, just moved (and drawn since, so its newest grid is asked for already), and no part of the selection. The
  // hidden Cage in the group is not waited for, nor its grid asked for by the wait (its record is its own: moved
  // twice); nor is Cage 6 waited for: the command ends while that grid is still to come. (Asked of the wait itself, as
  // above: the display asks for the grid of a hidden Cage in a group that is a command's target, as it always has.)
  {
    const { group } = await import('./slice-kit.mjs');
    const helper = gated(), one = ball('Ball', 0), other = ball('Ball 2', 40), five = cage('Cage 5', 80), six = cage('Cage 6', 160), pot = group('Pot', [other, five]);
    other.position.y = 5; other.updateMatrixWorld();
    five.userData.hidden = true;
    const objects = [one, pot, other, five, six], selected = [pot, one], told = [];
    const press = await pressed(helper, objects, selected, async () => {
      lowered(five); lowered(five); lowered(six); cageShown(six);
      const drawn = [], wait = cagesBeforeCommand(withDescendants(selected, objects), objects, new AbortController().signal, awaited => told.push(awaited)).then(taken => drawn.push(taken()));
      assert.deepEqual({ ended: await ends(wait, 5000), drawn, told, asked: helper.asked }, { ended: 'ended', drawn: [''], told: [], asked: 1 });
    }, true);
    try {
      const ended = await ends(press.done);
      assert.deepEqual({ ended, waits: press.lines.filter(line => line.includes('Cage')), said: press.status.textContent },
        { ended: 'ended', waits: [], said: 'Aligned Y minimum bounds.' });
    } finally { helper.open(); await press.done; press.close(); }
  }
  // Ball again. Cage 7, set to Subtract in Pot, a group, cuts Ball 2 there and nothing outside it; Cage 8 stands against
  // Ball, one form with it. Both just moved: neither is waited for, though Cage 8's newest form may move Ball's surface
  // a little (0.04 to 0.4 mm was measured: the lead's pick, 24 December).
  {
    const { group } = await import('./slice-kit.mjs');
    const helper = gated(), one = ball('Ball', 0), other = ball('Ball 2', 60), seven = cage('Cage 7', 75), eight = cage('Cage 8', -24), pot = group('Pot', [other, seven]), told = [], drawn = [];
    seven.userData.sdf.operation = 'subtract';
    const objects = [one, pot, other, seven, eight];
    clearCageGrids(); setCageGridMaker(builder); await cagesSettled([seven, eight]); cageShown(seven); cageShown(eight);
    setCageGridMaker(helper.maker); lowered(seven); lowered(eight); cageShown(seven); cageShown(eight);
    const wait = targets => cagesBeforeCommand(targets, objects, new AbortController().signal, awaited => told.push(awaited)).then(taken => drawn.push(taken()));
    try {
      assert.deepEqual({ ended: await ends(wait([one]), 5000), drawn, told }, { ended: 'ended', drawn: [''], told: [] });
      // (Ball 2, which Cage 7 does cut, waits for it.)
      const cut = wait([other]); await flush();
      assert.deepEqual(told, ['Cage 7\'s form']);
      helper.open(); await cut;
    } finally { helper.open(); }
  }
});

// Escape during any command's wait for a Cage's form stops it with this reason (object-visibility.ts cagesAwaited). Each
// command says the stop in its own line, held where the command is tested: "Slice cancelled · Original objects
// preserved" (cage-slice-waits), "Make Panels cancelled · the form is as it was" (cage-panels-waits), "Bake SDF cancelled
// · nothing changed" (cage-release-rules), "STL export cancelled" (slice-export-page), "Drop to Floor cancelled · nothing
// changed" (above); Mesh Master and the Hollower close. So the reason is shown nowhere now. It read "Stopped while the
// Cages' forms were being made" of one Cage too, and the surface commands showed it; it is worded to be true of one
// Cage as of several, should a command ever show it again.
test('the reason a stopped wait fails with is true of one Cage as of several', async () => {
  const job = {}, wait = cagesAwaited(new Promise(() => {}), job);
  job.stop();
  await assert.rejects(wait, { name: 'AbortError', message: 'Stopped while waiting for a Cage\'s form' });
  assert.equal(job.stop, undefined, 'the wait is over');
});
